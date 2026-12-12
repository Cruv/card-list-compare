import { cardIdentityKey, normalizeCardName, normalizedName } from './cardIdentity.js';
import { parseLine } from './parser.js';

/** Check the identity after rendering CSV or provider fields in CLC's text grammar. */
export function matchesPrintedCard(line, card) {
  const parsed = parseLine(line);
  return !!parsed && normalizedName(parsed.name) === normalizedName(card.displayName.normalize('NFC')) &&
    (parsed.printingId || null) === (card.printingId || null) && parsed.quantity === card.quantity && parsed.setCode === (card.setCode || '') &&
    parsed.collectorNumber === (card.collectorNumber || '') && parsed.isFoil === !!card.isFoil;
}

const boardEntries = parsed => [...parsed.mainboard.values(), ...parsed.sideboard.values()];

/** Carry forward remaining printing quantities after reserving the destination's explicit copies. */
export function buildMetadataLookup(previous, destination) {
  const lookup = new Map();
  for (const entry of boardEntries(previous)) {
    if (!entry.setCode && !entry.collectorNumber) continue;
    const key = normalizeCardName(entry.displayName);
    if (!lookup.has(key)) lookup.set(key, []);
    lookup.get(key).push({ ...entry, printingKey: cardIdentityKey({ ...entry, displayName: key }) });
  }
  const reserved = boardEntries(destination).filter(entry => entry.setCode || entry.collectorNumber);
  // A legacy locator can match several pinned scans. Reserve the explicit UUIDs
  // first, then allocate remaining locator-only copies in their original order.
  for (const entry of reserved.sort((a, b) => Number(!!b.printingId) - Number(!!a.printingId))) {
    const key = normalizeCardName(entry.displayName);
    const printingKey = cardIdentityKey({ ...entry, displayName: key });
    let remaining = entry.quantity;
    for (const printing of lookup.get(key) ?? []) {
      const exact = printing.printingKey === printingKey;
      if (!exact && (entry.printingId || !printing.printingId || !printing.printingKey.startsWith(printingKey + '|'))) continue;
      const taken = Math.min(printing.quantity, remaining);
      printing.quantity -= taken;
      remaining -= taken;
      if (!remaining) break;
    }
  }
  return lookup;
}

export function takePrintingCopies(printings, quantity) {
  const result = [];
  if (!printings?.length) return result;
  let remaining = quantity;
  for (const printing of printings) {
    if (!printing.quantity) continue;
    const taken = Math.min(printing.quantity, remaining);
    result.push({ ...printing, quantity: taken });
    printing.quantity -= taken;
    remaining -= taken;
    if (!remaining) break;
  }
  // Additional copies follow the first allocated artwork, or the first saved
  // printing if every previous copy has already been used.
  if (remaining && result.length) result[0].quantity += remaining;
  else if (remaining) result.push({ ...printings[0], quantity: remaining });
  return result;
}
