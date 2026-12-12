import { deckBridgeLines } from './deckBridgeLines.js';
import { cardIdentityKey, normalizedName, normalizeCardName } from './cardIdentity.js';
// Match the explicit ManaSync availability contract. realOwned includes incoming originals.
function resolvedIdentity(card, cardMap) {
  const exact = cardMap?.get(cardIdentityKey({ ...card, printingId: card.scryfallId, isFoil: card.finish === 'foil' }));
  const generic = cardMap?.get(normalizedName(card.name));
  const matches = card.setCode && card.collectorNumber
    && exact?.setCode?.toLowerCase() === card.setCode.toLowerCase()
    && String(exact?.collectorNumber).toLowerCase() === String(card.collectorNumber).toLowerCase();
  return { ...card, oracleId: exact?.oracleId || generic?.oracleId || null,
    language: exact?.language || card.language,
    scryfallId: card.scryfallId || (matches ? exact.scryfallId || null : null) };
}
export function deckBridgeCards(parsed,cardMap,deckText) {
  const lines = deckBridgeLines(deckText);
  if (lines) return lines.map(entry => ({ ...entry, card: resolvedIdentity(entry.card, cardMap) }));
  if (!parsed) return [];
  const cards = [];
  for (const [section,entries] of [['mainboard',parsed.mainboard],['sideboard',parsed.sideboard]]) {
    for (const [key,entry] of entries || []) {
      cards.push({key:`${section}:${key}`,quantity:entry.quantity,section,card:resolvedIdentity({name:entry.displayName, scryfallId:entry.printingId,
        setCode:entry.setCode || '',collectorNumber:entry.collectorNumber || '',finish:entry.isFoil ? 'foil' : 'nonfoil',language:'en'},cardMap)});
    }
  }
  for (const name of parsed.commanders || []) if (!cards.some(v => normalizeCardName(v.card.name) === normalizeCardName(name))) {
    cards.push({key:`commander:${name}`,quantity:1,section:'commander',card:{name,oracleId:cardMap?.get(normalizedName(name))?.oracleId || null,
      scryfallId:null,setCode:'',collectorNumber:'',finish:'nonfoil',language:'en'}});
  }
  return cards;
}

/** Use the reviewed physical plan's copies, including its chosen snapshot and zones. */
export function printPlanBridgeCards(plan, cardMap) {
  return (plan?.cards || []).map((entry, index) => ({
    key: `print-plan:${index}:${cardIdentityKey(entry)}`,
    quantity: entry.quantity,
    ...(/\bToken\b/.test(plan.resolvedCards?.[index]?.typeLine) ? { isToken: true } : {}),
    card: { ...resolvedIdentity({
      name: entry.displayName, scryfallId: entry.printingId, setCode: entry.setCode || '',
      collectorNumber: entry.collectorNumber || '',
      finish: entry.isFoil ? 'foil' : 'nonfoil', language: 'en',
    }, cardMap), ...(plan.resolvedCards?.[index] ? {
      language: plan.resolvedCards[index].language || 'en',
      oracleId: plan.resolvedCards[index].oracleId || null,
      scryfallId: plan.resolvedCards[index].scryfallId || null,
    } : {}) },
  }));
}

// ManaSync's by=oracle rows use the lowercased card name when a lot has no Oracle ID.
function inventoryOracle(row) {
  return normalizedName(row.key) === normalizedName(row.name) ? null : row.key;
}
function indexOracleNames(cards, rows) {
  const ids = new Map();
  function record(name, oracleId) {
    if (!oracleId) return;
    const key = normalizeCardName(name);
    if (!ids.has(key)) ids.set(key, oracleId);
    else if (ids.get(key) !== oracleId) ids.set(key, null); // Multiple token identities can share a name.
  }
  for (const { card } of cards) record(card.name, card.oracleId);
  for (const row of rows) record(row.name, inventoryOracle(row));
  return ids;
}
/** One original in any printing covers unlimited proxy copies, across decks. */
export function ownershipFor(card, rows, known, { ids = indexOracleNames([{ card }], rows), isToken = false } = {}) {
  if (!known) return null;
  const name = normalizeCardName(card.name);
  const needsExactId = isToken || ids.get(name) === null;
  const oracle = card.oracleId || (!needsExactId && ids.get(name));
  if (needsExactId && !oracle) return null;
  const matches = rows.filter(row => (oracle && row.key === oracle)
    || (!needsExactId && !inventoryOracle(row) && normalizeCardName(row.name) === name));
  if (!oracle && !matches.length) return null;
  if (needsExactId && !matches.some(row => row.realOwned > 0)
    && rows.some(row => !inventoryOracle(row) && row.realOwned > 0 && normalizeCardName(row.name) === name)) return null;
  const result = { hasOriginal: false, incomingOnly: false, locations: [] };
  let originals = 0, received = 0, incoming = 0;
  for (const row of matches) {
    originals += Math.max(0, Number(row.realOwned) || 0); // Already includes incoming.
    received += Math.max(0, Number(row.received) || 0);
    incoming += Math.max(0, Number(row.incoming) || 0);
    result.locations.push(...(row.locations || []).filter(location => !location.isProxy));
  }
  result.hasOriginal = originals > 0;
  result.incomingOnly = originals > 0 && received === 0 && incoming > 0;
  return result;
}
export function withOriginalOwnership(cards, rows, known) {
  const oracleByName = indexOracleNames(cards, rows);
  return cards.map(entry => {
    const name = normalizeCardName(entry.card.name);
    const oracle = entry.card.oracleId || (!entry.isToken && oracleByName.get(name));
    const ownership = ownershipFor(entry.card, rows, known, { ids: oracleByName, isToken: entry.isToken });
    return { ...entry, ownership, shoppingKey: oracle ? `oracle:${oracle}` : `name:${name}` };
  });
}

export function shoppingText(cards) {
  const seen = new Set();
  return cards.filter(entry => {
    if (entry.ownership?.hasOriginal !== false || seen.has(entry.shoppingKey)) return false;
    seen.add(entry.shoppingKey);
    return true;
  }).map(entry => `1 ${entry.card.name}`).join('\n');
}
export function manaPoolLink(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `https://manapool.com/add-deck?deck=${encodeURIComponent(btoa(binary))}`;
}
