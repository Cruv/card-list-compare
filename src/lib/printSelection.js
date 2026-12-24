import { normalizeCardName, normalizePrintingId } from './cardIdentity.js';

/** Stable requested-printing identity, before Scryfall supplies missing metadata. */
export function printCardKey(card) {
  const tuple = [normalizeCardName(card.displayName ?? card.name),
    String(card.setCode ?? card.set ?? '').trim().toLowerCase(),
    String(card.collectorNumber ?? card.collector_number ?? '').trim().toLowerCase()];
  if (card.printingId) tuple.push(card.printingId);
  return JSON.stringify(tuple);
}

export function parsePrintCardKey(key) {
  let tuple;
  try { tuple = JSON.parse(key); } catch { return null; }
  if (!Array.isArray(tuple) || ![3, 4].includes(tuple.length) ||
      tuple.some(value => typeof value !== 'string') || !tuple[0] ||
      (tuple.length === 4 && (!tuple[3] || normalizePrintingId(tuple[3]) !== tuple[3]))) return null;
  const [displayName, setCode, collectorNumber, printingId] = tuple;
  const card = { displayName, setCode, collectorNumber, ...(printingId && { printingId }) };
  return printCardKey(card) === key ? card : null;
}

const BASIC_LAND_NAMES = new Set(['plains', 'island', 'swamp', 'mountain', 'forest', 'wastes',
  'snow-covered plains', 'snow-covered island', 'snow-covered swamp', 'snow-covered mountain', 'snow-covered forest']);

/** Known names also work during metadata outages; unknown cards stay in review. */
export function isBasicLand(card) {
  const type = String(card.typeLine ?? card.type_line ?? '').split('—')[0];
  return (/\bBasic\b/i.test(type) && /\bLand\b/i.test(type))
    || BASIC_LAND_NAMES.has(normalizeCardName(card.displayName ?? card.name));
}

/** An extra-only art pick stays with the added copies when the source changes. */
export const extraArtKey = selectionKey => `extra:${selectionKey}`;
export const extraArtSourceKey = selectionKey => selectionKey?.startsWith('extra:') ? selectionKey.slice(6) : null;

/** The printing whose white text choice covers this face. Null when that artwork is never changed. */
export function textChoicePrinting(card, face) {
  if (face?.source !== 'scryfall' || face.sourceFace === 'meld_result') return null;
  // The back of a paired token is the front of another printing.
  return (face.sourceFace === 'front' ? face.identifier : card.scryfallId)?.toLowerCase() ?? null;
}
