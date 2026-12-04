import { describe, expect, it } from 'vitest';
import { canPairPrintTokens, editPrintTokenPair, suggestPrintTokenPairs } from './printTokenPairs.js';

const token = (name, id = name) => ({ id, name, faces: [{ name, face: 'front' }] });
const treasure = token('Treasure');
const vampire = token('Vampire');
const clue = token('Clue');
const food = token('Food');
const native = { ...token('Thopter // Servo'), faces: [{ name: 'Thopter' }, { name: 'Servo' }] };
const choose = (token, quantity = 1) => ({ token, quantity });
const ids = pairs => pairs.map(({ front, back, quantity }) => [front.id, back?.id, quantity]);

describe('automatic multi-use token cards', () => {
  it('puts different selected tokens on one physical card, retaining exact printings', () => {
    expect(ids(suggestPrintTokenPairs([choose(treasure, 2), choose(vampire, 2)], [food], true)))
      .toEqual([['Treasure', 'Vampire', 2]]);
    expect(ids(suggestPrintTokenPairs([choose(treasure), choose(vampire)], [], false)))
      .toEqual([['Treasure', undefined, 1], ['Vampire', undefined, 1]]);
  });

  it('uses as many distinct selected faces as possible before filling spare backs', () => {
    const chosen = [choose(treasure, 4), choose(vampire), choose(clue, 2)];
    const pairs = suggestPrintTokenPairs(chosen, [food], true);
    expect(ids(pairs)).toEqual([['Treasure', 'Clue', 2], ['Treasure', 'Vampire', 1], ['Treasure', 'Vampire', 1]]);
    expect(new Set(pairs.map(pair => pair.key)).size).toBe(3);
    expect(suggestPrintTokenPairs(chosen, [food], true)).toEqual(pairs);
  });

  it('does not pair different art of the same gameplay token, or repeat a front when no alternative is available', () => {
    const otherArt = token('Treasure', 'another-printing');
    expect(canPairPrintTokens(treasure, otherArt)).toBe(false);
    expect(ids(suggestPrintTokenPairs([choose(treasure), choose(otherArt)], [treasure], true)))
      .toEqual([['Treasure', undefined, 1], ['another-printing', undefined, 1]]);
    expect(ids(suggestPrintTokenPairs([choose(treasure)], [otherArt, food], true))).toEqual([['Treasure', 'Food', 1]]);
    expect(canPairPrintTokens({ ...vampire, power: '1' }, { ...vampire, power: '2' })).toBe(true);
  });

  it('keeps the native front and back together by default and applies a chosen replacement', () => {
    const [pair] = suggestPrintTokenPairs([choose(native, 2)], [food], true);
    expect(pair).toMatchObject({ front: native, back: null, nativeBack: true, quantity: 2 });
    expect(editPrintTokenPair(pair, { back: clue })).toMatchObject({ front: native, back: clue, nativeBack: false, quantity: 2 });
  });

  it('keeps a customized spare back across searches and supports swapping exact printings', () => {
    const [before] = suggestPrintTokenPairs([choose(treasure)], [], true);
    const [after] = suggestPrintTokenPairs([choose(treasure)], [vampire], true);
    expect(after.key).toBe(before.key);
    const edited = editPrintTokenPair(after, { front: vampire, back: treasure });
    expect(edited).toMatchObject({ front: vampire, back: treasure, quantity: 1 });
    expect(editPrintTokenPair(after, { back: token('Treasure', 'other-printing') })).toBe(after);
  });
});
