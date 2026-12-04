import { appendCsvCards, parse } from './parser.js';
import { printCardKey } from './printSelection.js';

export function printTokenSourceCards(text, includeSideboard) {
  const { mainboard, sideboard } = parse(text);
  return [...mainboard.values(), ...(includeSideboard ? sideboard.values() : [])];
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
    const quantities = new Map();
    for (const row of [...printTokenSourceCards(text, true), ...printTokenSourceCards(otherText, true)]) {
      const key = printCardKey(row);
      quantities.set(key, (quantities.get(key) ?? 0) + row.quantity);
    }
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
    if ((previous && previous.scryfallId !== token.id) || (staged.has(key) && staged.get(key) !== token.id)) {
      throw new Error(`A different printing is staged for ${token.name}. Review that artwork choice before adding this printing.`);
    }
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
