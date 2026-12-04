import { appendCsvCards, parse } from './parser.js';
import { printCardKey } from './printSelection.js';

export function printTokenSourceCards(text, includeSideboard) {
  const { mainboard, sideboard } = parse(text);
  return [...mainboard.values(), ...(includeSideboard ? sideboard.values() : [])];
}

/** The print API accepts exact deck lines and batch-only art choices on both print paths. */
export function addPrintTokens(text, choices, overrides, pendingArt = [], { doubleSided } = {}) {
  const selected = new Map(overrides.map(choice => [choice.selectionKey, choice]));
  const staged = new Map(pendingArt.map(choice => [choice.selectionKey, choice.scryfallId]));
  const lines = [];
  for (const { token, quantity } of choices) {
    const key = printCardKey(token);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 250) throw new Error('Choose 1 to 250 copies of each token.');
    if ((selected.has(key) && selected.get(key).scryfallId !== token.id) || (staged.has(key) && staged.get(key) !== token.id)) {
      throw new Error(`A different printing is staged for ${token.name}. Review that artwork choice before adding this printing.`);
    }
    selected.set(key, { ...selected.get(key), selectionKey: key, scryfallId: token.id,
      ...(doubleSided === undefined ? {} : { tokenSides: doubleSided ? 'both' : 'front' }) });
    lines.push(`${quantity} ${token.name} (${token.setCode}) [${token.collectorNumber}]`);
  }
  if (selected.size > 250) throw new Error('A batch can have up to 250 selected printings.');
  const csv = appendCsvCards(text, choices.map(({ token, quantity }) => ({ ...token, quantity })));
  const separator = text.includes('\r\n') ? '\r\n' : '\n';
  // Explicitly enter the mainboard after sideboard/commander headers or trailing blank lines.
  const result = csv ?? [...(text.trim() ? [text, 'Mainboard'] : []), ...lines].join(separator);
  if (result.length > 100000) throw new Error('The updated print list exceeds 100,000 characters.');
  return { text: result, printingOverrides: [...selected.values()] };
}
