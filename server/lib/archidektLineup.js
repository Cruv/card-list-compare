import { cardIdentityKey, normalizeCardName } from '../../src/lib/cardIdentity.js';
import { inspectDeckImport, rewriteDeckPrintingRows } from '../../src/lib/parser.js';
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

function copySlot(row) {
  const name = normalizeCardName(row.displayName);
  const printing = cardIdentityKey({ ...row, displayName: name });
  const locator = row.setCode && row.collectorNumber
    ? cardIdentityKey({ ...row, displayName: name, printingId: undefined }) : null;
  return { row, name, printing, locator, remaining: row.quantity, matches: [] };
}

function copySlots(text) {
  return inspectDeckImport(text).accepted.map(copySlot);
}

function matchesLegacyLocator(a, b) {
  return !!a.locator && a.locator === b.locator && Boolean(a.row.printingId) !== Boolean(b.row.printingId);
}

// Reserve exact printings first, then pair pre-UUID copies by set, collector
// and finish. Only the remaining copies can be distributed by name.
function matchCopies(requests, available, compatible = () => true) {
  const byName = new Map();
  const boardBalance = new Map();
  function count(slot, quantity) {
    if (!boardBalance.has(slot.name)) boardBalance.set(slot.name, { main: 0, sideboard: 0, commander: 0 });
    boardBalance.get(slot.name)[slot.row.section] += quantity;
  }
  for (const copy of available) {
    if (!byName.has(copy.name)) byName.set(copy.name, []);
    byName.get(copy.name).push(copy);
    count(copy, -copy.remaining);
  }
  for (const request of requests) count(request, request.remaining);
  // If all board counts for a name stayed the same, a swap between boards
  // changes the two printings in place. Cross-board matches would undo it.
  const canMove = new Set([...boardBalance].filter(([, counts]) =>
    Object.values(counts).some(value => value !== 0)).map(([name]) => name));
  for (const matches of [(a, b) => a.printing === b.printing, matchesLegacyLocator, () => true]) {
    for (const sameBoard of [true, false]) {
      for (const request of requests) {
        if (!request.remaining) continue;
        for (const copy of byName.get(request.name) ?? []) {
          if (!copy.remaining || !matches(copy, request) ||
              ((sameBoard || !canMove.has(request.name)) && copy.row.section !== request.row.section) || !compatible(request.row, copy.row)) continue;
          const quantity = Math.min(request.remaining, copy.remaining);
          request.matches.push({ copy, quantity });
          copy.remaining -= quantity;
          request.remaining -= quantity;
          if (!request.remaining) break;
        }
      }
    }
  }
}

function sourceSlots(rawText, enrichedText) {
  const raw = copySlots(rawText);
  if (rawText === enrichedText) return raw;
  const specificFirst = [...raw].sort((a, b) => Number(!!b.row.setCode) - Number(!!a.row.setCode));
  matchCopies(specificFirst, copySlots(enrichedText), (a, b) => a.section === b.section && a.isFoil === b.isFoil &&
    (!a.setCode || a.setCode.toLowerCase() === b.setCode.toLowerCase()) &&
    (!a.collectorNumber || a.collectorNumber === b.collectorNumber) && (!a.printingId || a.printingId === b.printingId));
  return raw.flatMap(slot => [
    ...slot.matches.map(({ copy, quantity }) => ({ ...slot, enriched: copy.row, matches: [], remaining: quantity })),
    ...(slot.remaining ? [{ ...slot, matches: [] }] : []),
  ]);
}

function addCopies(cards, printing, quantity) {
  const key = cardIdentityKey(printing);
  const existing = cards.get(key);
  if (existing) existing.quantity += quantity;
  else cards.set(key, { ...printing, quantity });
}

export function reconcileArchidektPrintings(currentText, rawText, enrichedText, previousText, { replaceRoster, sourceRosterChanged, preferSourcePrintings }) {
  const local = copySlots(currentText);
  const previous = copySlots(previousText ?? '');
  const incoming = sourceSlots(rawText, enrichedText);
  // Assign retained copies to their old source printing before following each
  // copy to its new printing or board. A locally cut copy has no saved row.
  matchCopies(previous, local);
  const oldCopies = previous.flatMap(slot => [
    ...slot.matches.map(({ copy, quantity }) => ({ ...slot, priorPrinting: slot.printing, saved: copy, remaining: quantity })),
    ...(slot.remaining ? [{ ...slot, saved: null }] : []),
  ]);
  matchCopies(incoming, oldCopies);
  matchCopies(incoming, local.map(copy => ({ ...copy, saved: copy })));

  const sections = { commander: new Map(), main: new Map(), sideboard: new Map() };
  const assignments = new Map();
  function assignToRow(saved, printing, quantity) {
    if (!assignments.has(saved)) assignments.set(saved, new Map());
    addCopies(assignments.get(saved), { ...printing, displayName: saved.row.displayName }, quantity);
  }
  function assign(slot, match, quantity) {
    const saved = match?.saved;
    const source = slot.row;
    let printing = slot.enriched ?? source;
    if (saved) {
      // Background checks carry a local override while its upstream copy is
      // unchanged. An explicit refresh takes the provider's specified fields.
      const changedUpstream = match.priorPrinting != null ? match.priorPrinting !== slot.printing
        : sourceRosterChanged && previousText != null;
      // The first UUID-aware observation can pin an unchanged source copy.
      // Keep a deliberate local override when the ID is all the source added.
      const learnedId = match.priorPrinting && source.printingId && matchesLegacyLocator(match, slot);
      const keepOverride = learnedId && saved.printing !== match.priorPrinting;
      if (!preferSourcePrintings && (!changedUpstream || keepOverride)) printing = saved.row;
      else if (!source.printingId && !source.collectorNumber && (!source.setCode || source.setCode.toLowerCase() === saved.row.setCode.toLowerCase())) {
        printing = { ...saved.row, isFoil: source.isFoil };
      }
    }
    if (sourceRosterChanged) addCopies(sections[source.section], { ...printing, displayName: source.displayName }, quantity);
    else if (saved) assignToRow(saved, printing, quantity);
  }
  for (const slot of incoming) {
    for (const { copy, quantity } of slot.matches) assign(slot, copy, quantity);
    if (slot.remaining) assign(slot, null, slot.remaining);
  }
  if (!replaceRoster) {
    if (sourceRosterChanged) {
      // The owner already made the same quantity/board changes. Place the new
      // source printings into the surviving local rows, keeping their annotations.
      // Matching only against the old copies would drop a surviving printing
      // whenever the owner and Archidekt each removed a different copy.
      const desired = Object.entries(sections).flatMap(([section, cards]) =>
        [...cards.values()].map(card => copySlot({ ...card, section })));
      const saved = local.map(slot => copySlot(slot.row));
      matchCopies(desired, saved, (a, b) => a.section === b.section);
      for (const slot of desired) {
        for (const { copy, quantity } of slot.matches) assignToRow(copy, slot.row, quantity);
      }
    }
    const replacements = new Map();
    for (const [saved, cards] of assignments) {
      const allocated = [...cards.values()].reduce((sum, card) => sum + card.quantity, 0);
      if (allocated < saved.row.quantity) addCopies(cards, saved.row, saved.row.quantity - allocated);
      if (cards.size !== 1 || !cards.has(cardIdentityKey(saved.row))) {
        replacements.set(saved.row.line, [...cards.values()]);
      }
    }
    return rewriteDeckPrintingRows(currentText, replacements);
  }
  const lines = section => [...section.values()].map(card => {
    const line = formatDeckCardLine(card.quantity, card.displayName, card.setCode, card.collectorNumber, card.isFoil, card.printingId);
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
