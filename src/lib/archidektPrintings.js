import { isArchidektExcluded, normalizedName, normalizePrintingId } from './cardIdentity.js';
import { PRINTING_BRACKET_BODY } from './constants.js';
import { unsupportedImportFinish } from './parser.js';

export function incompleteArchidektPrinting(name) {
  const error = new Error(`Archidekt’s exact printing for ${name} could not be verified. Check the selected printing in Archidekt and refresh again.`);
  error.code = 'incomplete_source_printing';
  return error;
}

function declaredLanguage(entry) {
  const language = entry.language ?? entry.lang ?? entry.card.language ?? entry.card.lang ?? entry.card.oracleCard?.lang;
  if (language == null) return '';
  const label = String(language.code ?? language.name ?? language).trim().toLowerCase();
  return label === 'english' ? 'en' : label;
}

function languageMatches(expected, code) {
  if (!expected) return true;
  if (typeof code !== 'string' || !code) return false;
  if (expected === code.toLowerCase()) return true;
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code).toLowerCase() === expected; }
  catch { return false; }
}

async function exactMetadata(ids) {
  const unique = [...new Set(ids)];
  const found = new Map();
  for (let index = 0; index < unique.length; index += 75) {
    if (index) await new Promise(resolve => setTimeout(resolve, 100));
    const batch = unique.slice(index, index + 75);
    try {
      const response = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json',
          ...(typeof window === 'undefined' ? { 'User-Agent': 'CardListCompare/1.0' } : {}) },
        body: JSON.stringify({ identifiers: batch.map(id => ({ id })) }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) break;
      const { data } = await response.json();
      if (!Array.isArray(data)) break;
      for (const card of data) {
        const id = normalizePrintingId(card?.id);
        if (batch.includes(id)) found.set(id, card);
      }
    } catch { break; } // Report the first unresolved source card, including after a partial response.
  }
  return found;
}

/** Recover missing fields only from a declared printing and verify any localized selection. */
export async function resolveArchidektPrintings(entries, { review = false } = {}) {
  if (!Array.isArray(entries)) throw new Error('Archidekt returned an incomplete deck.');
  const cards = [...entries];
  const pending = [];
  for (const [index, entry] of cards.entries()) {
    if (isArchidektExcluded(entry)) continue;
    const card = entry?.card;
    const name = card?.oracleCard?.name || card?.name;
    if (review && (!name || unsupportedImportFinish(entry?.modifier || 'Normal'))) continue;
    if (!name) throw incompleteArchidektPrinting('an unnamed card');
    const set = card.edition?.editioncode ?? '';
    const collector = card.collectorNumber ?? '';
    const id = normalizePrintingId(card.uid);
    const language = declaredLanguage(entry);
    const localized = language && language !== 'en';
    if ((card.uid != null && !id) || (set && (typeof set !== 'string' || !/^[a-z0-9]+$/i.test(set))) ||
        (collector && (typeof collector !== 'string' || !PRINTING_BRACKET_BODY.test(collector)))) throw incompleteArchidektPrinting(name);
    // Typical Archidekt cards have a set, collector number, printing UUID and an English oracle record.
    // A per-entry language can override that record and must agree with the selected printing.
    if (!set || !collector || localized || (id && (entry.language != null || entry.lang != null))) {
      if (!id) throw incompleteArchidektPrinting(name);
      pending.push({ index, id, name, set, collector, language });
    }
  }
  if (!pending.length) return cards;
  const byId = await exactMetadata(pending.map(row => row.id));
  for (const { index, id, name, set, collector, language } of pending) {
    const printing = byId.get(id);
    const faces = Array.isArray(printing?.card_faces) ? printing.card_faces : [];
    const names = [printing?.name, printing?.printed_name, ...faces.flatMap(face => [face?.name, face?.printed_name])];
    if (!printing || !names.some(candidate => normalizedName(candidate) === normalizedName(name)) ||
        !languageMatches(language, printing.lang) ||
        typeof printing.set !== 'string' || !/^[a-z0-9]+$/i.test(printing.set) || (set && printing.set.toLowerCase() !== set.toLowerCase()) ||
        typeof printing.collector_number !== 'string' || !PRINTING_BRACKET_BODY.test(printing.collector_number) ||
        (collector && printing.collector_number.toLowerCase() !== collector.toLowerCase())) throw incompleteArchidektPrinting(name);
    const entry = cards[index];
    cards[index] = { ...entry, card: { ...entry.card, edition: { ...entry.card.edition, editioncode: set || printing.set },
      collectorNumber: collector || printing.collector_number } };
  }
  return cards;
}
