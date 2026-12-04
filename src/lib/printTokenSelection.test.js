import { describe, expect, it } from 'vitest';
import { addPrintTokens, printTokenSourceCards } from './printTokenSelection';
import { loadStandalonePrintDraft, loadPrintCreationIntent } from './printReview';
import { printCardKey } from './printSelection';

const token = { id: '12ea399a-db78-4a87-8132-e537d026dc87', name: 'Treasure', setCode: 'tfin', collectorNumber: '25' };
const other = { ...token, id: '298d12b3-8c43-44fa-93fe-97615510f2c8', collectorNumber: '26' };
const another = { ...token, id: 'cb33ef7e-7ae0-4693-a654-6bc9576f0b48', name: 'Goblin', setCode: 'tmh3', collectorNumber: '8' };
const selection = (token, quantity = 1) => ({ token, quantity });
const override = token => ({ selectionKey: printCardKey(token), scryfallId: token.id });

describe('including token copies in a print list', () => {
  it('applies the chosen sides to newly picked tokens and preserves the choice on other printings', () => {
    const frontOnly = { ...override(token), tokenSides: 'front' };
    const batch = addPrintTokens('1 Treasure (tfin) [25]', [selection(other), selection(another)], [frontOnly], [], { doubleSided: true });
    expect(batch.printingOverrides).toEqual([frontOnly, { ...override(other), tokenSides: 'both' }, { ...override(another), tokenSides: 'both' }]);
    expect(addPrintTokens('', [selection(other)], [], [], { doubleSided: false }).printingOverrides).toEqual([{ ...override(other), tokenSides: 'front' }]);
  });
  it('retains same-name printings as distinct exact rows through review, draft restore and creation recovery', () => {
    const { text, printingOverrides } = addPrintTokens('', [selection(token, 3), selection(other)], []);
    expect(text).toBe('3 Treasure (tfin) [25]\n1 Treasure (tfin) [26]');
    expect(printTokenSourceCards(text, false)).toHaveLength(2);
    expect(printingOverrides).toEqual([override(token), override(other)]);
    const draft = { listName: 'Tokens', cardText: text, printingOverrides, includeSideboard: false };
    const intent = { ...draft, mode: 'adhoc', artSource: 'scryfall', expectedPlanHash: 'a'.repeat(64), idempotencyKey: 'a'.repeat(48), queueOnReady: false, replacePrintings: false };
    for (const [loader, source] of [[loadStandalonePrintDraft, draft], [loadPrintCreationIntent, intent]]) {
      expect(loader({ getItem: () => JSON.stringify(source) }, 'key')).toMatchObject(draft);
    }
  });

  it('appends to the mainboard after sideboard and keeps existing artwork and printings', () => {
    const original = '2 Summer Bloom (vis) [58]\r\n\r\n1 Treasure (tfin) [26]';
    const result = addPrintTokens(original, [selection(another, 2)], [override(other)]);
    expect(result.text.startsWith(original + '\r\n')).toBe(true);
    expect(printTokenSourceCards(result.text, false).map(card => card.displayName)).toEqual(['Summer Bloom', 'Goblin']);
    expect(printTokenSourceCards(result.text, true)).toHaveLength(3);
    expect(result.printingOverrides).toEqual([override(other), override(another)]);
  });

  it('keeps quoted CSV card identities and board scope when adding to an existing extra list', () => {
    const original = 'Name,Quantity,Set,Collector Number,Section,Finish\n"Carmen, Cruel Skymarcher",2,lcc,6,Mainboard,foil\nSwamp,3,znr,1,Sideboard,normal';
    const result = addPrintTokens(original, [selection(token)], []);
    expect(result.text.startsWith(original + '\n')).toBe(true);
    const rows = printTokenSourceCards(result.text, false);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ displayName: 'Carmen, Cruel Skymarcher', quantity: 2, setCode: 'lcc', collectorNumber: '6', isFoil: true });
    expect(rows[1]).toMatchObject({ displayName: 'Treasure', quantity: 1 });
    expect(printTokenSourceCards(result.text, true)).toHaveLength(3);
    const invalid = original + '\nBad,-1,set,1,Mainboard,normal';
    expect(addPrintTokens(invalid, [selection(token)], []).text.startsWith(invalid + '\n')).toBe(true);
  });

  it('retains collector-only, non-deck-line collector numbers, commanders and arbitrary CSV columns', () => {
    const original = 'Name,Quantity,Collector Number,Section\r\nSol Ring,1,12,Mainboard,annotation\r\n"Carmen, Cruel Skymarcher",1,A/B,Commander\r\nIsland,3,5,Sideboard';
    const quoted = { ...token, name: 'Goblin, "The Stabber"' };
    const { text } = addPrintTokens(original, [selection(quoted, 2)], []);
    expect(text).toContain('Name,Quantity,Collector Number,Section,Set Code\r\nSol Ring,1,12,Mainboard,,annotation');
    expect(text).toContain('"Carmen, Cruel Skymarcher",1,A/B,Commander\r\nIsland,3,5,Sideboard');
    expect(text).toContain('"Goblin, ""The Stabber""",2,25,,tfin');
    const main = printTokenSourceCards(text, false);
    expect(main).toMatchObject([{ displayName: 'Sol Ring', setCode: '', collectorNumber: '12' },
      { displayName: 'Carmen, Cruel Skymarcher', setCode: '', collectorNumber: 'A/B' },
      { displayName: quoted.name, quantity: 2, setCode: 'tfin', collectorNumber: '25' }]);
    expect(printTokenSourceCards(text, true)).toHaveLength(4);
  });

  it('adds missing quantity and collector column headers without changing earlier row values', () => {
    const original = 'Name,Set\nCabal Coffers,cmm\n';
    const result = addPrintTokens(original, [selection(token, 3)], []);
    expect(result.text).toBe('Name,Set,Quantity,Collector Number\nCabal Coffers,cmm\n"Treasure",tfin,3,25');
    expect(printTokenSourceCards(result.text, true)).toMatchObject([
      { displayName: 'Cabal Coffers', quantity: 1, setCode: 'cmm', collectorNumber: '' },
      { displayName: 'Treasure', quantity: 3, setCode: 'tfin', collectorNumber: '25' },
    ]);
  });

  it('preserves existing and staged art on conflicts and bounds the selected quantities', () => {
    const wrongArt = { ...override(token), scryfallId: other.id };
    expect(() => addPrintTokens('', [selection(token)], [wrongArt])).toThrow('different printing');
    expect(() => addPrintTokens('', [selection(token)], [], [wrongArt])).toThrow('different printing');
    expect(() => addPrintTokens('', [selection(token), selection({ ...token, id: other.id })], [])).toThrow('different printing');
    expect(addPrintTokens('', [selection(token)], [override(token)]).printingOverrides).toEqual([override(token)]);
    for (const quantity of [0, -1, 1.5, 251]) expect(() => addPrintTokens('', [selection(token, quantity)], [])).toThrow('copies');
  });
});
