import { cardIdentityKey, normalizeCardName } from '../../src/lib/cardIdentity.js';
import { inspectDeckImport } from '../../src/lib/parser.js';
import { matchesPrintedCard } from '../../src/lib/printingMetadata.js';
import { formatDeckCardLine } from './deckToText.js';

export function archidektLineupKey(text) {
  const counts = new Map();
  for (const row of inspectDeckImport(text).accepted) {
    const key = JSON.stringify([row.section, normalizeCardName(row.displayName)]);
    counts.set(key, (counts.get(key) ?? 0) + row.quantity);
  }
  return JSON.stringify([...counts].sort(([a], [b]) => a.localeCompare(b)));
}

function copySlots(text) {
  return inspectDeckImport(text).accepted.map(row => {
    const name = normalizeCardName(row.displayName);
    return { row, name, printing: cardIdentityKey({ ...row, displayName: name }), remaining: row.quantity, matches: [] };
  });
}

// Reserve exact continuing printings for all rows before distributing remaining
// copies by name. Within each pass, keep copies in their board ahead of moves.
function matchCopies(requests, available) {
  const byName = new Map();
  for (const copy of available) {
    if (!byName.has(copy.name)) byName.set(copy.name, []);
    byName.get(copy.name).push(copy);
  }
  for (const exact of [true, false]) {
    for (const sameBoard of [true, false]) {
      for (const request of requests) {
        if (!request.remaining) continue;
        for (const copy of byName.get(request.name) ?? []) {
          if (!copy.remaining || (exact && copy.printing !== request.printing) ||
              (sameBoard && copy.row.section !== request.row.section)) continue;
          const quantity = Math.min(request.remaining, copy.remaining);
          request.matches.push({ saved: copy.saved, quantity });
          copy.remaining -= quantity;
          request.remaining -= quantity;
          if (!request.remaining) break;
        }
      }
    }
  }
}

export function keepArchidektLocalPrintings(currentText, sourceText, previousSourceText) {
  const local = copySlots(currentText).map(copy => ({ ...copy, saved: copy.row }));
  const previous = copySlots(previousSourceText ?? '');
  const incoming = copySlots(sourceText);

  // First attach the user's artwork to the old provider copies, including the
  // ones the provider removed. Then carry each surviving copy to its new board.
  matchCopies(previous, local);
  const previousCopies = [];
  for (const copy of previous) {
    for (const { saved, quantity } of copy.matches) {
      previousCopies.push({ ...copy, saved, remaining: quantity });
    }
    if (copy.remaining) previousCopies.push({ ...copy, saved: null });
  }
  matchCopies(incoming, previousCopies);
  // Also handle local additions and legacy decks without a provider baseline.
  matchCopies(incoming, local);

  const sections = { commander: new Map(), main: new Map(), sideboard: new Map() };
  function addCopy(row, printing, quantity) {
    if (!quantity) return;
    const card = { ...printing, displayName: row.displayName, quantity };
    const section = sections[row.section];
    const key = cardIdentityKey(card);
    const existing = section.get(key);
    if (existing) existing.quantity += quantity;
    else section.set(key, card);
  }
  for (const { row, matches, remaining } of incoming) {
    for (const { saved, quantity } of matches) addCopy(row, saved ?? row, quantity);
    addCopy(row, row, remaining);
  }
  const lines = section => [...section.values()].map(card => {
    const line = formatDeckCardLine(card.quantity, card.displayName, card.setCode, card.collectorNumber, card.isFoil);
    if (!matchesPrintedCard(line, card)) {
      throw new Error(`Check the saved name, set and collector number for ${card.displayName} before refreshing. The current version was preserved.`);
    }
    return line;
  });
  return [
    ...(sections.commander.size ? ['Commander', ...lines(sections.commander), ''] : []),
    ...lines(sections.main),
    ...(sections.sideboard.size ? ['', 'Sideboard', ...lines(sections.sideboard)] : []),
  ].join('\n');
}
