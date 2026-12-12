import { appendCsvCards, parse } from './parser.js';
import { extraArtKey, extraArtSourceKey, printCardKey } from './printSelection.js';

export function printTokenSourceCards(text, includeSideboard) {
  return tokenCardsOnBoards(parse(text), includeSideboard);
}

function tokenCardsOnBoards({ mainboard, sideboard }, includeSideboard) {
  return [...mainboard.values(), ...(includeSideboard ? sideboard.values() : [])];
}

function quantitiesByPrinting(cards) {
  const quantities = new Map();
  for (const card of cards) {
    const key = printCardKey(card);
    quantities.set(key, (quantities.get(key) ?? 0) + card.quantity);
  }
  return quantities;
}

/** Describe a manual edit once for the active list and any saved source-import undo. */
export function extraCardEdit(oldText, newText, includeSideboard) {
  const before = parse(oldText), after = parse(newText);
  const oldCopies = quantitiesByPrinting(tokenCardsOnBoards(before, true));
  const newCopies = quantitiesByPrinting(tokenCardsOnBoards(after, true));
  const oldIncluded = includeSideboard ? oldCopies : quantitiesByPrinting(before.mainboard.values());
  const newIncluded = includeSideboard ? newCopies : quantitiesByPrinting(after.mainboard.values());
  return {
    addsCopies: [...newCopies].some(([key, count]) => count > (oldCopies.get(key) || 0)),
    oldCopies, newCopies, oldIncluded, newIncluded,
  };
}

/** Drop selections from deleted extras while keeping each surviving source copy's faces. */
export function reconcileExtraCardSelections(sourceText, edit, selections) {
  const sourceKeys = new Set(printTokenSourceCards(sourceText, true).map(printCardKey));
  const keep = key => {
    const extraKey = extraArtSourceKey(key);
    return extraKey === null ? !edit.oldCopies.has(key) || edit.newCopies.has(key) || sourceKeys.has(key) : edit.newCopies.has(extraKey);
  };
  const printingOverrides = selections.printingOverrides.filter(item => keep(item.selectionKey)).map(item => {
    let removed = (edit.oldIncluded.get(item.selectionKey) || 0) - (edit.newIncluded.get(item.selectionKey) || 0);
    if (removed <= 0 || (!item.tokenBacks && !item.frontOnlyQuantity)) return item;
    // Match splitTokenBackCopies in the print planner: extras take the sorted
    // paired backs first, then front-only copies, then the ordinary fallback.
    const { tokenBacks, frontOnlyQuantity, ...remaining } = item;
    const backs = [];
    for (const back of [...(tokenBacks || [])].sort((a, b) => a.selectionKey.localeCompare(b.selectionKey))) {
      const take = Math.min(removed, back.quantity);
      removed -= take;
      if (take < back.quantity) backs.push({ ...back, quantity: back.quantity - take });
    }
    if (backs.length) remaining.tokenBacks = backs;
    if (frontOnlyQuantity > removed) remaining.frontOnlyQuantity = frontOnlyQuantity - removed;
    return remaining;
  });
  return {
    printingOverrides,
    pendingArt: selections.pendingArt.filter(item => keep(item.selectionKey)),
    excludedCards: selections.excludedCards.filter(keep),
    removedCards: selections.removedCards.filter(item => keep(item.key)),
  };
}

export function reviewedTokenSidesMatch(requested, reviewed = []) {
  return requested.filter(choice => choice.tokenSides).every(choice => {
    const actual = reviewed.find(item => item.selectionKey === choice.selectionKey);
    if (actual?.scryfallId !== choice.scryfallId || actual.tokenSides !== choice.tokenSides
      || actual.frontOnlyQuantity !== choice.frontOnlyQuantity) return false;
    const backs = choice.tokenBacks ?? [];
    return (actual.tokenBacks?.length ?? 0) === backs.length && backs.every(back =>
      actual.tokenBacks.some(item => item.selectionKey === back.selectionKey && item.scryfallId === back.scryfallId && item.quantity === back.quantity));
  });
}

/** The print API accepts exact deck lines and batch-only art choices on both print paths. */
export function addPrintTokens(text, choices, overrides, pendingArt = [], { doubleSided, pairs, otherText = '' } = {}) {
  const selected = new Map(overrides.map(choice => [choice.selectionKey, choice]));
  const staged = new Map(pendingArt.map(choice => [choice.selectionKey, choice.scryfallId]));
  const copies = pairs ? pairs.map(({ front, back, quantity, nativeBack }) => ({ token: front, back, quantity, nativeBack })) : choices;
  const fallbacks = new Map();
  if (pairs && overrides.length) {
    const quantities = quantitiesByPrinting([...printTokenSourceCards(text, true), ...printTokenSourceCards(otherText, true)]);
    for (const item of overrides) {
      const paired = item.tokenBacks?.reduce((total, back) => total + back.quantity, 0) ?? 0;
      if (item.tokenSides && (quantities.get(item.selectionKey) ?? 0) > paired) fallbacks.set(item.selectionKey, item.tokenSides);
    }
  }
  const lines = [];
  for (const { token, back, quantity, nativeBack } of copies) {
    const key = printCardKey(token);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 250) throw new Error('Choose 1 to 250 copies of each token.');
    const previous = selected.get(key);
    const extraKey = extraArtKey(key);
    const extraChoice = selected.get(extraKey);
    if ((extraChoice && extraChoice.scryfallId !== token.id) || (staged.has(extraKey) && staged.get(extraKey) !== token.id)
      || (previous && previous.scryfallId !== token.id) || (staged.has(key) && staged.get(key) !== token.id)) {
      throw new Error(`A different printing is staged for ${token.name}. Review that artwork choice before adding this printing.`);
    }
    selected.delete(extraKey);
    const next = { ...previous, selectionKey: key, scryfallId: token.id };
    if (pairs) {
      // Native backs belong to every existing copy. Count just the new copies
      // explicitly requested front-only. Legacy whole-printing preferences persist.
      const preserveNative = token.faces?.length === 2 && fallbacks.get(key) !== 'front';
      if (!back) {
        const fallback = preserveNative || nativeBack ? 'both' : 'front';
        if (fallbacks.has(key) && fallbacks.get(key) !== fallback) {
          throw new Error(`${token.name} already has copies with different side settings. Use a different printing or remove those copies first.`);
        }
        fallbacks.set(key, fallback);
        if (preserveNative && !nativeBack) next.frontOnlyQuantity = (previous?.frontOnlyQuantity ?? 0) + quantity;
      }
      next.tokenSides = fallbacks.get(key) ?? (preserveNative ? 'both' : 'front');
      if (back) {
        const backKey = printCardKey(back);
        const backs = new Map(previous?.tokenBacks?.map(choice => [choice.selectionKey, choice]));
        const existing = backs.get(backKey);
        if (existing && existing.scryfallId !== back.id) throw new Error(`A different printing is already paired for ${back.name}.`);
        backs.set(backKey, { selectionKey: backKey, scryfallId: back.id, quantity: (existing?.quantity ?? 0) + quantity });
        next.tokenBacks = [...backs.values()];
      }
    } else if (doubleSided !== undefined) {
      next.tokenSides = doubleSided ? 'both' : 'front';
    }
    if (next.tokenSides) delete next.baseOnly;
    selected.set(key, next);
    lines.push(`${quantity} ${token.name} (${token.setCode}) [${token.collectorNumber}]`);
  }
  if (selected.size > 250) throw new Error('A batch can have up to 250 selected printings.');
  const csv = appendCsvCards(text, copies.map(({ token, quantity }) => ({ ...token, quantity })));
  const separator = text.includes('\r\n') ? '\r\n' : '\n';
  // Explicitly enter the mainboard after sideboard/commander headers or trailing blank lines.
  const result = csv ?? [...(text.trim() ? [text, 'Mainboard'] : []), ...lines].join(separator);
  if (result.length > 100000) throw new Error('The updated print list exceeds 100,000 characters.');
  return { text: result, printingOverrides: [...selected.values()] };
}
