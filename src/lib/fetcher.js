/**
 * Fetches deck lists from supported sites by URL.
 *
 * Supported:
 *  - Archidekt:  https://archidekt.com/decks/{id}/...
 *  - Moxfield:   https://www.moxfield.com/decks/{publicId}
 *  - DeckCheck:  https://deckcheck.co/app/builder/{hash} (also deckview and deck links)
 *  - TappedOut:  https://tappedout.net/mtg-decks/{slug}/
 *  - Deckstats:  https://deckstats.net/decks/{owner_id}/{deck_id}
 *
 * Returns { text: string, site: string, commanders: string[] }
 * where text is a plain-text deck list that our parser can handle,
 * OR throws an Error with a user-friendly message.
 */

import { resolveArchidektPrintings } from './archidektPrintings.js';
import { isArchidektExcluded, printingAnnotation } from './cardIdentity.js';
import { parseDeckCheckId } from './deckcheck.js';
import { unsupportedImportFinish } from './parser.js';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const FETCH_TIMEOUT = 10_000; // 10 seconds

function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);

  return fetch(url, { ...options, signal: controller.signal })
    .catch(err => {
      if (err.name === 'AbortError') {
        throw new Error('Request timed out. The site may be slow — try again later.');
      }
      throw new Error('Network error. Check your connection and try again.');
    })
    .finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// URL pattern detection
// ---------------------------------------------------------------------------

const ARCHIDEKT_RE = /archidekt\.com\/decks\/(\d+)/i;
const MOXFIELD_RE = /moxfield\.com\/decks\/([\w-]+)/i;
function deckcheckId(value) {
  const url = typeof value === 'string' ? value.trim() : '';
  // Preserve paste-without-scheme support without accepting lookalike domains.
  return parseDeckCheckId(/^(?:www\.)?deckcheck\.co\//i.test(url) ? `https://${url}` : url);
}
const TAPPEDOUT_RE = /tappedout\.net\/mtg-decks\/([\w-]+)/i;
const DECKSTATS_RE = /deckstats\.net\/decks\/(\d+)\/(\d+)/i;
const MTGGOLDFISH_RE = /mtggoldfish\.com\/deck\/(\d+)/i;
const TCGPLAYER_RE = /(?:infinite\.)?tcgplayer\.com\/(?:magic\/deck|api\/v1\/decks)\/(?:[\w-]+\/)?(\d+)/i;

export function detectSite(url) {
  if (ARCHIDEKT_RE.test(url)) return 'archidekt';
  if (MOXFIELD_RE.test(url)) return 'moxfield';
  if (deckcheckId(url)) return 'deckcheck';
  if (TAPPEDOUT_RE.test(url)) return 'tappedout';
  if (DECKSTATS_RE.test(url)) return 'deckstats';
  if (MTGGOLDFISH_RE.test(url)) return 'mtggoldfish';
  if (TCGPLAYER_RE.test(url)) return 'tcgplayer';
  return null;
}

// ---------------------------------------------------------------------------
// Archidekt
// ---------------------------------------------------------------------------

async function fetchArchidekt(url, review) {
  const match = url.match(ARCHIDEKT_RE);
  if (!match) throw new Error('Could not parse Archidekt deck ID from URL.');
  const deckId = match[1];

  // Use the Vite proxy in dev, or direct URL with CORS headers in production
  const apiUrl = `/api/archidekt/decks/${deckId}/`;

  const res = await fetchWithTimeout(apiUrl);
  if (!res.ok) {
    if (res.status === 404) throw new Error('Archidekt deck not found. Is the URL correct?');
    throw new Error(`Archidekt returned status ${res.status}`);
  }

  const data = await res.json();
  const cards = await resolveArchidektPrintings(data.cards, { review });
  return archidektToText({ ...data, cards }, { review });
}

function archidektToText(data, { review = false } = {}) {
  const mainLines = [];
  const sideLines = [];
  const commanderLines = [];
  const commanderNames = [];
  const skipped = [];
  let totalCards = 0;
  let cardsWithMeta = 0;

  const cards = data.cards || [];

  for (const entry of cards) {
    const cardName = entry.card?.oracleCard?.name || entry.card?.name;
    const name = cardName || 'Unknown';
    const qty = review ? entry.quantity ?? 1 : entry.quantity || 1;
    const setCode = entry.card?.edition?.editioncode || '';
    const collectorNumber = entry.card?.collectorNumber || '';
    const modifier = entry.modifier || 'Normal';
    const categories = (entry.categories || []).map((c) =>
      typeof c === 'string' ? c.toLowerCase() : (c.name || '').toLowerCase()
    );

    let line = `${qty} ${name}`;
    if (setCode) line += ` (${setCode})`;
    if (setCode && collectorNumber) line += ` [${collectorNumber}]`;
    const maybe = isArchidektExcluded(entry);
    if (review && (maybe || !cardName || unsupportedImportFinish(modifier))) {
      skipped.push({ raw: line, reason: maybe ? 'Maybeboard' : !cardName ? 'Missing card name' : `Unsupported finish (${modifier})` });
      continue;
    }
    if (maybe) continue;

    totalCards += qty;
    if (setCode && collectorNumber) cardsWithMeta += qty;
    if (modifier === 'Foil' || (review && String(modifier).toLowerCase() === 'foil')) line += ` *F*`;
    line += printingAnnotation(entry.card?.uid);

    if (categories.includes('commander') || categories.includes('commanders')) {
      commanderLines.push(line);
      commanderNames.push(name);
    } else if (categories.includes('sideboard')) {
      sideLines.push(line);
    } else {
      mainLines.push(line);
    }
  }

  let text = '';

  if (commanderLines.length > 0) {
    // Put commander under explicit header so parser can detect it
    text += 'Commander\n' + commanderLines.join('\n') + '\n\n';
  }

  text += mainLines.join('\n');

  if (sideLines.length > 0) {
    text += '\n\nSideboard\n' + sideLines.join('\n');
  }

  return { text, commanders: commanderNames, stats: { totalCards, cardsWithMeta }, ...(review ? { skipped, sourceName: data.name } : {}) };
}

// ---------------------------------------------------------------------------
// Moxfield
// ---------------------------------------------------------------------------

async function fetchMoxfield(url, review) {
  const match = url.match(MOXFIELD_RE);
  if (!match) throw new Error('Could not parse Moxfield deck ID from URL.');
  const deckId = match[1];

  const apiUrl = `/api/moxfield/v3/decks/all/${deckId}`;

  const res = await fetchWithTimeout(apiUrl);
  if (!res.ok) {
    if (res.status === 404) throw new Error('Moxfield deck not found. Is the URL correct?');
    if (res.status === 403)
      throw new Error(
        'Moxfield blocked the request. Try exporting your deck from Moxfield and pasting it instead.'
      );
    throw new Error(`Moxfield returned status ${res.status}`);
  }

  const data = await res.json();
  return moxfieldToText(data, { review });
}

function moxfieldToText(data, { review = false } = {}) {
  const sections = {
    commanders: [],
    mainboard: [],
    sideboard: [],
    companions: [],
  };
  const commanderNames = [];
  const skipped = [];
  let totalCards = 0;
  let cardsWithMeta = 0;

  // Moxfield organizes cards by board name
  const boards = data.boards || {};

  for (const [boardName, board] of Object.entries(boards)) {
    const cards = board.cards || {};
    const target = boardName.toLowerCase();

    const maybe = target === 'maybeboard' || target === 'considering';
    if (maybe && !review) continue;

    for (const [, cardEntry] of Object.entries(cards)) {
      const cardName = cardEntry.card?.name;
      const name = cardName || 'Unknown';
      const qty = review ? cardEntry.quantity ?? 1 : cardEntry.quantity || 1;
      const setCode = cardEntry.card?.set || '';
      const collectorNumber = cardEntry.card?.cn || '';
      const finish = cardEntry.finish || '';
      const isFoil = cardEntry.isFoil || finish === 'foil' || finish === 'etched' || (review && String(finish).toLowerCase() === 'foil');

      let line = `${qty} ${name}`;
      if (setCode) line += ` (${setCode})`;
      if (collectorNumber) line += ` [${collectorNumber}]`;
      if (review && (maybe || !cardName || unsupportedImportFinish(finish))) {
        skipped.push({ raw: line, reason: maybe ? 'Maybeboard' : !cardName ? 'Missing card name' : `Unsupported finish (${finish})` });
        continue;
      }

      totalCards += qty;
      if (setCode && collectorNumber) cardsWithMeta += qty;
      if (isFoil) line += ` *F*`;

      if (target === 'commanders' || target === 'commander') {
        sections.commanders.push(line);
        commanderNames.push(name);
      } else if (target === 'sideboard' || target === 'side') {
        sections.sideboard.push(line);
      } else if (target === 'companions' || target === 'companion') {
        sections.companions.push(line);
      } else if (target === 'mainboard' || target === 'main' || target === 'deck') {
        sections.mainboard.push(line);
      } else {
        // Unknown board — treat as mainboard
        sections.mainboard.push(line);
      }
    }
  }

  let text = '';

  if (sections.commanders.length > 0) {
    text += 'Commander\n' + sections.commanders.join('\n') + '\n\n';
  }
  if (sections.companions.length > 0) {
    text += sections.companions.join('\n') + '\n';
  }

  text += sections.mainboard.join('\n');

  if (sections.sideboard.length > 0) {
    text += '\n\nSideboard\n' + sections.sideboard.join('\n');
  }

  return { text, commanders: commanderNames, stats: { totalCards, cardsWithMeta }, ...(review ? { skipped, sourceName: data.name } : {}) };
}

// ---------------------------------------------------------------------------
// DeckCheck
// ---------------------------------------------------------------------------

async function fetchDeckcheck(url, review) {
  const hash = deckcheckId(url);
  if (!hash) throw new Error('Could not parse DeckCheck deck ID from URL.');

  const apiUrl = `/api/deckcheck/dc3/deck-cards/${encodeURIComponent(hash)}`;

  const res = await fetchWithTimeout(apiUrl);
  if (!res.ok) {
    if (res.status === 404) throw new Error('DeckCheck deck not found. Is the URL correct?');
    throw new Error(`DeckCheck returned status ${res.status}`);
  }

  const data = await res.json();
  return { ...deckcheckToText(data), ...(review ? { sourceName: data.name || data.deckName } : {}) };
}

function deckcheckToText(data) {
  const commanderNames = data.commanders || [];
  const cards = data.cards || {};

  let text = '';

  if (commanderNames.length > 0) {
    const commanderLines = commanderNames.map(name => `1 ${name}`);
    text += 'Commander\n' + commanderLines.join('\n') + '\n\n';
  }

  // Build mainboard from the cards map (name → quantity)
  // Exclude commanders from the mainboard
  const commanderSet = new Set(commanderNames.map(n => n.toLowerCase()));
  const mainLines = [];

  for (const [name, qty] of Object.entries(cards)) {
    if (commanderSet.has(name.toLowerCase())) continue;
    mainLines.push(`${qty} ${name}`);
  }

  text += mainLines.join('\n');

  let totalCards = commanderNames.length;
  for (const [, qty] of Object.entries(cards)) {
    if (typeof qty === 'number') totalCards += qty;
  }
  return { text, commanders: commanderNames, stats: { totalCards, cardsWithMeta: 0 } };
}

// ---------------------------------------------------------------------------
// TappedOut
// ---------------------------------------------------------------------------

async function fetchTappedOut(url) {
  const match = url.match(TAPPEDOUT_RE);
  if (!match) throw new Error('Could not parse TappedOut deck slug from URL.');
  const slug = match[1];

  const apiUrl = `/api/tappedout/mtg-decks/${slug}/?fmt=txt`;

  const res = await fetchWithTimeout(apiUrl);
  if (!res.ok) {
    if (res.status === 404) throw new Error('TappedOut deck not found. Is the URL correct?');
    if (res.status === 403) throw new Error('TappedOut blocked the request. Try exporting your deck and pasting it instead.');
    throw new Error(`TappedOut returned status ${res.status}`);
  }

  const text = (await res.text()).trim();
  if (!text) throw new Error('TappedOut returned an empty deck list.');

  // Count cards from the plain text
  let totalCards = 0;
  for (const line of text.split('\n')) {
    const m = line.match(/^(\d+)\s/);
    if (m) totalCards += parseInt(m[1], 10);
  }

  return { text, commanders: [], stats: { totalCards, cardsWithMeta: 0 } };
}

// ---------------------------------------------------------------------------
// Deckstats
// ---------------------------------------------------------------------------

async function fetchDeckstats(url) {
  const match = url.match(DECKSTATS_RE);
  if (!match) throw new Error('Could not parse Deckstats deck ID from URL.');
  const ownerId = match[1];
  const deckId = match[2];

  const apiUrl = `/api/deckstats/decks/${ownerId}/${deckId}/en?export_txt=1`;

  const res = await fetchWithTimeout(apiUrl);
  if (!res.ok) {
    if (res.status === 404) throw new Error('Deckstats deck not found. Is the URL correct?');
    throw new Error(`Deckstats returned status ${res.status}`);
  }

  const text = (await res.text()).trim();
  if (!text) throw new Error('Deckstats returned an empty deck list.');

  // Count cards from the plain text
  let totalCards = 0;
  for (const line of text.split('\n')) {
    const m = line.match(/^(\d+)\s/);
    if (m) totalCards += parseInt(m[1], 10);
  }

  return { text, commanders: [], stats: { totalCards, cardsWithMeta: 0 } };
}

// ---------------------------------------------------------------------------
// MTGGoldfish
// ---------------------------------------------------------------------------

async function fetchMtgGoldfish(url) {
  const match = url.match(MTGGOLDFISH_RE);
  if (!match) throw new Error('Could not parse MTGGoldfish deck ID from URL.');
  const deckId = match[1];

  // MTGGoldfish provides a text download at /deck/download/{id}
  const apiUrl = `/api/mtggoldfish/deck/download/${deckId}`;

  const res = await fetchWithTimeout(apiUrl);
  if (!res.ok) {
    if (res.status === 404) throw new Error('MTGGoldfish deck not found. Is the URL correct?');
    throw new Error(`MTGGoldfish returned status ${res.status}`);
  }

  const rawText = (await res.text()).trim();
  if (!rawText) throw new Error('MTGGoldfish returned an empty deck list.');

  // MTGGoldfish txt format: "4 Lightning Bolt\n..." with blank line before sideboard
  // The format is already compatible with our parser
  let totalCards = 0;
  for (const line of rawText.split('\n')) {
    const m = line.match(/^(\d+)\s/);
    if (m) totalCards += parseInt(m[1], 10);
  }

  return { text: rawText, commanders: [], stats: { totalCards, cardsWithMeta: 0 } };
}

// ---------------------------------------------------------------------------
// TCGPlayer
// ---------------------------------------------------------------------------

async function fetchTcgPlayer(url) {
  const match = url.match(TCGPLAYER_RE);
  if (!match) throw new Error('Could not parse TCGPlayer deck ID from URL.');
  const deckId = match[1];

  const apiUrl = `/api/tcgplayer/api/v1/decks/${deckId}`;

  const res = await fetchWithTimeout(apiUrl);
  if (!res.ok) {
    if (res.status === 404) throw new Error('TCGPlayer deck not found. Is the URL correct?');
    if (res.status === 403)
      throw new Error('TCGPlayer blocked the request. Try exporting your deck and pasting it instead.');
    throw new Error(`TCGPlayer returned status ${res.status}`);
  }

  const data = await res.json();
  return tcgPlayerToText(data);
}

function tcgPlayerToText(data) {
  const mainLines = [];
  const sideLines = [];
  const commanderLines = [];
  const commanderNames = [];
  let totalCards = 0;

  const entries = data.entries || data.cards || [];

  for (const entry of entries) {
    const name = entry.name || entry.cardName || 'Unknown';
    const qty = entry.quantity || 1;
    const boardType = (entry.boardType || entry.board || 'main').toLowerCase();

    totalCards += qty;

    const line = `${qty} ${name}`;

    if (boardType === 'commander' || boardType === 'commanders') {
      commanderLines.push(line);
      commanderNames.push(name);
    } else if (boardType === 'sideboard' || boardType === 'side') {
      sideLines.push(line);
    } else {
      mainLines.push(line);
    }
  }

  let text = '';
  if (commanderLines.length > 0) {
    text += 'Commander\n' + commanderLines.join('\n') + '\n\n';
  }
  text += mainLines.join('\n');
  if (sideLines.length > 0) {
    text += '\n\nSideboard\n' + sideLines.join('\n');
  }

  return { text, commanders: commanderNames, stats: { totalCards, cardsWithMeta: 0 } };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Fetch a deck list from a URL.
 * Returns { text, site, commanders, stats? }
 * stats: { totalCards: number, cardsWithMeta: number } — metadata coverage info
 * Throws Error with user-friendly message on failure.
 */
export async function fetchDeckFromUrl(url, { review = false } = {}) {
  const site = detectSite(url);

  if (site === 'archidekt') {
    return { ...await fetchArchidekt(url, review), site };
  }

  if (site === 'moxfield') {
    return { ...await fetchMoxfield(url, review), site };
  }

  if (site === 'deckcheck') {
    return { ...await fetchDeckcheck(url, review), site };
  }

  if (site === 'tappedout') {
    const { text, commanders, stats } = await fetchTappedOut(url);
    return { text, site, commanders, stats };
  }

  if (site === 'deckstats') {
    const { text, commanders, stats } = await fetchDeckstats(url);
    return { text, site, commanders, stats };
  }

  if (site === 'mtggoldfish') {
    const { text, commanders, stats } = await fetchMtgGoldfish(url);
    return { text, site, commanders, stats };
  }

  if (site === 'tcgplayer') {
    const { text, commanders, stats } = await fetchTcgPlayer(url);
    return { text, site, commanders, stats };
  }

  throw new Error(
    'Unsupported URL. Supported sites:\n' +
      '• Archidekt (archidekt.com/decks/...)\n' +
      '• Moxfield (moxfield.com/decks/...)\n' +
      '• MTGGoldfish (mtggoldfish.com/deck/...)\n' +
      '• TCGPlayer (infinite.tcgplayer.com/...)\n' +
      '• TappedOut (tappedout.net/mtg-decks/...)\n' +
      '• Deckstats (deckstats.net/decks/...)\n' +
      '• DeckCheck (deckcheck.co/app/builder/... or deckview/...)\n\n' +
      'For other sites, export your deck list and paste it directly.'
  );
}

// Exported for testing
export { archidektToText as _archidektToText, moxfieldToText as _moxfieldToText, deckcheckToText as _deckcheckToText, tcgPlayerToText as _tcgPlayerToText };
