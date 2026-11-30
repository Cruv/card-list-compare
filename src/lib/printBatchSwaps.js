import { normalizeCardName } from './cardIdentity.js';
import { parse } from './parser.js';

function addCopies(counts, displayName, quantity) {
  const key = normalizeCardName(displayName);
  const previous = counts.get(key);
  if (previous) previous.quantity += quantity;
  else counts.set(key, { displayName, quantity });
}

function deckCounts(text, includeSideboard) {
  const { mainboard, sideboard } = parse(text);
  const counts = new Map();
  for (const board of includeSideboard ? [mainboard, sideboard] : [mainboard]) {
    for (const { displayName, quantity } of board.values()) addCopies(counts, displayName, quantity);
  }
  return counts;
}

function positiveDifference(left, right) {
  const difference = new Map();
  for (const [key, { displayName, quantity }] of left) {
    const remaining = quantity - (right.get(key)?.quantity ?? 0);
    if (remaining > 0) difference.set(key, { displayName, quantity: remaining });
  }
  return difference;
}

const sortedRows = counts => [...counts.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));

/** Recover the deck's copy changes and the batch's actual contents from its frozen manifest. */
export function getPrintBatchSwaps(manifest) {
  const plan = manifest?.plan;
  const before = plan?.comparison ? plan.comparison.beforeText : plan?.source?.text;
  const after = plan?.comparison ? plan.list?.text : plan?.target?.text;
  if (typeof before !== 'string' || typeof after !== 'string' || !Array.isArray(manifest?.copies)) return null;

  const includeSideboard = plan.includeSideboard === true;
  const previous = deckCounts(before, includeSideboard);
  const next = deckCounts(after, includeSideboard);
  const cardsIn = positiveDifference(next, previous);
  const batch = new Map();
  for (const copy of manifest.copies) addCopies(batch, copy.displayName, 1);
  return {
    cardsIn: sortedRows(cardsIn),
    cardsOut: sortedRows(positiveDifference(previous, next)),
    extras: sortedRows(positiveDifference(batch, cardsIn)),
    missing: sortedRows(positiveDifference(cardsIn, batch)),
    totalCopies: manifest.copies.length,
    includeSideboard,
  };
}
