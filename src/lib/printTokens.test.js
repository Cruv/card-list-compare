import { describe, expect, it, vi } from 'vitest';
import { relatedPrintTokens, searchPrintTokens } from './printTokens.js';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const image = n => ({ normal: `https://cards.scryfall.io/normal/front/${n}.jpg` });
const token = (n, fields) => ({ name: 'Goblin', type_line: 'Token Creature — Goblin', layout: 'token', colors: ['R'],
  power: '1', toughness: '1', id: id(n), oracle_id: id(n + 100), set: 'tset', collector_number: String(n),
  image_uris: image(n), games: ['paper'], lang: 'en', ...fields });
const response = (data, rest = {}) => Response.json({ data, ...rest });

describe('printable tokens', () => {
  it('keeps exact same-name variants, paired faces, and gameplay details when searching by name', async () => {
    const first = token(1);
    const second = token(2, { colors: ['B', 'R'], oracle_text: 'Haste' });
    const paired = token(3, { name: 'Angel // Demon', image_uris: undefined, type_line: 'Token Creature — Angel // Token Creature — Demon',
      card_faces: [{ name: 'Angel', image_uris: image(3), power: '4', toughness: '4', colors: ['W'] }, { name: 'Demon', image_uris: image(4) }] });
    const fetchImpl = vi.fn(async () => response([first, second, paired, token(4, { games: ['arena'] }),
      token(5, { lang: 'de' }), token(6, { image_uris: { normal: 'https://wrong.example/a' } }),
      token(7, { type_line: 'Creature — Goblin' }), token(8, { collector_number: 'unrepresentable]' })], { has_more: true }));
    const { choices, hasMore } = await searchPrintTokens('Goblin', 2, { fetchImpl });
    const params = new URL(fetchImpl.mock.calls[0][0], 'https://clc.example').searchParams;
    expect(params.get('q')).toBe('t:token game:paper lang:en name:"Goblin"');
    expect(params.get('page')).toBe('2');
    expect(params.get('unique')).toBe('cards');
    expect(hasMore).toBe(true);
    expect(choices.map(card => card.id)).toEqual([id(1), id(2), id(3)]);
    expect(choices[1]).toMatchObject({ name: 'Goblin', setCode: 'tset', collectorNumber: '2', colors: ['B', 'R'], oracleText: 'Haste' });
    expect(choices[2]).toMatchObject({ power: '4', toughness: '4', faces: [{ name: 'Angel', face: 'front' }, { name: 'Demon', face: 'back' }] });
    await searchPrintTokens('Goblin', 1, { allPrintings: true, fetchImpl });
    expect(new URL(fetchImpl.mock.calls[1][0], 'https://clc.example').searchParams.get('unique')).toBe('prints');
  });

  it('follows only known source printings and token parts, grouping creators on the same exact printing', async () => {
    const part = n => ({ component: 'token', id: id(n), name: 'Goblin' });
    const sources = [
      { id: id(11), name: 'First creator', all_parts: [part(1), part(1), { component: 'combo_piece', id: id(4) }] },
      { id: id(12), name: 'Second creator', set: 'set', collector_number: '9', all_parts: [part(1), part(2)] },
      { id: id(13), name: 'Wrong named card', set: 'abc', collector_number: '1', all_parts: [part(5)] },
      token(16, { name: 'Goblin Shaman', all_parts: [part(16), part(2)] }),
    ];
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response(sources))
      .mockResolvedValueOnce(response([token(1), token(2), token(8)]));
    const choices = await relatedPrintTokens([
      { displayName: 'First creator', scryfallId: id(11) }, { displayName: 'First creator', scryfallId: id(11) },
      { displayName: 'Second creator', setCode: 'set', collectorNumber: '9' },
      { displayName: 'Mistyped creator', setCode: 'abc', collectorNumber: '1' }, { displayName: 'Goblin Shaman', scryfallId: id(16) },
    ], { fetchImpl });
    const requests = fetchImpl.mock.calls.map(([, options]) => JSON.parse(options.body).identifiers);
    expect(requests).toEqual([[{ id: id(11) }, { set: 'set', collector_number: '9' }, { set: 'abc', collector_number: '1' }, { id: id(16) }],
      [{ id: id(1) }, { id: id(2) }]]);
    expect(choices.map(({ id, creators }) => [id, creators])).toEqual([
      [id(1), ['First creator', 'Second creator']], [id(2), ['Goblin Shaman', 'Second creator']],
    ]);
  });

  it('paces collection batches at the provider limit and skips token detail requests if there are no token parts', async () => {
    const fetchImpl = vi.fn(async () => response([]));
    const cards = Array.from({ length: 90 }, (_, n) => ({ displayName: 'Creator ' + n, scryfallId: id(n) }));
    expect(await relatedPrintTokens(cards, { fetchImpl })).toEqual([]);
    expect(fetchImpl.mock.calls.map(([, options]) => JSON.parse(options.body).identifiers.length)).toEqual([75, 15]);
  });

  it('distinguishes empty search results, failed lookups and an abandoned suggestion request', async () => {
    expect(await searchPrintTokens('empty', 1, { fetchImpl: () => new Response(null, { status: 404 }) })).toEqual({ choices: [], hasMore: false });
    await expect(searchPrintTokens('Goblin', 1, { fetchImpl: () => response([]) })).rejects.toThrow('incomplete');
    await expect(relatedPrintTokens([{ displayName: 'Adeline' }], { fetchImpl: () => new Response(null, { status: 429 }) })).rejects.toThrow('could not load');
    const fetchImpl = vi.fn();
    await expect(relatedPrintTokens([{ displayName: 'Adeline' }], { fetchImpl, signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
