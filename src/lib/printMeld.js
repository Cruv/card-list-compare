const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STANDARD_MAGIC_BACK = '0aeebaf5-8c7d-4636-9e82-8c27447861f7';

/** Older batches used a physical half from Scryfall's card-back catalogue. */
export function scryfallMeldBackUrl(id, size = 'png') {
  if (typeof id !== 'string' || !UUID.test(id) || (size !== 'png' && size !== 'normal')) return null;
  const key = id.toLowerCase();
  if (key === STANDARD_MAGIC_BACK) return null;
  return `https://backs.scryfall.io/${size}/${key[0]}/${key[1]}/${key}.${size === 'png' ? 'png' : 'jpg'}`;
}

/** Scryfall catalogs the complete result as a separate printing with its own front scan. */
export function scryfallMeldResultUrl(id, size = 'png') {
  if (typeof id !== 'string' || !UUID.test(id) || (size !== 'png' && size !== 'normal')) return null;
  const key = id.toLowerCase();
  if (key === STANDARD_MAGIC_BACK) return null;
  return `https://cards.scryfall.io/${size}/front/${key[0]}/${key[1]}/${key}.${size === 'png' ? 'png' : 'jpg'}`;
}

/** Place the complete linked result on each physical component for stacked play. */
export function resolvePrintMeld(card) {
  const parts = Array.isArray(card?.all_parts) ? card.all_parts : [];
  const results = parts.filter(part => part?.component === 'meld_result');
  const frontId = typeof card?.id === 'string' ? card.id.toLowerCase() : null;
  if (results.some(part => part.name === card.name || (typeof part.id === 'string' && part.id.toLowerCase() === frontId))) {
    return { error: 'This is the combined meld result. Add the individual front cards you want to print.' };
  }
  const [result] = results;
  // Some alternate treatments link to the main printing of the same component.
  // The name establishes the component's role. The result relationship selects the artwork.
  const component = parts.some(part => part?.component === 'meld_part' && part.name === card?.name);
  const imageUrl = scryfallMeldResultUrl(result?.id);
  if (card?.layout !== 'meld' || !UUID.test(card.id) || !component || results.length !== 1 || !imageUrl
    || typeof result.name !== 'string' || !result.name.trim()
    || parts.some(part => part?.component === 'meld_part' && typeof part.id === 'string' && part.id.toLowerCase() === result.id.toLowerCase())) {
    return { error: 'Scryfall could not confirm the meld result for this printing. Choose another printing or remove this card.' };
  }
  if (card.digital === true || !Array.isArray(card.games) || !card.games.includes('paper')) {
    return { error: 'Choose another paper printing to use the full meld result.' };
  }
  const id = result.id.toLowerCase();
  return { meldBack: { id, resultName: result.name, sourceFace: 'meld_result' }, faceName: `${result.name} (full meld result)`,
    imageUrl, thumbnailUrl: scryfallMeldResultUrl(id, 'normal') };
}
