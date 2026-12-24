import crypto from 'node:crypto';
import { parse, parseLine, deckTextIncompatibilities } from '../../src/lib/parser.js';
import { COMMENT_LINE, MAINBOARD_HEADER, SIDEBOARD_HEADER, COMMANDER_HEADER } from '../../src/lib/constants.js';
import { extraArtKey, extraArtSourceKey, parsePrintCardKey, printCardKey, isBasicLand } from '../../src/lib/printSelection.js';
import { normalizeCardName, normalizedName } from '../../src/lib/cardIdentity.js';
import { get } from '../db.js';
import { fetchCardImageUrls } from './scryfallImages.js';
import { scryfallMeldBackUrl, scryfallMeldResultUrl } from '../../src/lib/printMeld.js';
import { dahleGuideOptions, foilProfileOptions, newPrintPaperSelection, printPaperSelection, textProfileOptions } from './printPaper.js';
import { DOUBLE_FACED_FIRST } from './printWorkflow.js';

export const MAX_PRINT_COPIES = 250;
export const MAX_PRINT_LIST_TEXT_LENGTH = 100_000;
export const MAX_PRINT_LIST_NAME_LENGTH = 120;
export const PRINT_METADATA_TIMEOUT_MS = 60_000;
export const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
export function printError(message, status = 400) { return Object.assign(new Error(message), { status }); }
const locator = card => `${normalizeCardName(card.displayName)}|${(card.setCode || '').toLowerCase()}|${String(card.collectorNumber || '').toLowerCase()}`;
const identity = card => card.printingId ? `${locator(card)}|${card.printingId}` : locator(card);
const hasPrinting = card => !!(card.printingId || card.setCode || card.collectorNumber);
const SCRYFALL_PRINTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function entries(text, includeSideboard, label) {
  const deck = parse(text);
  if (deck.problems.length) {
    const [problem] = includeSideboard ? deck.problems : deckTextIncompatibilities(text, { includeSideboard });
    if (problem) throw printError(`${label} ${problem.reason.replace(/^Line /, 'line ')}`);
  }
  const result = new Map();
  for (const card of [...deck.mainboard.values(), ...(includeSideboard ? deck.sideboard.values() : [])]) {
    if (!Number.isSafeInteger(card.quantity) || card.quantity < 1) throw printError(`Invalid copy count for ${card.displayName}`);
    const key = identity(card);
    const previous = result.get(key);
    result.set(key, { ...card, isFoil: false, quantity: card.quantity + (previous?.quantity || 0) });
  }
  return result;
}

function consumeCopies(card, old) {
  if (!card || !old?.quantity) return;
  const count = Math.min(card.quantity, old.quantity);
  card.quantity -= count;
  old.quantity -= count;
}

function consumeQueue(card, queue) {
  while (card.quantity && queue && queue.index < queue.cards.length) {
    const old = queue.cards[queue.index];
    consumeCopies(card, old);
    if (!old.quantity) queue.index++;
  }
}

/** Physical copies aggregate zones and ignore foil (home printing cannot reproduce it). */
export function planPhysicalCopies(targetText, baselineText, { includeSideboard = false, replacePrintings = true, maxCopies = MAX_PRINT_COPIES } = {}) {
  const target = entries(targetText, includeSideboard, 'Target list');
  const baseline = entries(baselineText || '', includeSideboard, 'Baseline list');
  const remaining = [...target.values()].map(card => ({ ...card }));
  // Reserve every exact source row before assigning less-specific old copies.
  // Otherwise adding a pinned variant next to an existing legacy row can print
  // the legacy row instead of the newly added art.
  for (const card of remaining) consumeCopies(card, baseline.get(identity(card)));
  const unpinnedTargets = new Map();
  const pins = new Map();
  for (const old of baseline.values()) {
    if (!old.quantity || !old.printingId) continue;
    const key = `${normalizeCardName(old.displayName)}|${old.printingId}`;
    if (!pins.has(key)) pins.set(key, { cards: [], index: 0 });
    pins.get(key).cards.push(old);
  }
  for (const card of remaining) {
    if (!card.quantity) continue;
    if (card.printingId) {
      // The same UUID still identifies the face if an incomplete locator was filled in.
      consumeQueue(card, pins.get(`${normalizeCardName(card.displayName)}|${card.printingId}`));
      if (card.quantity) consumeCopies(card, baseline.get(locator(card)));
    } else {
      unpinnedTargets.set(locator(card), card);
    }
  }
  for (const old of baseline.values()) {
    if (old.quantity && old.printingId) consumeCopies(unpinnedTargets.get(locator(old)), old);
  }
  const byName = new Map();
  for (const old of baseline.values()) {
    if (!old.quantity) continue;
    const name = normalizeCardName(old.displayName);
    let group = byName.get(name);
    if (!group) {
      group = { all: { cards: [], index: 0 }, unspecified: { cards: [], index: 0 } };
      byName.set(name, group);
    }
    group.all.cards.push(old);
    if (replacePrintings && !hasPrinting(old)) group.unspecified.cards.push(old);
  }
  for (const card of remaining) {
    if (!card.quantity) continue;
    const group = byName.get(normalizeCardName(card.displayName));
    if (!group) continue;
    const queue = replacePrintings && hasPrinting(card) ? group.unspecified : group.all;
    consumeQueue(card, queue);
  }
  const cards = remaining.filter(card => card.quantity > 0);
  const total = cards.reduce((sum, card) => sum + card.quantity, 0);
  if (total > maxCopies) throw printError(`PDF jobs support at most ${maxCopies} physical copies. This request needs ${total}.`);
  return cards;
}

function positiveId(value, field, optional = true) {
  if (optional && (value === undefined || value === null)) return null;
  if (!Number.isSafeInteger(value) || value < 1) throw printError(`${field} must be a positive integer`);
  return value;
}
function flag(value, fallback, name) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw printError(`${name} must be true or false`);
  return value;
}
function containsControls(value, multiline = false) {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code === 127 || (code < 32 && !(multiline && [9, 10, 13].includes(code)))) return true;
  }
  return false;
}

function readPrintInputs(userId, deckId, options = {}) {
  if (deckId === null) return readStandalonePrintInputs(userId, options);
  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [deckId, userId]);
  if (!deck) throw printError('Deck not found', 404);
  const mode = options.mode || 'full';
  if (!['full', 'changes', 'tokens'].includes(mode)) throw printError('mode must be full, changes or tokens');
  const artSource = options.artSource || 'scryfall';
  if (!['scryfall', 'saved-mpc'].includes(artSource)) throw printError('artSource must be scryfall or saved-mpc');
  if (mode === 'tokens' && artSource !== 'scryfall') throw printError('Token-only batches use Scryfall artwork');
  const includeSideboard = flag(options.includeSideboard, false, 'includeSideboard');
  const replacePrintings = flag(options.replacePrintings, false, 'replacePrintings');
  const targetId = positiveId(options.targetSnapshotId, 'targetSnapshotId');
  const target = targetId
    ? get('SELECT * FROM deck_snapshots WHERE id = ? AND tracked_deck_id = ?', [targetId, deckId])
    : get('SELECT * FROM deck_snapshots WHERE tracked_deck_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', [deckId]);
  if (!target) throw printError('Target snapshot not found', 404);
  let source = null;
  if (mode === 'changes') {
    const sourceId = positiveId(options.baselineSnapshotId ?? deck.paper_snapshot_id, 'baselineSnapshotId', false);
    source = get('SELECT * FROM deck_snapshots WHERE id = ? AND tracked_deck_id = ?', [sourceId, deckId]);
    if (!source) throw printError('Baseline snapshot not found', 404);
    if (source.created_at > target.created_at || (source.created_at === target.created_at && source.id > target.id)) {
      throw printError('The baseline must be the target snapshot or an earlier version');
    }
  }
  const cards = mode === 'tokens' ? []
    : planPhysicalCopies(target.deck_text, source?.deck_text, { includeSideboard, replacePrintings, maxCopies: Infinity });
  let overrides = [];
  if (artSource === 'saved-mpc') {
    try { overrides = JSON.parse(deck.mpc_art_overrides || '[]'); } catch { throw printError('Saved artwork is invalid. Save the artwork choices again.'); }
    if (!Array.isArray(overrides) || overrides.length > 612) throw printError('Saved artwork is invalid');
    overrides = overrides.map(row => {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[1] || typeof row[1] !== 'object') throw printError('Saved artwork contains an invalid entry');
      return [row[0], {
        identifier: typeof row[1].identifier === 'string' ? row[1].identifier : null,
        extension: typeof row[1].extension === 'string' ? row[1].extension : null,
        sourceName: typeof row[1].sourceName === 'string' ? row[1].sourceName : null,
      }];
    }).sort((a, b) => a[0].localeCompare(b[0]));
  }
  const version = snapshot => snapshot && ({ id: snapshot.id, createdAt: snapshot.created_at, text: snapshot.deck_text, textHash: sha256(snapshot.deck_text) });
  const plan = {
    version: 2, deckId, deckName: deck.deck_name, requesterId: userId,
    mode, includeSideboard, replacePrintings, finishChangesRequireReprint: false,
    artSource, source: version(source), target: version(target), cards,
    totalCopies: cards.reduce((sum, card) => sum + card.quantity, 0),
    savedArtwork: overrides,
  };
  return plan;
}

/** Ad-hoc input has no snapshot to validate or preserve it on the user's behalf. */
function readStandalonePrintInputs(userId, options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw printError('A print-list request must be an object');
  if (options.mode !== undefined && options.mode !== 'adhoc') throw printError('Standalone print lists require mode adhoc');
  if (options.artSource !== undefined && options.artSource !== 'scryfall') throw printError('Standalone print lists use Scryfall artwork');
  if (options.targetSnapshotId != null || options.baselineSnapshotId != null) throw printError('Standalone print lists do not use deck snapshots');
  const includeSideboard = flag(options.includeSideboard, false, 'includeSideboard');
  const replacePrintings = flag(options.replacePrintings, false, 'replacePrintings');
  const text = options.cardText;
  if (typeof text !== 'string' || !text.trim()) throw printError('Add cards to the print list first');
  if (text.length > MAX_PRINT_LIST_TEXT_LENGTH) throw printError(`Print lists support at most ${MAX_PRINT_LIST_TEXT_LENGTH.toLocaleString('en-US')} characters`);
  if (containsControls(text, true)) throw printError('The print list contains unsupported control characters');
  if (options.listName !== undefined && typeof options.listName !== 'string') throw printError('listName must be text');
  const name = options.listName?.trim() || 'Print list';
  if (name.length > MAX_PRINT_LIST_NAME_LENGTH || containsControls(name)) throw printError(`Print-list names must be at most ${MAX_PRINT_LIST_NAME_LENGTH} characters on one line`);
  validateStandalonePrintText(text);
  let comparison;
  if (options.comparison !== undefined) {
    const input = options.comparison;
    if (!input || typeof input !== 'object' || Array.isArray(input) || !['changes', 'full'].includes(input.mode)) {
      throw printError('comparison must specify mode changes or full');
    }
    if (typeof input.beforeText !== 'string' || input.beforeText.length > MAX_PRINT_LIST_TEXT_LENGTH) {
      throw printError(`Comparison before-list must be text of at most ${MAX_PRINT_LIST_TEXT_LENGTH.toLocaleString('en-US')} characters`);
    }
    if (containsControls(input.beforeText, true)) throw printError('The comparison before-list contains unsupported control characters');
    if (input.beforeText.trim()) validateStandalonePrintText(input.beforeText, 'Comparison before-list');
    comparison = { mode: input.mode, beforeText: input.beforeText, beforeTextHash: sha256(input.beforeText) };
  }
  const cards = planPhysicalCopies(text, comparison?.mode === 'changes' ? comparison.beforeText : '', { includeSideboard, replacePrintings, maxCopies: Infinity });
  if (!cards.length && !comparison) throw printError('No cards are selected for printing. Add cards or include the sideboard.');
  return {
    version: 2, deckId: null, deckName: name, requesterId: userId, mode: 'adhoc',
    includeSideboard, replacePrintings, finishChangesRequireReprint: false,
    artSource: 'scryfall', source: null, target: null, list: { name, text, textHash: sha256(text) },
    ...(comparison ? { comparison } : {}),
    cards, totalCopies: cards.reduce((sum, card) => sum + card.quantity, 0), savedArtwork: [],
  };
}

function validateStandalonePrintText(text, label = 'Print-list') {
  const lines = text.trim().split(/\r?\n/);
  // Reuse the parser for CSV rows as well as plain card lines. The ordinary
  // parser tolerates invalid rows; a print request must never silently omit one.
  const csv = lines.length > 1 && lines[0].includes(',') && /quantity|count|name|card/i.test(lines[0]);
  const [problem] = deckTextIncompatibilities(text);
  if (problem) throw printError(`${label} ${problem.reason.replace(/^Line /, 'line ')}`);
  const csvHeader = csv && lines[0].split(',').map(field => field.trim().replace(/^"|"$/g, '').toLowerCase());
  if (csv && !csvHeader.some(field => ['name', 'card', 'card name', 'cardname'].includes(field))) {
    throw printError('CSV print lists need a Name or Card column');
  }
  for (let index = csv ? 1 : 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    if (csv) {
      const row = parse(`${lines[0]}\n${line}`);
      if (!row.mainboard.size && !row.sideboard.size) throw printError(`${label} line ${index + 1} is invalid or excluded by its CSV section. Remove it or correct its card name and positive whole-number quantity.`);
    } else if (!COMMENT_LINE.test(line) && !MAINBOARD_HEADER.test(line) && !SIDEBOARD_HEADER.test(line)
      && !COMMANDER_HEADER.test(line) && !parseLine(line)) {
      throw printError(`${label} line ${index + 1} is invalid. Use a card name and a positive whole-number quantity.`);
    }
  }
}

function printingSelection(key, label) {
  const selection = typeof key === 'string' && key.length <= 1000 && parsePrintCardKey(key);
  if (!selection) throw printError(`Invalid ${label} selection key`);
  return selection;
}

function normalizeTokenBacks(value, frontKey, frontId, tokenSides) {
  if (value === undefined) return undefined;
  if (!tokenSides || !Array.isArray(value) || !value.length || value.length > MAX_PRINT_COPIES) {
    throw printError('Token backs require an exact front printing and a list of paired token copies');
  }
  const keys = new Set(), ids = new Set();
  const backs = value.map(back => {
    if (!back || typeof back !== 'object' || Array.isArray(back) || typeof back.scryfallId !== 'string'
      || !SCRYFALL_PRINTING_ID.test(back.scryfallId) || !Number.isSafeInteger(back.quantity) || back.quantity < 1 || back.quantity > MAX_PRINT_COPIES) {
      throw printError('Each token back needs an exact printing and a positive whole copy count');
    }
    const { selectionKey, quantity } = back;
    const scryfallId = back.scryfallId.toLowerCase();
    const printing = printingSelection(selectionKey, 'token back');
    if (!printing.setCode || !printing.collectorNumber || Object.values(printing).some(value => containsControls(value))) throw printError('Each token back needs an exact name, set and collector number');
    if (printing.printingId && printing.printingId !== scryfallId) throw printError('The token back printing must match its saved ID');
    if (selectionKey === frontKey || scryfallId === frontId) throw printError('Choose a different token for the back');
    if (keys.has(selectionKey) || ids.has(scryfallId)) throw printError('Combine duplicate token back selections into one quantity');
    keys.add(selectionKey);
    ids.add(scryfallId);
    return { selectionKey, scryfallId, quantity };
  });
  return backs.sort((left, right) => left.selectionKey.localeCompare(right.selectionKey));
}

/** Edits affect this print order only; the source snapshot/list stays immutable. */
function selectPrintInputs(inputs, options) {
  const excludeBasicLands = flag(options.excludeBasicLands, true, 'excludeBasicLands') && inputs.mode !== 'tokens';
  const excluded = options.excludedCards ?? [];
  if (!Array.isArray(excluded) || excluded.length > 1000 || excluded.some(key => typeof key !== 'string' || key.length > 1000)) {
    throw printError('excludedCards must contain at most 1000 card selection keys');
  }
  for (const key of excluded) printingSelection(key, 'excluded card');
  const excludedCards = [...new Set(excluded)].sort();
  const overrides = options.printingOverrides ?? [];
  if (!Array.isArray(overrides) || overrides.length > MAX_PRINT_COPIES) throw printError(`printingOverrides must contain at most ${MAX_PRINT_COPIES} selected printings`);
  const selectedPrintings = new Map();
  let totalBacks = 0;
  for (const override of overrides) {
    if (!override || typeof override !== 'object' || Array.isArray(override)
      || typeof override.selectionKey !== 'string' || override.selectionKey.length > 1000
      || typeof override.scryfallId !== 'string' || !SCRYFALL_PRINTING_ID.test(override.scryfallId)) {
      throw printError('Every selected printing needs a card selection key and a valid Scryfall ID');
    }
    const extraKey = extraArtSourceKey(override.selectionKey);
    const printing = printingSelection(extraKey ?? override.selectionKey, 'printing');
    const { tokenSides, frontOnlyQuantity, baseOnly } = override;
    if (baseOnly !== undefined && (baseOnly !== true || extraKey || tokenSides || inputs.mode === 'tokens')) {
      throw printError('Source-only artwork applies only to source cards.');
    }
    if (extraKey && (tokenSides !== undefined || inputs.mode === 'tokens')) throw printError('Extra artwork applies only to added cards.');
    if (tokenSides !== undefined && (!['front', 'both'].includes(tokenSides) || !printing.setCode || !printing.collectorNumber)) {
      throw printError('Token sides require an exact printing and must be front or both');
    }
    if (frontOnlyQuantity !== undefined && (tokenSides !== 'both' || !Number.isSafeInteger(frontOnlyQuantity)
      || frontOnlyQuantity < 1 || frontOnlyQuantity > MAX_PRINT_COPIES)) {
      throw printError('Front-only token copies need a whole quantity from 1 to 250 and a two-sided printing preference');
    }
    if (selectedPrintings.has(override.selectionKey)) throw printError('A card can have only one selected printing');
    const scryfallId = override.scryfallId.toLowerCase();
    const tokenBacks = normalizeTokenBacks(override.tokenBacks, override.selectionKey, scryfallId, tokenSides);
    totalBacks += tokenBacks?.reduce((sum, back) => sum + back.quantity, 0) ?? 0;
    if (totalBacks > MAX_PRINT_COPIES) throw printError(`Choose up to ${MAX_PRINT_COPIES} custom token backs per batch`);
    selectedPrintings.set(override.selectionKey, { scryfallId, ...(baseOnly && { baseOnly }), ...(tokenSides === undefined ? {} : { tokenSides }),
      ...(tokenBacks ? { tokenBacks } : {}), ...(frontOnlyQuantity === undefined ? {} : { frontOnlyQuantity }) });
  }
  const printingOverrides = [...selectedPrintings].sort(([a], [b]) => a.localeCompare(b)).map(([selectionKey, choice]) => ({ selectionKey, ...choice }));
  const additionalCardText = options.additionalCardText ?? '';
  if (typeof additionalCardText !== 'string' || additionalCardText.length > MAX_PRINT_LIST_TEXT_LENGTH) throw printError(`Extra cards must be text of at most ${MAX_PRINT_LIST_TEXT_LENGTH.toLocaleString('en-US')} characters`);
  if (containsControls(additionalCardText, true)) throw printError('Extra cards contain unsupported control characters');
  if (additionalCardText.trim()) validateStandalonePrintText(additionalCardText);
  const extras = planPhysicalCopies(additionalCardText, '', { includeSideboard: inputs.includeSideboard, maxCopies: Infinity });
  const removedCards = [], excludedBasicLands = [], selected = new Map();
  const add = (card, origin) => {
    const originalKey = printCardKey(card);
    const extraKey = extraArtKey(originalKey);
    const splitExtra = origin === 'additional' && (selectedPrintings.has(extraKey) || selectedPrintings.get(originalKey)?.baseOnly);
    const selectionKey = splitExtra ? extraKey : originalKey;
    const row = { ...card, selectionKey, baseQuantity: origin === 'base' ? card.quantity : 0, additionalQuantity: origin === 'additional' ? card.quantity : 0 };
    if (origin === 'base' && excludedCards.includes(selectionKey)) { removedCards.push(row); return; }
    if (excludeBasicLands && isBasicLand(card)) { excludedBasicLands.push(row); return; }
    const previous = selected.get(selectionKey);
    selected.set(selectionKey, previous ? { ...previous, quantity: previous.quantity + row.quantity,
      baseQuantity: previous.baseQuantity + row.baseQuantity, additionalQuantity: previous.additionalQuantity + row.additionalQuantity } : row);
  };
  inputs.cards.forEach(card => add(card, 'base'));
  extras.forEach(card => add(card, inputs.mode === 'tokens' ? 'base' : 'additional'));
  const cards = [...selected.values()].map(card => {
    const choice = selectedPrintings.get(card.selectionKey);
    return choice ? { ...card, requestedScryfallId: choice.scryfallId, artSource: 'scryfall',
      ...(choice.tokenSides === undefined ? {} : { tokenSides: choice.tokenSides }),
      ...(choice.tokenBacks ? { tokenBacks: choice.tokenBacks } : {}),
      ...(choice.frontOnlyQuantity === undefined ? {} : { frontOnlyQuantity: choice.frontOnlyQuantity }) } : card;
  });
  const totalCopies = cards.reduce((sum, card) => sum + card.quantity, 0);
  if (!Number.isSafeInteger(totalCopies) || totalCopies > MAX_PRINT_COPIES) throw printError(`PDF jobs support at most ${MAX_PRINT_COPIES} physical copies. This request needs ${totalCopies}.`);
  return { ...inputs, excludeBasicLands, excludedCards, printingOverrides, additionalCardText,
    additionalTextHash: sha256(additionalCardText), removedCards, excludedBasicLands, cards, totalCopies };
}

/** Use the same name matching for review and generation, including full DFC aliases. */
export function savedPrintArt(savedArtwork, card, face) {
  const exact = new Map(savedArtwork.map(([name, art]) => [normalizedName(name), art]));
  const fronts = new Map(savedArtwork.map(([name, art]) => [normalizeCardName(name), art]));
  const name = card.faceNames?.[face === 'front' ? 0 : 1];
  const requestedIsFront = normalizeCardName(card.displayName) === normalizeCardName(name || card.displayName);
  return face === 'front'
    ? ((requestedIsFront && exact.get(normalizedName(card.displayName))) || fronts.get(normalizeCardName(name || card.displayName)))
    : exact.get(normalizedName(name));
}

function splitTokenBackCopies(card) {
  const { tokenBacks, frontOnlyQuantity, ...front } = card;
  if (!tokenBacks && !frontOnlyQuantity) return [card];
  const variants = [];
  let additional = card.additionalQuantity;
  let remaining = card.quantity;
  function takeCopies(requested, options) {
    const quantity = Math.min(remaining, requested);
    if (!quantity) return;
    // Copies added by the picker keep their paired faces when a suggested
    // copy with the same exact front is also present in the deck.
    const additionalQuantity = Math.min(quantity, additional);
    variants.push({ ...front, quantity, baseQuantity: quantity - additionalQuantity, additionalQuantity, ...options });
    remaining -= quantity;
    additional -= additionalQuantity;
  }
  for (const { quantity, ...tokenBack } of tokenBacks || []) takeCopies(quantity, { tokenBack });
  if (frontOnlyQuantity) takeCopies(frontOnlyQuantity, { tokenSides: 'front' });
  if (remaining) variants.push({ ...front, quantity: remaining, baseQuantity: remaining - additional, additionalQuantity: additional });
  return variants;
}

function tokenBackLookupKey(back) { return JSON.stringify([back.selectionKey, back.scryfallId]); }

function tokenBackRequests(cards) {
  const requests = new Map();
  for (const card of cards) {
    if (!card.tokenBack) continue;
    const { selectionKey, scryfallId } = card.tokenBack;
    const tokenBackKey = tokenBackLookupKey(card.tokenBack);
    const printing = parsePrintCardKey(selectionKey);
    requests.set(tokenBackKey, { ...printing, quantity: 1, tokenSides: 'front',
      requestedScryfallId: scryfallId, tokenBackKey });
  }
  return [...requests.values()];
}

function applyTokenFacePreference(card, requirePrintedLocator, resolvedBack) {
  if (!card.tokenSides || !card.scryfallId) return card;
  if (card.isPaperToken !== true || String(card.scryfallId).toLowerCase() !== card.requestedScryfallId
    || ((requirePrintedLocator || card.tokenBack) && card.selectionKey !== printCardKey(card))) {
    throw printError(`Choose an exact English paper token printing for ${card.displayName}.`);
  }
  if (card.isDFC && card.faceNames?.length !== 2) return card;
  const name = card.faceNames?.[0] || card.displayName;
  const front = card.imageUrls?.front;
  const thumbnail = card.thumbnailUrls?.front;
  if (card.tokenBack) {
    const { selectionKey, scryfallId } = card.tokenBack;
    const { displayName: requestedName, setCode, collectorNumber } = parsePrintCardKey(selectionKey);
    const backName = resolvedBack?.faceNames?.[0] || requestedName;
    if (resolvedBack?.scryfallId && (!resolvedBack.isPaperToken || resolvedBack.scryfallId.toLowerCase() !== scryfallId
      || selectionKey !== printCardKey({ ...resolvedBack, displayName: backName }))) {
      throw printError(`Choose an exact English paper token printing for the back of ${card.displayName} (${backName}).`);
    }
    if (card.oracleId && resolvedBack?.oracleId === card.oracleId) throw printError(`Choose a different token for the back of ${card.displayName}.`);
    const back = resolvedBack?.imageUrls?.front;
    const lookupFailures = (card.lookupFailures || []).filter(item => item.face !== 'back');
    if (!back) {
      const detail = resolvedBack?.lookupFailures?.find(item => item.face !== 'back')?.reason;
      lookupFailures.push({ face: 'back', reason: `The selected ${backName} back (${setCode.toUpperCase()} #${collectorNumber}) is unavailable${detail ? `: ${detail}` : ''}.` });
    }
    return { ...card, isDFC: true, faceNames: [name, backName], imageUrls: { front, back },
      thumbnailUrls: { front: thumbnail, back: resolvedBack?.thumbnailUrls?.front }, lookupFailures };
  }
  if (card.tokenSides === 'front') return { ...card, isDFC: false, faceNames: [name], imageUrls: { front },
    thumbnailUrls: { front: thumbnail }, lookupFailures: card.lookupFailures?.filter(item => item.face !== 'back') };
  if (card.isDFC) return card;
  // Repeating the reviewed URL reuses the verified front bytes for both faces.
  return { ...card, isDFC: true, faceNames: [name, name], imageUrls: { front, back: front },
    thumbnailUrls: { front: thumbnail, back: thumbnail } };
}

/** New reviews require the whole result. An existing job can still specify its reviewed half. */
export function isResolvedMeldPart(card, sourceFace = 'meld_result') {
  const back = card.meldBack;
  if (!back || sourceFace !== (back.sourceFace ?? 'meld_back')) return false;
  const backUrl = sourceFace === 'meld_result' ? scryfallMeldResultUrl(back.id)
    : sourceFace === 'meld_back' ? scryfallMeldBackUrl(back.id) : null;
  return card.layout === 'meld' && card.isDFC === true && card.faceNames?.length === 2
    && SCRYFALL_PRINTING_ID.test(card.scryfallId) && !!backUrl && back.id.toLowerCase() !== card.scryfallId.toLowerCase()
    && typeof back.resultName === 'string' && !!back.resultName.trim() && card.imageUrls?.back === backUrl;
}

/** Resolve exact printing/face identities before review; no image bytes are downloaded here. */
export async function buildPrintPlan(userId, deckId, options = {}) {
  const { paperSize, printPreset } = newPrintPaperSelection(options.paperSize, options.printPreset);
  const guides = dahleGuideOptions(printPreset, options);
  const color = foilProfileOptions(printPreset, options);
  const text = textProfileOptions(printPreset, options);
  const inputs = selectPrintInputs(readPrintInputs(userId, deckId, options), options);
  if (inputs.mode === 'tokens' && inputs.cards.some(card => !card.requestedScryfallId || !card.tokenSides || !card.setCode || !card.collectorNumber)) {
    throw printError('Choose each exact token printing in the token picker.');
  }
  const plannedCards = inputs.cards.flatMap(splitTokenBackCopies);
  const backRequests = tokenBackRequests(plannedCards);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Artwork metadata review exceeded 60 seconds. Review the print list again.')), PRINT_METADATA_TIMEOUT_MS);
  timer.unref?.();
  const lookupOptions = { allowIncomplete: true, resolveMeld: true, signal: controller.signal };
  let resolved;
  let resolvedBacks = [];
  try {
    resolved = await fetchCardImageUrls(inputs.cards, lookupOptions);
    if (backRequests.length) resolvedBacks = await fetchCardImageUrls(backRequests, lookupOptions);
  }
  finally { clearTimeout(timer); }
  const backByKey = new Map(resolvedBacks.map(back => [back.tokenBackKey, back]));
  const excludedBasicLands = [...inputs.excludedBasicLands];
  const selectedResolved = resolved.filter(card => {
    if (inputs.excludeBasicLands && isBasicLand(card)) { excludedBasicLands.push(card); return false; }
    return true;
  });
  const resolvedCards = selectedResolved.flatMap(splitTokenBackCopies).map(original => {
    const resolvedBack = original.tokenBack && backByKey.get(tokenBackLookupKey(original.tokenBack));
    const card = applyTokenFacePreference(original, inputs.mode === 'tokens', resolvedBack);
    const artSource = card.requestedScryfallId ? 'scryfall' : inputs.artSource;
    const identityKnown = !!card.scryfallId;
    const meld = card.layout === 'meld';
    const meldBack = meld && isResolvedMeldPart(card) ? card.meldBack : null;
    const unsupported = meld && !meldBack
      ? card.lookupFailures?.find(item => item.face === 'back' || item.face === 'card')?.reason
        || 'The full meld result could not be verified. Choose another printing with Pick art.'
      : card.isDFC && card.faceNames?.length !== 2 ? 'This multi-sided layout is not supported for printing' : null;
    // MPC provides its own pixels, but still requires a resolved physical layout.
    const lookupFailures = (card.lookupFailures || []).filter(item => artSource === 'scryfall' || item.face === 'card');
    const errors = lookupFailures.map(item => item.reason);
    if (!identityKnown && !errors.length) errors.push('Card/printing could not be resolved');
    if (unsupported && !errors.includes(unsupported)) errors.push(unsupported);
    const faces = (card.isDFC ? ['front', 'back'] : ['front']).map(face => {
      const name = card.faceNames?.[face === 'front' ? 0 : 1] || (face === 'front' ? card.displayName : 'Unknown back face');
      const meldReverse = meld && face === 'back';
      // A saved MPC choice does not identify the selected printing's linked Scryfall result.
      const art = artSource === 'saved-mpc' && !meldReverse ? savedPrintArt(inputs.savedArtwork, card, face) : null;
      const customBack = face === 'back' ? card.tokenBack : null;
      const backLocator = customBack ? JSON.parse(customBack.selectionKey) : null;
      const identifier = artSource === 'saved-mpc' ? art?.identifier || null
        : meldReverse ? meldBack?.id || null : customBack?.scryfallId || card.scryfallId || null;
      const selected = artSource === 'saved-mpc' ? /^[a-zA-Z0-9_-]{10,120}$/.test(identifier || '') : !!card.imageUrls?.[face];
      const faceError = lookupFailures.find(item => item.face === face)?.reason;
      const layoutError = meld && card.isDFC && face === 'front' ? null : unsupported;
      const meldArtError = meldReverse && artSource === 'saved-mpc' ? 'Use Pick art to select a Scryfall printing with the full meld result.' : null;
      const error = !identityKnown ? errors[0] : layoutError || meldArtError || (customBack && faceError) || (!selected
        ? artSource === 'saved-mpc' ? `No saved ${face} artwork selection for ${name}` : `No ${face} image URL available`
        : faceError || null);
      if (error && !errors.includes(error)) errors.push(error);
      return { face, name, source: artSource, identifier,
        thumbnailUrl: selected ? artSource === 'saved-mpc' ? `/api/mpc/thumbnail/${identifier}` : card.thumbnailUrls?.[face] || card.imageUrls?.[face] : null,
        sourceName: art?.sourceName || null, extension: art?.extension || null,
        ...(meldReverse && artSource === 'scryfall' && meldBack ? { sourceFace: meldBack.sourceFace } : {}),
        ...(backLocator ? { sourceFace: 'front', setCode: resolvedBack?.setCode || backLocator[1],
          collectorNumber: resolvedBack?.collectorNumber || backLocator[2] } : {}),
        status: error ? selected ? 'error' : 'missing' : 'ready', error };
    });
    return { ...card, artSource, layout: card.layout || null, isDFC: identityKnown && !unsupported ? !!card.isDFC : null,
      faceNames: card.faceNames || [], scryfallId: card.scryfallId || null, faces, errors };
  });
  // Resolution may take seconds. Do not accept artwork/snapshot edits made while it ran.
  if (JSON.stringify(selectPrintInputs(readPrintInputs(userId, deckId, options), options)) !== JSON.stringify(inputs)) {
    throw printError('Snapshots or artwork changed during preview. Review a fresh plan.', 409);
  }
  const missingArtwork = resolvedCards.flatMap(card => card.faces.filter(face => face.status !== 'ready').map(face => ({
    displayName: card.displayName, setCode: card.setCode, collectorNumber: card.collectorNumber,
    quantity: card.quantity, face: face.face, name: face.name, reason: face.error,
  })));
  const identitiesComplete = resolvedCards.every(card => card.scryfallId && typeof card.isDFC === 'boolean');
  const filteredKeys = new Set(excludedBasicLands.map(card => card.selectionKey));
  const cards = plannedCards.filter(card => !filteredKeys.has(card.selectionKey));
  const totalCopies = cards.reduce((sum, card) => sum + card.quantity, 0);
  const plan = { ...inputs, cards, totalCopies, excludedBasicLands, resolvedCards, missingArtwork,
    readyToGenerate: totalCopies > 0 && resolvedCards.length === cards.length && resolvedCards.every(card => !card.errors.length),
    ordinaryCopies: identitiesComplete ? resolvedCards.filter(card => !card.isDFC).reduce((sum, card) => sum + card.quantity, 0) : null,
    doubleFacedCopies: identitiesComplete ? resolvedCards.filter(card => card.isDFC).reduce((sum, card) => sum + card.quantity, 0) : null,
  };
  if (plan.ordinaryCopies > 0 && plan.doubleFacedCopies > 0) plan.sheetPacking = DOUBLE_FACED_FIRST;
  // Preserve the default Letter representation and previously frozen job inputs.
  const frozen = paperSize === 'letter' && !printPreset
    ? plan : { ...plan, paperSize, ...(printPreset ? { printPreset } : {}), ...guides, ...color, ...text };
  return { ...frozen, planHash: sha256(JSON.stringify(frozen)) };
}

export function publicPrintPlan(plan) {
  const version = snapshot => snapshot && ({ id: snapshot.id, createdAt: snapshot.createdAt, textHash: snapshot.textHash });
  const { savedArtwork: _saved, additionalCardText: _extraText, ...publicPlan } = plan;
  return { ...publicPlan, ...printPaperSelection(plan.paperSize, plan.printPreset), source: version(plan.source), target: version(plan.target),
    ...(plan.list ? { list: { name: plan.list.name, textHash: plan.list.textHash } } : {}),
    ...(plan.comparison ? { comparison: { mode: plan.comparison.mode, beforeTextHash: plan.comparison.beforeTextHash } } : {}) };
}
