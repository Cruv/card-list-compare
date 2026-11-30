import { describe, expect, it } from 'vitest';
import { getPrintBatchSwaps } from './printBatchSwaps.js';

const row = (displayName, quantity = 1) => ({ displayName, quantity });
const copies = (...names) => names.map(displayName => ({ displayName }));

describe('historical print batch swaps', () => {
  it('uses both frozen lists for swaps and one copy per manifest entry for the print order', () => {
    const plan = {
      comparison: { mode: 'changes', beforeText: '2 Island\n1 Plains\n1 Mind Stone' },
      list: { text: '1 Island\n3 Plains\n1 Sol Ring' },
      removedCards: [row('Plains', 2)], additionalCardText: '1 Sol Ring\n1 Lightning Bolt',
    };
    expect(getPrintBatchSwaps({ plan, copies: copies('Sol Ring', 'Sol Ring', 'Lightning Bolt') })).toEqual({
      cardsIn: [row('Plains', 2), row('Sol Ring')],
      cardsOut: [row('Island'), row('Mind Stone')],
      extras: [row('Lightning Bolt'), row('Sol Ring')], missing: [row('Plains', 2)],
      totalCopies: 3, includeSideboard: false,
    });
  });

  it('uses the batch’s saved board scope, counts commanders once and nets moves between included boards', () => {
    const plan = {
      mode: 'changes', source: { text: 'Commander\n1 Tatyova\n\n2 Counterspell\nSideboard\n1 Island' },
      target: { text: 'Commander\n1 Kinnan\n\n1 Counterspell\nSideboard\n1 Island\n1 Counterspell\n2 Wastes' },
    };
    expect(getPrintBatchSwaps({ plan, copies: copies('Kinnan') })).toMatchObject({
      cardsIn: [row('Kinnan')], cardsOut: [row('Counterspell'), row('Tatyova')], missing: [], extras: [],
    });
    expect(getPrintBatchSwaps({ plan: { ...plan, includeSideboard: true }, copies: copies('Kinnan') })).toMatchObject({
      cardsIn: [row('Kinnan'), row('Wastes', 2)], cardsOut: [row('Tatyova')], missing: [row('Wastes', 2)], includeSideboard: true,
    });
  });

  it('nets printing, finish and spelling variants by logical name, retaining the saved label for a changed quantity', () => {
    const beforeText = "1 Malakir Rebirth (ZNR) [111] *F*\n1 Nazgûl (LTR) 100\n2 Nazgul (LTR) 101\n1 Nature's Lore";
    const afterText = '2 Malakir Rebirth // Malakir Mire (ZNR) [111]\n3 NAZGUL (LTR) 102\n1 Nature’s Lore (C13) [154]';
    const plan = { mode: 'changes', replacePrintings: true, source: { text: beforeText }, target: { text: afterText } };
    expect(getPrintBatchSwaps({ plan, copies: copies('Malakir Rebirth', 'Nazgûl', 'NAZGUL', 'Nazgul') })).toEqual({
      cardsIn: [row('Malakir Rebirth // Malakir Mire')], cardsOut: [], extras: [row('Nazgûl', 3)], missing: [],
      totalCopies: 4, includeSideboard: false,
    });
  });

  it('recovers swaps for the whole-after-list printing option and counts retained batch cards separately', () => {
    const plan = { comparison: { mode: 'full', beforeText: '1 Island\n1 Forest' }, list: { text: '1 Island\n2 Swamp' } };
    expect(getPrintBatchSwaps({ plan, copies: copies('Island', 'Swamp', 'Swamp') })).toMatchObject({
      cardsIn: [row('Swamp', 2)], cardsOut: [row('Forest')], extras: [row('Island')], missing: [],
    });
  });

  it('recognizes an explicitly empty before-list and declines batches with no saved comparison', () => {
    const list = { text: '1 Island' };
    const batch = { copies: copies('Island') };
    expect(getPrintBatchSwaps({ ...batch, plan: { list, comparison: { mode: 'changes', beforeText: '' } } })).toMatchObject({
      cardsIn: [row('Island')], cardsOut: [], extras: [], missing: [],
    });
    for (const plan of [{ list }, { list, comparison: { mode: 'changes' } }, { target: list }, { source: list }]) {
      expect(getPrintBatchSwaps({ ...batch, plan })).toBeNull();
    }
    expect(getPrintBatchSwaps(null)).toBeNull();
  });
});
