const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STANDARD_MAGIC_BACK = '0aeebaf5-8c7d-4636-9e82-8c27447861f7';

/** Scryfall serves a printing's card_back_id from its separate card-back image CDN. */
export function scryfallMeldBackUrl(id, size = 'png') {
  if (typeof id !== 'string' || !UUID.test(id) || (size !== 'png' && size !== 'normal')) return null;
  const key = id.toLowerCase();
  if (key === STANDARD_MAGIC_BACK) return null;
  return `https://backs.scryfall.io/${size}/${key[0]}/${key[1]}/${key}.${size === 'png' ? 'png' : 'jpg'}`;
}

/** The meld result is the combined card. Only its components have physical half backs. */
export function resolvePrintMeld(card) {
  const parts = Array.isArray(card?.all_parts) ? card.all_parts : [];
  const results = parts.filter(part => part?.component === 'meld_result');
  if (results.some(part => part.id === card.id || part.name === card.name)) {
    return { error: 'This is the combined meld result. Add the individual front cards you want to print.' };
  }
  const [result] = results;
  // Some alternate treatments link to the main printing of the same component.
  // The related name establishes its role. The selected printing supplies its own exact back.
  const component = parts.some(part => part?.component === 'meld_part' && part.name === card?.name);
  if (card?.layout !== 'meld' || !component || results.length !== 1 || !UUID.test(result.id)
    || typeof result.name !== 'string' || !result.name.trim()) {
    return { error: 'Scryfall could not confirm the meld result for this printing. Choose another printing or remove this card.' };
  }
  const id = card.card_back_id;
  const imageUrl = scryfallMeldBackUrl(id);
  if (!imageUrl || !UUID.test(card.id) || id.toLowerCase() === card.id.toLowerCase()
    || id.toLowerCase() === result.id.toLowerCase() || card.digital === true || !Array.isArray(card.games) || !card.games.includes('paper')) {
    return { error: 'Scryfall has no verified meld half for this printing. Choose another paper printing or remove this card.' };
  }
  return { meldBack: { id: id.toLowerCase(), resultName: result.name }, faceName: `${result.name} (meld half)`,
    imageUrl, thumbnailUrl: scryfallMeldBackUrl(id, 'normal') };
}
