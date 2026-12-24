import { describe, expect, it } from 'vitest';
import { printTextChoices, sameTextChoices, textChoicePrintings, textChoicesByCard } from './printTextChoices';
import { printProfilesLabel } from './printPaper';
import { loadPrintCreationIntent } from './printReview';

const [first, second, third] = ['0', 'a', 'f'].map(digit => `${digit.repeat(8)}-0000-4000-8000-000000000000`);
const card = (scryfallId, ...faces) => ({ scryfallId, faces: faces.length ? faces : [{ source: 'scryfall' }] });
const profiles = ['light-v1', 'medium-v1'];

describe('white text choices for individual cards', () => {
  it('belong to an exact printing with artwork that can be thickened', () => {
    const keys = value => textChoicePrintings(value).map(({ key }) => key);
    expect(keys(card(second.toUpperCase()))).toEqual([second]);
    expect(keys(card(first, { source: 'scryfall' }, { source: 'scryfall' }))).toEqual([first]);
    expect(keys(card(first, { source: 'saved-mpc' }, { source: 'scryfall' }))).toEqual([first]);
    expect(keys(card(first, { source: 'saved-mpc' }))).toEqual([]);
    expect(keys(card(first, { source: 'scryfall', sourceFace: 'meld_result' }))).toEqual([]);
    expect(keys(card(null))).toEqual([]);
    expect(keys({ scryfallId: first })).toEqual([]);
  });
  it('keep the two printings of a paired token apart', () => {
    const pair = { ...card(first, { face: 'front', source: 'scryfall', thumbnailUrl: 'treasure.jpg' },
      { face: 'back', source: 'scryfall', sourceFace: 'front', identifier: third.toUpperCase(), name: 'Clue', thumbnailUrl: 'clue.jpg' }), displayName: 'Treasure' };
    expect(textChoicePrintings(pair)).toEqual([{ key: first, face: 'front', name: 'Treasure', pictures: ['treasure.jpg'] },
      { key: third, face: 'back', name: 'Clue', pictures: ['clue.jpg'] }]);
    expect(printTextChoices({ resolvedCards: [pair] }, { [third]: 'light-v1' }, profiles)).toEqual([{ scryfallId: third, textProfile: 'light-v1' }]);
  });
  it('send only thickened cards that are in this batch, once each and in order', () => {
    const plan = { resolvedCards: [card(third), card(first), card(third), card(second)] };
    const byCard = textChoicesByCard([{ scryfallId: third, textProfile: 'medium-v1' }, { scryfallId: second, textProfile: 'standard' },
      { scryfallId: first, textProfile: 'light-v1' }, { scryfallId: '11111111-0000-4000-8000-000000000000', textProfile: 'light-v1' }]);
    const choices = printTextChoices(plan, byCard, profiles);
    expect(choices).toEqual([{ scryfallId: first, textProfile: 'light-v1' }, { scryfallId: third, textProfile: 'medium-v1' }]);
    expect(sameTextChoices(choices, structuredClone(choices))).toBe(true);
    expect(sameTextChoices(choices, undefined)).toBe(false);
    expect(sameTextChoices(undefined, undefined)).toBe(true);
    expect(sameTextChoices(choices, [{ ...choices[0], textProfile: 'medium-v1' }, choices[1]])).toBe(false);
    expect(printTextChoices(plan, byCard, ['medium-v1'])).toEqual([choices[1]]);
    expect(printTextChoices(null, byCard, profiles)).toEqual([]);
  });
  it('are named on the batch', () => {
    expect(printProfilesLabel({ textChoices: [{}] })).toBe('White text thickened on 1 card');
    expect(printProfilesLabel({ foilProfile: 'surge-v1', textChoices: [{}, {}] })).toBe('Surge foil · White text thickened on 2 cards');
    expect(printProfilesLabel({ textChoices: [] })).toBe('');
  });
  it('are recovered only with the exact die-cut PDF request they were sent with', () => {
    const read = value => loadPrintCreationIntent({ getItem: () => JSON.stringify(value) }, 'key');
    const request = { mode: 'changes', targetSnapshotId: 2, baselineSnapshotId: 1, artSource: 'scryfall', includeSideboard: false, replacePrintings: false,
      expectedPlanHash: 'a'.repeat(64), idempotencyKey: 'b'.repeat(48),
      queueOnReady: false, registrationMarks: false, paperSize: 'a4', printPreset: 'dahle-a4-punch', textChoices: [{ scryfallId: first, textProfile: 'light-v1' }] };
    expect(read(request)).toMatchObject(request);
    for (const change of [{ textChoices: [] }, { textChoices: 'all' }, { textChoices: [{ scryfallId: first, textProfile: 'standard' }] },
      { textChoices: [{ scryfallId: 'kratos', textProfile: 'light-v1' }] }, { textProfile: 'light-v1' }, { queueOnReady: true }, { printPreset: 'crowned-a4' }]) {
      expect(read({ ...request, ...change })).toBeNull();
    }
  });
});
