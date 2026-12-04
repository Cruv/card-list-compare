import { normalizedName } from './cardIdentity.js';

function tokenGameIdentity(token) {
  return JSON.stringify([
    normalizedName(token.faces?.[0]?.name || token.name.split(' // ')[0]),
    normalizedName(token.typeLine?.split(' // ')[0]),
    [...(token.colors || [])].sort(),
    token.power || '', token.toughness || '', normalizedName(token.oracleText),
  ]);
}

export function canPairPrintTokens(front, back) {
  return tokenGameIdentity(front) !== tokenGameIdentity(back);
}

/** Use every selected face once before filling spare backs with another token. */
export function suggestPrintTokenPairs(selections, candidates, doubleSided) {
  const pairs = new Map();
  const groups = new Map();
  const add = (front, back, quantity, kind) => {
    // A spare-back edit follows its front even as search finds a new default.
    const key = JSON.stringify([front.id, kind, kind === 'selected' ? back.id : null]);
    const existing = pairs.get(key);
    if (existing) existing.quantity += quantity;
    else pairs.set(key, { key, front, back, quantity, ...(kind === 'native' ? { nativeBack: true } : {}) });
  };

  for (const [order, selection] of selections.entries()) {
    const { token, quantity } = selection;
    if (!doubleSided || token.faces?.length === 2) {
      add(token, null, quantity, doubleSided ? 'native' : 'single');
      continue;
    }
    const identity = tokenGameIdentity(token);
    if (!groups.has(identity)) groups.set(identity, { order, quantity: 0, printings: [] });
    const group = groups.get(identity);
    group.quantity += quantity;
    group.printings.push({ token, quantity, order });
  }

  const available = [...groups.values()];
  while (available.length > 1) {
    // Consume the largest distinct groups first so smaller groups do not get
    // used up pairing each other while more constrained copies remain.
    available.sort((a, b) => b.quantity - a.quantity || a.order - b.order);
    const [first, second] = available;
    const [a, b] = [first.printings[0], second.printings[0]];
    const [front, back] = a.order < b.order ? [a.token, b.token] : [b.token, a.token];
    add(front, back, 1, 'selected');
    for (const group of [first, second]) {
      if (--group.printings[0].quantity === 0) group.printings.shift();
      if (--group.quantity === 0) available.splice(available.indexOf(group), 1);
    }
  }

  if (available.length) {
    const pool = [...selections.map(({ token }) => token), ...candidates];
    for (const { token, quantity } of available[0].printings) {
      add(token, pool.find(back => canPairPrintTokens(token, back)) || null, quantity, 'spare');
    }
  }

  return [...pairs.values()];
}

export function editPrintTokenPair(pair, edit) {
  if (!edit?.back) return pair;
  const front = edit.front || pair.front;
  if (!canPairPrintTokens(front, edit.back)) return pair;
  return { ...pair, front, back: edit.back, nativeBack: false };
}
