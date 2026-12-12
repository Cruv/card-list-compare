import { describe, expect, it } from 'vitest';
import { deckTextIncompatibilities, inspectDeckImport, inspectDeckPaste, parse } from './parser.js';

const id = '11111111-1111-4111-a111-111111111111';
const otherId = '22222222-2222-4222-a222-222222222222';
const card = '1 Sol Ring (CMM) [396]';
const pin = `# [scryfall:${id}]`;
const otherPin = `# [scryfall:${otherId}]`;
const block = `${card}\n${pin}`;

describe('paste boundaries for exact printing comments', () => {
  it.each(['\n', '\r\n'])('preserves a card and its pin across partial pastes with %j endings', separator => {
    const draft = [card, pin, '1 Island'].join(separator);
    const atPin = card.length + 1; // textarea indices are LF-based
    for (const [start, end, pasted] of [
      [atPin, atPin, '1 Mana Crypt' + separator],
      [atPin, atPin, separator],
      [atPin, atPin + pin.length, otherPin],
      [atPin + pin.indexOf(id), atPin + pin.indexOf(id) + id.length, otherId],
      [0, card.length, '1 Mana Crypt'],
      [card.length, card.length, separator + '1 Mana Crypt'],
    ]) {
      const result = inspectDeckPaste(draft, pasted, start, end);
      expect(result.text).toBe(draft);
      expect(result.accepted[0]).toMatchObject({ displayName: 'Sol Ring', printingId: id });
    }
  });

  it('accepts a whole-card replacement, insertions outside a pair, and paste that keeps the same ID', () => {
    const replacement = '1 Mana Crypt\n' + otherPin;
    const change = inspectDeckPaste(block + '\n1 Island', replacement, 0, block.length);
    expect(change.text).toBe(replacement + '\n1 Island');
    expect(change.accepted[0]).toMatchObject({ displayName: 'Mana Crypt', printingId: otherId });
    expect(inspectDeckPaste(block, '1 Island\n', 0, 0).text).toBe('1 Island\n' + block);
    expect(inspectDeckPaste(block, '\n1 Island', block.length, block.length).text).toBe(block + '\n1 Island');
    expect(inspectDeckPaste(block, ' #Ramp', card.length, card.length).text).toBe(card + ' #Ramp\n' + pin);
  });

  it('keeps a clipboard ID off a preceding draft row and strips the ID along with a rejected pasted copy', () => {
    const draft = card + '\n';
    expect(inspectDeckPaste(draft, pin, draft.length, draft.length).text).toBe(draft);
    const paste = ['1 Island', '0 Bad', pin, '1 Opt'].join('\n');
    const result = inspectDeckPaste(draft, paste, draft.length, draft.length);
    expect(result.text).toBe(draft + '1 Island\n1 Opt');
    expect(result.accepted.every(row => !row.printingId)).toBe(true);
  });
});

describe('invalid Scryfall printing IDs', () => {
  it.each([
    card + '\n# [scryfall:bad]',
    card + '\n# [scryfall:' + id,
    block + '\n' + otherPin,
    card + ' [scryfall:bad]',
    card + ' [scryfall:' + id + ']\n' + otherPin,
  ])('reports an invalid selection on its card and respects board filtering', bad => {
    const text = '1 Island\nSideboard\n' + bad;
    expect(parse(text).problems).toMatchObject([{ line: 3, code: 'invalid_printing_id' }]);
    expect(parse(text).sideboard.size).toBe(0);
    expect(deckTextIncompatibilities(text, { includeSideboard: false })).toEqual([]);
    expect(deckTextIncompatibilities('Maybeboard\n' + bad)).toEqual([]);
    expect(inspectDeckImport(text).skipped).toMatchObject([{ line: 3, reason: expect.stringContaining('Scryfall UUID') }]);
  });

  it('reports invalid CSV ID cells only for included rows', () => {
    const header = 'Name,Count,Section,Scryfall ID';
    const text = [header, 'Sol Ring,1,Main,' + id, 'Island,1,Sideboard,broken', 'Opt,1,Maybeboard,broken'].join('\n');
    expect(parse(text).problems).toMatchObject([{ line: 3, code: 'invalid_printing_id' }]);
    expect(parse(text).sideboard.size).toBe(0);
    expect(deckTextIncompatibilities(text, { includeSideboard: false })).toEqual([]);
    expect(inspectDeckImport(text).accepted).toMatchObject([{ printingId: id }]);
  });
});
