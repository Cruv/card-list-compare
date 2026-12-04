import { normalizedName } from './cardIdentity.js';
import { parseLine } from './parser.js';
import { printingChoice } from './printArtPicker.js';
import { matchesIdentifier } from './scryfall.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const isToken = card => /\bToken\b/.test(card?.type_line || '');

function tokenChoice(card, creators = []) {
  if (!isToken(card) || !UUID.test(card?.id) || card.lang !== 'en'
    || !Array.isArray(card.games) || !card.games.includes('paper')) return null;
  const choice = printingChoice(card, card.oracle_id);
  if (!choice || typeof choice.setCode !== 'string' || !choice.setCode
    || typeof choice.collectorNumber !== 'string' || !choice.collectorNumber) return null;
  const line = parseLine(`1 ${choice.name} (${choice.setCode}) [${choice.collectorNumber}]`);
  if (!line || normalizedName(line.name) !== normalizedName(choice.name)
    || line.setCode !== choice.setCode || line.collectorNumber !== choice.collectorNumber) return null;
  const front = card.card_faces?.[0] || card;
  return { ...choice, typeLine: card.type_line, oracleText: front.oracle_text || '', colors: Array.isArray(front.colors) ? front.colors : [],
    power: front.power || '', toughness: front.toughness || '', creators };
}

/** Start with one printing per distinct token. The artwork view can request every printing. */
export async function searchPrintTokens(query, page = 1, { signal, allPrintings = false, fetchImpl = fetch } = {}) {
  const name = query.trim();
  if (!name || name.length > 200) throw new Error('Enter a token name of up to 200 characters.');
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('Token page is out of range.');
  const literal = name.replace(/["\\]/g, '\\$&');
  const params = new URLSearchParams({ q: `t:token game:paper lang:en name:"${literal}"`, unique: allPrintings ? 'prints' : 'cards',
    order: 'name', include_extras: 'true', page: String(page) });
  const response = await fetchImpl(`/api/scryfall/cards/search?${params}`, { signal, headers: { Accept: 'application/json' } });
  if (response.status === 404) return { choices: [], hasMore: false };
  if (!response.ok) throw new Error('Scryfall token search failed. Try again.');
  const result = await response.json();
  if (!Array.isArray(result.data) || result.data.length > 175 || typeof result.has_more !== 'boolean') {
    throw new Error('Scryfall returned an incomplete token search. Try again.');
  }
  return { choices: result.data.map(card => tokenChoice(card)).filter(Boolean), hasMore: result.has_more };
}

async function collection(identifiers, { signal, fetchImpl }) {
  const unique = [...new Map(identifiers.map(id => [JSON.stringify(id), id])).values()];
  const cards = [];
  for (let start = 0; start < unique.length; start += 75) {
    // Pace each POST, including the transition from creator cards to token printings.
    await new Promise(resolve => setTimeout(resolve, 100));
    signal?.throwIfAborted();
    const response = await fetchImpl('/api/scryfall/cards/collection', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ identifiers: unique.slice(start, start + 75) }), signal,
    });
    if (!response.ok) throw new Error('Scryfall could not load related tokens. Try again.');
    const result = await response.json();
    if (!Array.isArray(result.data) || result.data.length > 75) throw new Error('Scryfall returned an incomplete card collection. Try again.');
    cards.push(...result.data);
  }
  return cards;
}

/** Follow Scryfall's token relationships from the supplied cards, preserving exact known printings. */
export async function relatedPrintTokens(cards, { signal, fetchImpl = fetch } = {}) {
  const requests = [];
  for (const card of cards) {
    const name = card.displayName ?? card.name;
    if (!name) continue;
    const id = card.scryfallId;
    const set = card.setCode;
    if (UUID.test(id)) requests.push({ name, identifier: { id } });
    else if (card.collectorNumber) {
      if (set) requests.push({ name, identifier: { set, collector_number: card.collectorNumber } });
    } else {
      for (const alias of new Set([name, name.split(' // ')[0]])) {
        requests.push({ name, identifier: { name: alias, ...(set ? { set } : {}) } });
      }
    }
  }
  const sources = await collection(requests.map(request => request.identifier), { signal, fetchImpl });
  const creators = new Map();
  for (const card of sources) {
    if (!card?.name || !Array.isArray(card.all_parts)) continue;
    if (!requests.some(({ name, identifier }) => identifier.id ? identifier.id === card.id : matchesIdentifier(card, identifier, name))) continue;
    for (const part of card.all_parts) {
      if (part?.component !== 'token' || part.id === card.id || !UUID.test(part.id)) continue;
      if (!creators.has(part.id)) creators.set(part.id, new Set());
      creators.get(part.id).add(card.name);
    }
  }
  const tokens = await collection([...creators.keys()].map(id => ({ id })), { signal, fetchImpl });
  return tokens.filter(card => creators.has(card?.id))
    .map(card => tokenChoice(card, [...creators.get(card.id)].sort())).filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name) || a.setCode.localeCompare(b.setCode) || a.collectorNumber.localeCompare(b.collectorNumber));
}
