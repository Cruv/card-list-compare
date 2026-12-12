/**
 * Resolve and download every requested card copy and face for proxy printing.
 * A successful lookup never omits cards. Callers must reject downloads with
 * failures before exposing an artifact (a DFC is unusable without both faces).
 */
import { imageFormat, MAX_IMAGE_COPIES, MAX_IMAGE_BYTES, MAX_JOB_IMAGE_BYTES } from './imageValidation.js';
import { resolvePrintMeld, scryfallMeldBackUrl, scryfallMeldResultUrl } from '../../src/lib/printMeld.js';

const SCRYFALL_API = 'https://api.scryfall.com';
const BATCH_SIZE = 75;
const REQUEST_DELAY_MS = 100;
const MAX_ATTEMPTS = 3;

const delay = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true });
});
const frontFace = name => name.split(' // ')[0];
const normalizeName = name => String(name || '').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019`\u2032]/g, "'")
  .replace(/\s+/g, ' ').trim().toLowerCase();
const imageUrl = uris => uris?.png || uris?.large || uris?.normal || null;

function failure(card, face, reason) {
  return {
    displayName: card.displayName, setCode: card.setCode,
    collectorNumber: card.collectorNumber, quantity: card.quantity, face, reason,
  };
}

export class ImageCompletenessError extends Error {
  constructor(failures) {
    const details = failures.map(f => {
      const printing = f.setCode ? ` (${f.setCode}${f.collectorNumber ? ` #${f.collectorNumber}` : ''})` : '';
      return `${f.quantity}x ${f.displayName}${printing} — ${f.face}: ${f.reason}`;
    });
    super(`Could not prepare all requested artwork. ${details.join('; ')}`);
    this.name = 'ImageCompletenessError';
    this.failures = failures;
  }
}

/** Retry transient responses/network errors, with rate limiting on every try. */
async function request(url, options, readResponse, signal) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    await delay(REQUEST_DELAY_MS * (attempt + 1), signal);
    try {
      const response = await fetch(url, {
        ...options,
        headers: { 'User-Agent': 'CardListCompare/1.0', ...options?.headers },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.retryable = response.status === 429 || response.status >= 500;
        // Honor a reasonable Retry-After instead of immediately re-hitting a busy service.
        const retryAfter = response.headers?.get('retry-after');
        const seconds = Number(retryAfter);
        const retryMs = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
        if (error.retryable && attempt < MAX_ATTEMPTS - 1 && retryMs > 0) {
          await delay(Math.min(retryMs, 30000), signal);
        }
        throw error;
      }
      return await readResponse(response);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error.retryable === false || attempt === MAX_ATTEMPTS - 1) throw error;
    }
  }
}

function matches(identifier, card, entry) {
  if (identifier.id && String(card.id).toLowerCase() !== identifier.id) return false;
  // A stored UUID describes the printing on the deck line. An explicit Pick art
  // choice can deliberately replace it with a different set or collector number.
  const pin = entry.printingId && !entry.requestedScryfallId;
  const set = pin ? entry.setCode : identifier.set;
  const number = pin ? entry.collectorNumber : identifier.collector_number;
  if (set && set !== card.set?.toLowerCase()) return false;
  if (number && String(number).toLowerCase() !== String(card.collector_number).toLowerCase()) return false;
  const requested = normalizeName(entry.displayName);
  const fullName = normalizeName(card.name);
  return fullName === requested || frontFace(fullName) === requested
    || (pin && [card.printed_name, ...(card.card_faces || []).map(face => face.printed_name)].some(name => name && normalizeName(name) === requested))
    || (card.card_faces || []).some(face => normalizeName(face.name) === requested);
}

// Collection responses contain cards, not the originating identifiers. Keep
// name-only, set-only, collector and UUID requests in separate batches so each
// caller receives the printing Scryfall selected for that lookup.
function collectionBatches(entries) {
  const byId = [], byCollector = [], bySetName = [], byName = [];
  for (const entry of entries) {
    const id = entry.requestedScryfallId || entry.printingId;
    if (id) {
      byId.push({ entry, identifier: { id: id.toLowerCase() } });
    } else if (entry.collectorNumber) {
      if (!entry.setCode) continue;
      // Scryfall may require canonical collector casing (e.g. PLST DDO-20).
      for (const collector of new Set([entry.collectorNumber, entry.collectorNumber.toLowerCase(), entry.collectorNumber.toUpperCase()])) {
        byCollector.push({ entry, identifier: { set: entry.setCode, collector_number: collector } });
      }
    } else if (entry.setCode) {
      bySetName.push({ entry, identifier: { name: entry.displayName, set: entry.setCode } });
    } else {
      byName.push({ entry, identifier: { name: entry.displayName } });
    }
  }
  const batches = [];
  for (const group of [byId, byCollector, bySetName, byName]) {
    for (let start = 0; start < group.length; start += BATCH_SIZE) batches.push(group.slice(start, start + BATCH_SIZE));
  }
  return batches;
}

/**
 * Return all unique requested printings with resolved image URLs and quantities.
 * Throws ImageCompletenessError for missing cards, metadata failures, or faces.
 * Name and set-only requests resolve to actual set/collector keys for caching.
 */
export async function fetchCardImageUrls(cards, { allowIncomplete = false, includePrintingDetails = false, resolveMeld = false, signal } = {}) {
  if (!cards?.length) return [];
  validateCopies(cards);
  const entriesByKey = new Map();
  for (const card of cards) {
    const setCode = (card.setCode || '').toLowerCase();
    const collectorNumber = String(card.collectorNumber || '');
    if (collectorNumber && !setCode && !card.requestedScryfallId && !card.printingId && !allowIncomplete) {
      throw new ImageCompletenessError([failure(card, 'card', 'Collector number requires a set code; add the set to preserve the requested printing')]);
    }
    const key = JSON.stringify([normalizeName(card.displayName), setCode, collectorNumber.toLowerCase(),
      card.printingId || '', card.requestedScryfallId || '', card.selectionKey || '']);
    if (entriesByKey.has(key)) {
      entriesByKey.get(key).quantity += card.quantity;
    } else {
      entriesByKey.set(key, { ...card, setCode, collectorNumber, imageUrls: null, isDFC: false });
    }
  }
  const entries = [...entriesByKey.values()];
  const batches = collectionBatches(entries);
  const lookupErrors = new Map();
  for (const batch of batches) {
    const identifiers = [...new Map(batch.map(({ identifier }) => [JSON.stringify(identifier), identifier])).values()];
    try {
      const result = await request(`${SCRYFALL_API}/cards/collection`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ identifiers }),
      }, async response => {
        const data = await response.json();
        if (!Array.isArray(data.data)) throw new Error('Invalid Scryfall collection response');
        return data;
      }, signal);
      const frontAliases = [];
      for (const { entry, identifier } of batch) {
        if (entry.imageUrls) continue;
        const notFound = result.not_found?.some(missing => Object.entries(identifier).every(([key, value]) => missing[key] === value));
        const candidates = notFound ? [] : result.data.filter(card => matches(identifier, card, entry));
        if (candidates.length > 1) {
          // Different DFCs can share a face name. Ask for this identifier on its
          // own to distinguish its answer from a sibling's card in the response.
          if (identifiers.length > 1) batches.push([{ entry, identifier }]);
          else lookupErrors.set(entry, 'Several printings matched this identifier; choose the exact printing');
          continue;
        }
        if (!candidates.length) {
          // Some DFCs only resolve by front name. Still verify the full requested
          // name against the returned card before accepting either face.
          if (identifier.name === entry.displayName && identifier.name.includes(' // ')) {
            frontAliases.push({ entry, identifier: { ...identifier, name: frontFace(identifier.name) } });
          }
          continue;
        }
        const [card] = candidates;
        entry.setCode = card.set || entry.setCode;
        entry.collectorNumber = String(card.collector_number || entry.collectorNumber);
        entry.scryfallId = card.id;
        entry.oracleId = card.oracle_id || null;
        // Ordinary legacy plans already imply English. Only new explicit pins
        // need to carry a localized language into the ownership display.
        if (entry.printingId && card.lang && card.lang !== 'en') entry.language = card.lang;
        entry.layout = card.layout || null;
        entry.typeLine = card.type_line || null;
        if (entry.tokenSides !== undefined) {
          entry.isPaperToken = /\bToken\b/.test(entry.typeLine || '') && card.lang === 'en'
            && card.digital !== true && Array.isArray(card.games) && card.games.includes('paper');
        }
        if (includePrintingDetails) {
          entry.printingDetails = {
            setCode: card.set,
            collectorNumber: card.collector_number,
            paper: card.digital !== true && Array.isArray(card.games) && card.games.includes('paper'),
            language: card.lang,
          };
        }
        entry.faceNames = card.card_faces?.map(face => face.name) || [card.name];
        entry.isDFC = !card.image_uris && (card.card_faces?.length || 0) >= 2;
        entry.imageUrls = entry.isDFC
          ? { front: imageUrl(card.card_faces[0]?.image_uris), back: imageUrl(card.card_faces[1]?.image_uris) }
          : { front: imageUrl(card.image_uris) };
        const thumbnail = uris => uris?.normal || uris?.small || imageUrl(uris);
        entry.thumbnailUrls = entry.isDFC
          ? { front: thumbnail(card.card_faces[0]?.image_uris), back: thumbnail(card.card_faces[1]?.image_uris) }
          : { front: thumbnail(card.image_uris) };
        if (resolveMeld && entry.layout === 'meld') {
          const meld = resolvePrintMeld(card);
          entry.isDFC = true;
          entry.faceNames = [card.name, meld.faceName || 'Meld back'];
          entry.imageUrls.back = meld.imageUrl || null;
          entry.thumbnailUrls.back = meld.thumbnailUrl || null;
          if (meld.error) lookupErrors.set(entry, meld.error);
          else entry.meldBack = meld.meldBack;
        }
      }
      if (frontAliases.length) batches.push(frontAliases);
    } catch (error) {
      for (const { entry } of batch) lookupErrors.set(entry, `Scryfall lookup failed (${error.message})`);
      if (signal?.aborted) {
        for (const entry of entries) if (!entry.imageUrls) lookupErrors.set(entry, `Scryfall lookup failed (${error.message})`);
        break;
      }
    }
  }

  const failures = [];
  for (const entry of entries) {
    const entryFailures = [];
    if (!entry.imageUrls) {
      entryFailures.push(failure(entry, 'card', (entry.requestedScryfallId || entry.printingId)
        ? lookupErrors.get(entry) || 'Selected printing was not found or does not match this card'
        : entry.collectorNumber && !entry.setCode
        ? 'Collector number requires a set code; add the set to preserve the requested printing'
        : lookupErrors.get(entry) || 'Card/printing not found on Scryfall'));
    } else {
      for (const face of entry.isDFC ? ['front', 'back'] : ['front']) {
        if (entry.imageUrls[face]) continue;
        const reason = face === 'back' && entry.layout === 'meld' && lookupErrors.get(entry);
        entryFailures.push(failure(entry, face, reason || 'No image URL available'));
      }
    }
    failures.push(...entryFailures);
    if (allowIncomplete) entry.lookupFailures = entryFailures;
  }
  if (failures.length && !allowIncomplete) throw new ImageCompletenessError(failures);
  return entries;
}

function filename(copyIndex, card, face, format) {
  const safe = value => String(value).replace(/[^a-zA-Z0-9 _-]/g, '').replace(/\s+/g, '_');
  const printing = card.setCode ? `_(${safe(card.setCode)})` : '';
  const collector = card.collectorNumber ? `_${safe(card.collectorNumber)}` : '';
  // Paired faces share the physical copy index and sort front before back.
  const suffix = card.isDFC ? (face === 'front' ? '_1_front' : '_2_back') : '';
  return `${String(copyIndex).padStart(4, '0')}_${safe(card.displayName)}${printing}${collector}${suffix}.${format}`;
}

function validateCopies(cards) {
  let copies = 0;
  for (const card of cards) {
    if (!Number.isSafeInteger(card.quantity) || card.quantity < 1 || !card.displayName?.trim()) {
      throw new Error('Every requested card must have a name and a positive whole copy count');
    }
    copies += card.quantity;
    if (copies > MAX_IMAGE_COPIES) throw new Error(`Image downloads support at most ${MAX_IMAGE_COPIES} physical card copies per job; choose a smaller batch`);
  }
}

function resourceLimitError(message) {
  const error = new Error(message);
  error.retryable = false;
  return error;
}

async function readImageBody(response, availableBytes) {
  const limit = Math.min(MAX_IMAGE_BYTES, availableBytes);
  const message = limit < MAX_IMAGE_BYTES
    ? 'Image data exceeds 256 MiB per job; download a smaller batch'
    : 'Image exceeds the 20 MiB download limit';
  const contentLength = Number(response.headers.get('content-length'));
  if (contentLength > limit) {
    await response.body?.cancel();
    throw resourceLimitError(message);
  }
  if (!response.body) throw new Error('Empty image response');
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw resourceLimitError(message);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

async function fetchSingleImage(url, availableBytes, { signal, redirect } = {}) {
  if (!url) throw new Error('No image URL available');
  return request(url, { headers: { Accept: 'image/png,image/jpeg' }, redirect }, async response => {
    const contentType = response.headers?.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!['image/png', 'image/jpeg', 'image/jpg'].includes(contentType)) {
      const error = new Error(`Expected an image response, received ${contentType || 'no Content-Type'}`);
      error.retryable = false;
      throw error;
    }
    const buffer = await readImageBody(response, availableBytes);
    if (!imageFormat(buffer)) throw new Error('Invalid or truncated image data');
    return buffer;
  }, signal);
}

export function fetchFrozenScryfallImage(value, signal, availableBytes = MAX_IMAGE_BYTES) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('The frozen Scryfall face has no valid image URL'); }
  if (url.protocol !== 'https:' || !['cards.scryfall.io', 'c1.scryfall.com', 'img.scryfall.com'].includes(url.hostname)
    || url.port || url.username || url.password) throw new Error('The frozen Scryfall face has no supported image URL');
  return fetchSingleImage(url.href, availableBytes, { signal, redirect: 'error' });
}

/** The back catalogue identifies a physical back independently of the front printing. */
export function fetchScryfallMeldBack(id, signal, availableBytes = MAX_IMAGE_BYTES) {
  const url = scryfallMeldBackUrl(id);
  if (!url) throw new Error('Missing or invalid Scryfall meld back identifier');
  return fetchSingleImage(url, availableBytes, { signal, redirect: 'error' });
}

/**
 * Progress counts physical files, including both DFC faces and duplicate copies.
 * downloadedImages counts all completed faces, including the cachedImages subset.
 * Only complete cards enter images, and failures prevent callers publishing the ZIP.
 */
async function downloadImages(cards, cache, progressCallback, signal) {
  validateCopies(cards);
  const images = [];
  const failures = [];
  const totalCards = cards.reduce((sum, card) => sum + card.quantity, 0);
  const totalImages = cards.reduce((sum, card) => sum + card.quantity * (card.isDFC ? 2 : 1), 0);
  let copyIndex = 1;
  let downloadedCards = 0;
  let cachedCards = 0;
  let downloadedImages = 0;
  let cachedImages = 0;
  const sessionCache = new Map();
  const sessionFormats = new Map();
  let uniqueBytes = 0;

  for (const card of cards) {
    // A selected Scryfall ID can distinguish language/art variants sharing one
    // set/collector key. Old persistent cache keys cannot prove that identity.
    const pairedBackId = card.meldBack?.id || card.faces?.find(face => face.face === 'back' && face.sourceFace === 'front')?.identifier;
    const exactFrontId = card.requestedScryfallId || card.printingId || (card.meldBack && card.scryfallId);
    const legacyCache = card.faces || exactFrontId || pairedBackId ? null : cache;
    const buffers = {};
    const formats = {};
    let allCached = true;
    for (const face of card.isDFC ? ['front', 'back'] : ['front']) {
      signal?.throwIfAborted();
      const cacheFace = face === 'back' ? 'back' : null;
      const url = card.imageUrls?.[face];
      const printingId = (face === 'back' && pairedBackId) || exactFrontId;
      // Print reviews bind an actual provider face to its exact scan URL. A
      // paired token back can reuse that token's front even across different jobs.
      const reviewed = card.faces?.find(item => item.face === face && item.source === 'scryfall');
      // Existing plans repeat a one-faced token's front URL for both sides.
      const repeatFront = face === 'back' && card.tokenSides === 'both' && !card.tokenBack && !!url
        && card.faceNames?.length === 2 && card.faceNames[0] === card.faceNames[1] && url === card.imageUrls.front;
      const providerFace = reviewed?.sourceFace || (repeatFront ? 'front' : face);
      const reviewedIdentity = reviewed?.identifier && JSON.stringify([reviewed.identifier, providerFace, url]);
      const sessionKey = reviewedIdentity || (printingId ? `${printingId}:${url}` : url);
      try {
        if (!url) throw new Error('No image URL available');
        const availableBytes = MAX_JOB_IMAGE_BYTES - uniqueBytes;
        if (availableBytes <= 0 && !sessionCache.has(sessionKey)) throw resourceLimitError('Image data exceeds 256 MiB per job; download a smaller batch');
        let buffer = sessionCache.get(sessionKey);
        const inSession = !!buffer;
        if (!buffer && reviewedIdentity) buffer = cache?.getCachedReviewedImage(reviewedIdentity, availableBytes);
        if (!buffer && legacyCache) buffer = card.setCode && card.collectorNumber
          ? legacyCache.getCachedImage(card.setCode, card.collectorNumber, cacheFace, availableBytes)
          : legacyCache.getCachedImageByName(card.displayName, cacheFace, availableBytes);
        // Old caches could contain successful HTTP error pages. Treat them as misses.
        let format = inSession ? sessionFormats.get(sessionKey) : imageFormat(buffer);
        if (!format) buffer = null;

        const wasCached = !!buffer;
        if (!buffer) {
          allCached = false;
          if (face === 'back' && card.meldBack?.sourceFace === 'meld_result') {
            buffer = await fetchFrozenScryfallImage(scryfallMeldResultUrl(card.meldBack.id), signal, availableBytes);
          } else if (face === 'back' && card.meldBack) {
            buffer = await fetchScryfallMeldBack(card.meldBack.id, signal, availableBytes);
          } else {
            buffer = await fetchSingleImage(url, availableBytes, { signal });
          }
          format = imageFormat(buffer);
          if (reviewedIdentity) cache?.cacheReviewedImage(reviewedIdentity, buffer);
          else if (legacyCache) {
            if (card.setCode && card.collectorNumber) legacyCache.cacheImage(card.setCode, card.collectorNumber, cacheFace, buffer);
            else legacyCache.cacheImageByName(card.displayName, cacheFace, buffer);
          }
        }
        if (!inSession) {
          if (buffer.length > availableBytes) throw resourceLimitError('Image data exceeds 256 MiB per job; download a smaller batch');
          uniqueBytes += buffer.length;
          sessionCache.set(sessionKey, buffer);
          sessionFormats.set(sessionKey, format);
        }
        buffers[face] = buffer;
        formats[face] = format;
        downloadedImages += card.quantity;
        // The remaining copies reuse this image even when the first copy was fetched.
        cachedImages += wasCached ? card.quantity : card.quantity - 1;
      } catch (error) {
        signal?.throwIfAborted();
        allCached = false;
        failures.push(failure(card, face, error.message));
      }
      progressCallback?.(downloadedImages, cachedImages, totalImages);
    }

    if (buffers.front && (!card.isDFC || buffers.back)) {
      for (let copy = 0; copy < card.quantity; copy++) {
        for (const face of card.isDFC ? ['front', 'back'] : ['front']) {
          images.push({ filename: filename(copyIndex + copy, card, face, formats[face]), buffer: buffers[face] });
        }
      }
      downloadedCards += card.quantity;
      cachedCards += allCached ? card.quantity : card.quantity - 1;
    }
    copyIndex += card.quantity;
  }
  return { images, failures, totalCards, downloadedCards, cachedCards,
    failedCards: totalCards - downloadedCards, totalImages, downloadedImages, cachedImages };
}

/** Download without a persistent cache (also used by callers constructing artifacts). */
export async function downloadCardImages(cardsWithUrls, progressCallback) {
  return downloadImages(cardsWithUrls, null, progressCallback);
}

/** Download with the shared persistent disk cache. */
export async function downloadCardImagesWithCache(cardsWithUrls, progressCallback, signal) {
  return downloadImages(cardsWithUrls, await import('./imageCache.js'), progressCallback, signal);
}
