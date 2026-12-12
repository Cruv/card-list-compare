import { parse, inspectDeckImport } from '../../src/lib/parser.js';
import { CARD_LINE_PATTERN, PRINTING_BRACKET_BODY } from '../../src/lib/constants.js';
import { normalizeCardName, normalizedName } from '../../src/lib/cardIdentity.js';
import { buildMetadataLookup, matchesPrintedCard, takePrintingCopies } from '../../src/lib/printingMetadata.js';
import { formatDeckCardLine } from './deckToText.js';
import { fetchCardPrintings } from './scryfall.js';

/** Enrich ordinary card lines while preserving explicit printings and surrounding deck text. */
export async function enrichDeckText(newText, previousText) {
  if (!newText?.trim()) return newText;

  const previous = previousText ? buildMetadataLookup(parse(previousText), parse(newText)) : new Map();
  const parts = newText.split(/(\r?\n)/);
  const rows = [];
  for (const card of inspectDeckImport(newText).accepted) {
    if (card.collectorNumber || card.printingId) continue;
    const index = (card.line - 1) * 2;
    const match = parts[index].trim().match(CARD_LINE_PATTERN);
    // Annotated lines, inline commanders and CSV are left in their original syntax.
    if (!match || normalizedName(match[2].normalize('NFC')) !== normalizedName(card.displayName)) continue;
    const set = card.setCode.toLowerCase();
    const candidates = previous.get(normalizeCardName(card.displayName))?.filter(printing =>
      printing.collectorNumber && (!set || printing.setCode.toLowerCase() === set));
    rows.push({ card, index, name: match[2].trim(), candidates });
  }

  const names = [...new Set(rows.filter(row => !row.candidates?.length).map(row => row.card.displayName))];
  const fallback = names.length ? await fetchCardPrintings(names) : new Map();
  // Reserve matching previous copies for set-qualified rows before bare rows can consume them.
  for (const { card, index, name, candidates } of rows.sort((a, b) => Number(!!b.card.setCode) - Number(!!a.card.setCode))) {
    const copies = takePrintingCopies(candidates, card.quantity);
    if (!copies.length) {
      const found = fallback.get(card.displayName.toLowerCase());
      if (!found?.set || !/^[a-z0-9]+$/i.test(found.set) || !found.collectorNumber || !PRINTING_BRACKET_BODY.test(found.collectorNumber) ||
          (card.setCode && card.setCode.toLowerCase() !== found.set.toLowerCase())) continue;
      copies.push({ setCode: found.set, collectorNumber: found.collectorNumber, quantity: card.quantity });
    }
    const newline = parts[index + 1] || parts[index - 1] || '\n';
    const lines = [];
    for (const printing of copies) {
      const setCode = card.setCode || printing.setCode;
      const isFoil = card.isFoil || printing.isFoil;
      const line = formatDeckCardLine(printing.quantity, name, setCode, printing.collectorNumber, isFoil, printing.printingId);
      if (!matchesPrintedCard(line, { ...printing, displayName: name, setCode, isFoil })) break;
      lines.push(line.replace('\n', newline));
    }
    if (lines.length === copies.length) parts[index] = lines.join(newline);
  }
  return parts.join('');
}
