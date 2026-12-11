import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEdhrecResearch, researchPath } from './edhrecResearch.js';
import { parse } from './parser.js';

afterEach(() => vi.unstubAllGlobals());

const commander = { name: 'Giada, Font of Hope', id: 'giada', num_decks: 461 };
const witch = { id: 'witch', name: 'Witch Enchanter', num_decks: 34, potential_decks: 60, lift: 2.4 };
const saga = { id: 'saga', name: "Urza's Saga" };
const section = (tag, cardviews) => ({ tag, cardviews });
const recommendations = (card, cardlists) => ({ container: { json_dict: { card, cardlists } } });
const average = (names, cards) => ({ deck: { commander: names, cards } });
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const cards = [
  { id: 'giada', name: commander.name, type_line: 'Legendary Creature — Angel' },
  { id: 'witch', name: 'Witch Enchanter // Witch-Blessed Meadow', card_faces: [
    { name: 'Witch Enchanter', type_line: 'Creature — Human Cleric' }, { name: 'Witch-Blessed Meadow', type_line: 'Land' },
  ] },
  { id: 'saga', name: saga.name, type_line: 'Enchantment Land — Saga' },
];

function sources(rec, deck, printings = cards) {
  const fetch = vi.fn(async (url, options) => {
    if (url.startsWith('https://json.edhrec.com/pages/commanders/')) return json(rec);
    if (url.startsWith('https://json.edhrec.com/pages/average-decks/')) return deck ? json(deck) : json({}, 403);
    if (url !== '/api/scryfall/cards/collection') throw new Error('Unexpected fetch');
    const ids = JSON.parse(options.body).identifiers;
    expect(ids.length).toBeLessThanOrEqual(75);
    return json({ data: printings.filter(c => ids.some(i => i.id === c.id || i.name === c.name)) });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('EDHREC cohort selection', () => {
  it('defaults commander names to upgraded/expensive and preserves the path filters of pasted URLs', () => {
    expect(researchPath('Hazezon, Shaper of Sand')).toBe('hazezon-shaper-of-sand/upgraded/expensive');
    expect(researchPath('Atraxa, Praetors’ Voice', { bracket: 'optimized', budget: '' })).toBe('atraxa-praetors-voice/optimized');
    expect(researchPath('https://edhrec.com/average-decks/test/core/lands/budget/?utm_source=mail#instants')).toBe('test/core/lands/budget');
    expect(researchPath('edhrec.com/commanders/test')).toBe('test');
    expect(researchPath('Giada, Font of Hope', { theme: '+1/+1 Counters' })).toBe('giada-font-of-hope/upgraded/plus-1-plus-1-counters/expensive');
    expect(researchPath('Hapatra', { theme: '-1/-1 counters' })).toBe('hapatra/upgraded/minus-1-minus-1-counters/expensive');
    expect(researchPath('https://edhrec.com/commanders/test/core/budget', { theme: 'Deserts' })).toBe('test/core/budget');
    expect(researchPath('Kratos, God of War + Atreus, Impulsive Son')).toBe('kratos-god-of-war-atreus-impulsive-son/upgraded/expensive');
    expect(researchPath('Jorn, God of Winter // Kaldring, the Rimestaff')).toBe('jorn-god-of-winter/upgraded/expensive');
    expect(() => researchPath('https://edhrec.com/commanders/test?f=foo')).toThrow(/query filter/i);
    expect(() => researchPath('https://edhrec.com.example/commanders/test')).toThrow(/EDHREC/);
  });
});

describe('EDHREC reference and research blocks', () => {
  it('keeps the average mainboard quantities and command zone, all distinct recommendations and EDHREC statistics', async () => {
    const tokenMaker = { id: 'speaker', name: 'Speaker of the Heavens' };
    const rec = recommendations(commander, [
      section('newcards', [witch]), section('highliftcards', [witch, tokenMaker]),
      section('topcards', [tokenMaker]), section('lands', [witch, saga]),
      section('sorceries', Array.from({ length: 52 }, (_, i) => ({ name: 'Spell ' + i }))),
    ]);
    const deck = average([commander.name], { Land: [['Plains', 98]], Creature: [[witch.name, 1]] });
    sources(rec, deck);
    const result = await loadEdhrecResearch(commander.name);
    expect(result.deckCount).toBe(461);
    expect(result.commanders).toEqual([commander.name]);
    expect(result.referenceIssue).toBe('');
    const parsed = parse(result.reference.text);
    expect(result.reference.count).toBe(100);
    expect(result.heatmapReference).toMatchObject({ text: result.reference.text, count: 100, changes: [] });
    expect(parsed.commanders).toEqual([commander.name]);
    expect(parsed.mainboard.get('plains').quantity).toBe(98);
    expect(parsed.mainboard.get('witch enchanter // witch-blessed meadow').quantity).toBe(1);
    expect(result.blocks[0].text).toBe('1 Speaker of the Heavens\n1 Witch Enchanter // Witch-Blessed Meadow');
    expect(result.blocks[0].cards[1]).toMatchObject({ lift: 2.4, decks: 34, eligibleDecks: 60, inclusion: 34 / 60 });
    expect(result.blocks.slice(1).map(b => [b.label, b.count])).toEqual([['Sorceries (1/2)', 50], ['Sorceries (2/2)', 2], ['Lands', 1]]);
    expect(result.cardCount).toBe(55);
    expect(result.warnings).toHaveLength(1);
  });

  it('follows a canonical partner alias only when its cohort matches; treats each partner as one commander', async () => {
    const a = { name: 'Partner A', id: 'a' }, b = { name: 'Partner B', id: 'b' };
    const pair = { name: 'Partner A // Partner B', is_partner: true, cards: [a, b] };
    const fetch = sources(recommendations(pair, [section('topcards', [witch])]),
      average([a.name, b.name], { Land: [['Island', 98]] }));
    fetch.mockImplementationOnce(async () => json({ redirect: '/commanders/partner-a-partner-b/core/budget' }));
    const result = await loadEdhrecResearch('https://edhrec.com/commanders/partner-b-partner-a/core/budget');
    expect(result.sourceUrl).toBe('https://edhrec.com/commanders/partner-a-partner-b/core/budget');
    expect(result.averageUrl).toBe('https://edhrec.com/average-decks/partner-a-partner-b/core/budget');
    expect(parse(result.reference.text).commanders).toEqual(['Partner A', 'Partner B']);
    expect(result.reference.count).toBe(100);
    fetch.mockImplementationOnce(async () => json({ redirect: '/commanders/partner-a-partner-b' }));
    await expect(loadEdhrecResearch('Partner B + Partner A')).rejects.toThrow(/different cohort/);
  });

  it('does not let a missing, wrong-command-zone or short average prevent copying recommendations', async () => {
    const rec = recommendations(commander, [section('creatures', [witch])]);
    for (const [deck, message] of [
      [null, /no page/],
      [average(['Different Commander'], { Land: [['Plains', 99]] }), /different commanders/],
      [average([commander.name], { Land: [['Plains', 97]] }), /98 cards/],
    ]) {
      sources(rec, deck);
      const result = await loadEdhrecResearch(commander.name);
      expect(result.reference).toBeNull();
      expect(result.referenceIssue).toMatch(message);
      expect(result.blocks[0]).toMatchObject({ label: 'Creatures', count: 1, text: '1 Witch Enchanter // Witch-Blessed Meadow' });
    }
  });

  it('keeps EDHREC candidates even if enrichment fails, and honors aborts', async () => {
    const fetch = sources(recommendations(commander, [section('newcards', [witch]), section('creatures', [witch, saga])]), null);
    const implementation = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, options) => url.startsWith('/api/scryfall') ? json({}, 503) : implementation(url, options));
    const result = await loadEdhrecResearch(commander.name);
    expect(result.warnings[0]).toMatch(/2 recommendations/);
    expect(result.cardCount).toBe(2);
    expect(result.blocks[0].label).toBe('Creatures');
    const controller = new AbortController();
    fetch.mockImplementation(async (url, options) => {
      if (url.includes('average-decks')) { controller.abort(); throw controller.signal.reason; }
      return implementation(url, options);
    });
    await expect(loadEdhrecResearch(commander.name, { signal: controller.signal })).rejects.toThrow(/abort/i);
  });
});

describe('EDHREC heatmap reference', () => {
  function printing(name, overrides = {}) {
    return {
      id: name, name, type_line: 'Creature — Angel', cmc: 4, color_identity: ['W'],
      legalities: { commander: 'legal' }, game_changer: false, ...overrides,
    };
  }
  const metrics = (name, decks = 4, eligible = 100, lift = 2) => ({
    id: name, name, num_decks: decks, potential_decks: eligible, lift,
  });

  it('uses the strongest eligible priority cards once, caps changes at three and preserves source quantities', async () => {
    const outgoing = ['Old One', 'Old Two', 'Old Three', 'Old Four'];
    const incoming = ['New Ten', 'New Thirty', 'New Twenty', 'New Forty'];
    const rec = recommendations(commander, [
      section('topcards', incoming.map((name, i) => metrics(name, [10, 30, 20, 40][i], 100, 3))),
      section('creatures', outgoing.map(name => metrics(name))),
    ]);
    const deck = average([commander.name], { Creature: outgoing.map(name => [name, 1]), Land: [['Plains', 95]] });
    const metadata = [printing(commander.name, { id: commander.id }), ...outgoing.map(name => printing(name)), ...incoming.map(name => printing(name))];
    sources(rec, deck, metadata);
    const { reference, heatmapReference } = await loadEdhrecResearch(commander.name);
    expect(heatmapReference.changes.map(c => c.in)).toEqual(['New Forty', 'New Thirty', 'New Twenty']);
    expect(new Set(heatmapReference.changes.map(c => c.out)).size).toBe(3);
    expect(heatmapReference.changes[0].after).toMatchObject({ inclusion: 0.4, lift: 3 });
    expect(heatmapReference.changes[0].before).toMatchObject({ inclusion: 0.04, lift: 2 });
    expect(heatmapReference.text).not.toBe(reference.text);
    expect(parse(heatmapReference.text).commanders).toEqual([commander.name]);
    expect(parse(heatmapReference.text).mainboard.get('plains').quantity).toBe(95);
    expect(heatmapReference.count).toBe(100);
  });

  it('retains land faces, card type, tribal role, legal colors, mana curve, Game Changers, and observed-deck support', async () => {
    const add = 'New Angel';
    const special = [
      printing('Spell // Land', { type_line: 'Creature — Angel // Land' }),
      printing('Game Changer Angel', { game_changer: true }),
      printing('Cheap Angel', { cmc: 2 }),
      printing('Nontribal', { type_line: 'Creature — Human' }),
      printing('Maker', { produced_mana: ['W'] }),
      printing('Many Copies'), printing('Cohort Staple'), printing('Equal Lift'), printing('Higher Count'),
      printing('Off Color', { color_identity: ['R'] }), printing('Illegal', { legalities: { commander: 'banned' } }),
      printing('Another Type', { type_line: 'Instant' }),
    ];
    const unusualMetrics = {
      'Equal Lift': metrics('Equal Lift', 4, 100, 3),
      'Higher Count': metrics('Higher Count', 32, 900, 2),
    };
    const rec = recommendations(commander, [
      section('topcards', [metrics(add, 20, 100, 3), metrics('Cohort Staple')]),
      section('creatures', special.map(c => unusualMetrics[c.name] || metrics(c.name))),
    ]);
    const entries = special.map(c => [c.name, c.name === 'Many Copies' ? 2 : 1]);
    const deck = average([commander.name], { Cards: entries, Land: [['Plains', 99 - special.length - 1]] });
    sources(rec, deck, [printing(commander.name, { id: commander.id }), printing(add), ...special]);
    const result = await loadEdhrecResearch(commander.name);
    expect(result.reference.count).toBe(100);
    expect(result.heatmapReference).toEqual({ ...result.reference, changes: [] });
  });
});
