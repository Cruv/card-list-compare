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
  function card(name, overrides = {}) {
    return {
      id: name, name, cmc: 3, type_line: 'Creature — Angel', oracle_text: 'Flying',
      color_identity: ['W'], legalities: { commander: 'legal' }, game_changer: false,
      ...overrides,
    };
  }

  function view({ name, id }, decks = 70, eligible = 100, lift = 2) {
    return { id, name, num_decks: decks, potential_decks: eligible, lift };
  }

  const giada = card(commander.name, {
    id: commander.id, type_line: 'Legendary Creature — Angel', cmc: 2,
    oracle_text: 'Flying, vigilance\nEach other Angel you control enters with an additional +1/+1 counter on it for each Angel you already control.',
  });
  const plains = card('Plains', {
    type_line: 'Basic Land — Plains', color_identity: ['W'], cmc: 0, oracle_text: '({T}: Add {W}.)', produced_mana: ['W'],
  });

  // Fill the rest of a complete deck with well-supported incumbents at several mana values.
  async function cohort({
    incumbents, challengers, zones = [giada], basicQuantity = 36, withoutMetadata = [], input = commander.name, options,
  }) {
    const incumbentCount = incumbents.reduce((total, row) => total + (row.qty ?? 1), 0);
    const keepers = Array.from({ length: 100 - zones.length - basicQuantity - incumbentCount }, (_, i) => {
      const printing = card('Established Angel ' + i, { cmc: 2 + i % 4 });
      return { printing, stats: view(printing, 98, 100, 5) };
    });
    const library = [...keepers, ...incumbents];
    const candidates = [...library, ...challengers].filter(row => row.inResearch !== false);
    const groups = new Map();
    for (const { printing, stats, tag = 'creatures' } of candidates) {
      if (!groups.has(tag)) groups.set(tag, []);
      groups.get(tag).push(stats ?? view(printing));
    }
    const zone = zones.length === 1 ? zones[0] : { name: zones.map(c => c.name).join(' // '), is_partner: true, cards: zones };
    const rec = recommendations({ ...zone, num_decks: 100 }, [...groups].map(([tag, rows]) => section(tag, rows)));
    const basics = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
    const colors = [...new Set(zones.flatMap(c => c.color_identity))];
    const lands = colors.map((color, i) => [basics[color], Math.floor(basicQuantity / colors.length) + Number(i < basicQuantity % colors.length)]);
    const deck = average(zones.map(c => c.name), { Land: lands, Cards: library.map(({ printing, qty = 1 }) => [printing.name, qty]) });
    const printings = [plains, ...zones, ...[...library, ...challengers].map(row => row.printing)];
    sources(rec, deck, printings.filter(c => !withoutMetadata.includes(c.name)));
    return loadEdhrecResearch(input, options);
  }

  it('selects more than three well-supported upgrades from ordinary sections and reports the exact diff', async () => {
    const oldCards = Array.from({ length: 6 }, (_, i) => card('Incumbent ' + i));
    const newCards = Array.from({ length: 6 }, (_, i) => card('Challenger ' + i));
    const { reference, heatmapReference } = await cohort({
      incumbents: oldCards.map(printing => ({ printing, stats: view(printing, 4, 100, 1) })),
      challengers: newCards.map(printing => ({ printing })),
    });
    const { text, changes } = heatmapReference;
    const baseline = parse(reference.text);
    const generated = parse(text);
    expect(new Set(changes.map(c => c.in))).toEqual(new Set(newCards.map(c => c.name)));
    expect(new Set(changes.map(c => c.out))).toEqual(new Set(oldCards.map(c => c.name)));
    for (const change of changes) {
      expect(baseline.mainboard.has(change.out.toLowerCase())).toBe(true);
      expect(generated.mainboard.has(change.out.toLowerCase())).toBe(false);
      expect(generated.mainboard.get(change.in.toLowerCase()).quantity).toBe(1);
      expect(change.after).toMatchObject({ inclusion: 0.7, lift: 2 });
      expect(change.reason).toEqual(expect.any(String));
      expect(change.reason.trim()).not.toBe('');
    }
    expect(generated.commanders).toEqual([commander.name]);
    expect(generated.mainboard.get('plains').quantity).toBe(36);
    expect([...generated.mainboard.values()].reduce((total, c) => total + c.quantity, 0)).toBe(100);
    expect(generated.problems).toEqual([]);
    expect(generated.sideboard.size).toBe(0);
  });

  it('prefers broadly supported candidates to a tiny sample, and excludes illegal or unverified additions', async () => {
    const incumbent = card('Old Angel');
    const good = card('Proven Angel');
    const outliers = [
      card('One Report'), card('Banned Angel', { legalities: { commander: 'banned' } }),
      card('Off-Color Angel', { color_identity: ['W', 'B'] }), card('Unknown Printing'),
    ];
    const { heatmapReference, blocks } = await cohort({
      incumbents: [{ printing: incumbent, stats: view(incumbent, 4, 100, 1) }],
      challengers: [
        { printing: good },
        ...outliers.map((printing, i) => ({ printing, stats: i === 0 ? view(printing, 1, 1, 40) : view(printing, 100, 100, 40), tag: 'highliftcards' })),
      ],
      withoutMetadata: ['Unknown Printing'],
    });
    const generated = parse(heatmapReference.text);
    expect(generated.mainboard.has('proven angel')).toBe(true);
    for (const { name } of outliers) expect(generated.mainboard.has(name.toLowerCase())).toBe(false);
    expect(blocks.flatMap(b => b.cards).some(c => c.name === 'Unknown Printing')).toBe(true);
  });

  it('counts Game Changers in the command zone and uses both partners’ colors for the remaining 98', async () => {
    const partners = [
      card('White Partner', { type_line: 'Legendary Creature — Angel', oracle_text: 'Partner', game_changer: true }),
      card('Green Partner', { type_line: 'Legendary Creature — Druid', oracle_text: 'Partner', color_identity: ['G'] }),
    ];
    const old = Array.from({ length: 5 }, (_, i) => card('Weak Angel ' + i));
    const candidates = Array.from({ length: 4 }, (_, i) => card('Green Game Changer ' + i, {
      game_changer: true, color_identity: ['G'],
    }));
    const { heatmapReference } = await cohort({
      zones: partners, incumbents: old.map(printing => ({ printing, stats: view(printing, 2, 100, 1) })),
      challengers: candidates.map(printing => ({ printing })),
    });
    const generated = parse(heatmapReference.text);
    expect(generated.commanders).toEqual(partners.map(c => c.name));
    expect(candidates.filter(c => generated.mainboard.has(c.name.toLowerCase()))).toHaveLength(2);
    expect(heatmapReference.stats.gameChangers).toBe(3);
    expect(heatmapReference.count).toBe(100);
    expect(generated.problems).toEqual([]);
  });

  it('repairs an over-limit cohort average even when the replacement has lower inclusion', async () => {
    const overLimit = Array.from({ length: 4 }, (_, i) => card('Incumbent Game Changer ' + i, { game_changer: true }));
    const replacement = card('Regular Angel');
    const { reference, heatmapReference } = await cohort({
      incumbents: overLimit.map(printing => ({ printing, stats: view(printing, 99, 100, 4) })),
      challengers: [{ printing: replacement, stats: view(replacement, 40, 100, 1) }],
    });
    const baseline = parse(reference.text);
    const generated = parse(heatmapReference.text);
    expect(overLimit.filter(c => baseline.mainboard.has(c.name.toLowerCase()))).toHaveLength(4);
    expect(overLimit.filter(c => generated.mainboard.has(c.name.toLowerCase()))).toHaveLength(3);
    expect(generated.mainboard.has('regular angel')).toBe(true);
    expect(heatmapReference.count).toBe(100);
  });

  it.each([
    ['core', 0], ['optimized', 4], ['', 3],
  ])('uses the pasted cohort bracket (%s) for the full-library Game Changer budget', async (bracket, expected) => {
    const overLimit = Array.from({ length: 4 }, (_, i) => card('Game Changer ' + i, { game_changer: true }));
    const regular = Array.from({ length: 4 }, (_, i) => card('Regular Angel ' + i));
    const path = 'https://edhrec.com/commanders/giada-font-of-hope' + (bracket ? '/' + bracket : '');
    const { heatmapReference, sourceUrl } = await cohort({
      input: path, options: { bracket: 'upgraded' },
      incumbents: overLimit.map(printing => ({ printing, stats: view(printing, 99, 100, 4) })),
      challengers: regular.map(printing => ({ printing, stats: view(printing, 40, 100, 1) })),
    });
    expect(sourceUrl).toBe(path);
    expect(heatmapReference.stats.gameChangers).toBe(expected);
    expect(heatmapReference.count).toBe(100);
  });

  it('screens mass land destruction in Bracket 3 while allowing wipes that only hit nonland permanents', async () => {
    const slot = card('Old Sweeper', { cmc: 6, type_line: 'Sorcery', oracle_text: 'Destroy all creatures.' });
    const wipe = card('Nonland Sweeper', { cmc: 6, type_line: 'Sorcery', oracle_text: 'Destroy all nonland permanents.' });
    const landDenial = ['Destroy all lands.', 'Destroy all artifacts, creatures, and lands.', 'Destroy all lands or all creatures.']
      .map((oracle_text, i) => card('Land Sweeper ' + i, { cmc: 6, type_line: 'Sorcery', oracle_text }));
    const { heatmapReference } = await cohort({
      incumbents: [{ printing: slot, stats: view(slot, 5, 100, 1) }],
      challengers: [{ printing: wipe }, ...landDenial.map(printing => ({ printing, stats: view(printing, 99, 100, 5) }))],
    });
    const generated = parse(heatmapReference.text);
    expect(generated.mainboard.has('nonland sweeper')).toBe(true);
    for (const c of landDenial) expect(generated.mainboard.has(c.name.toLowerCase())).toBe(false);
  });

  it('covers draw and interaction while choosing between otherwise similar bodies', async () => {
    const reader = card('Angel Scholar', { oracle_text: 'Flying\nWhen this creature enters, draw a card.' });
    const removal = card('Angel of Justice', { oracle_text: 'Flying\nWhen this creature enters, exile target creature an opponent controls.' });
    const vanilla = card('Weak Attacker');
    const utility = card('Angelic Arbiter', {
      oracle_text: 'Flying\nWhen this creature enters, exile target creature an opponent controls. Draw a card.',
    });
    const attackers = ['One', 'Two', 'Three'].map(label => card('Efficient Attacker ' + label));
    const { heatmapReference } = await cohort({
      incumbents: [reader, removal, vanilla].map(printing => ({ printing, stats: view(printing, 5, 100, 1) })),
      challengers: [{ printing: utility }, ...attackers.map(printing => ({ printing, stats: view(printing, 85) }))],
    });
    const generated = parse(heatmapReference.text);
    expect(generated.mainboard.has('angelic arbiter')).toBe(true);
    expect(generated.mainboard.has('weak attacker')).toBe(false);
    expect(attackers.some(c => generated.mainboard.has(c.name.toLowerCase()))).toBe(true);
  });

  it('keeps an actionable mana curve when highly ranked expensive Angels compete for cheap slots', async () => {
    const old = Array.from({ length: 12 }, (_, i) => card('Cheap Angel ' + i, { cmc: 2 }));
    const expensive = Array.from({ length: 12 }, (_, i) => card('Expensive Angel ' + i, { cmc: 8 }));
    const { reference, heatmapReference } = await cohort({
      incumbents: old.map(printing => ({ printing, stats: view(printing, 5, 100, 1) })),
      challengers: expensive.map(printing => ({ printing })),
    });
    const generated = parse(heatmapReference.text);
    expect(parse(reference.text).mainboard.size).toBe(generated.mainboard.size);
    expect(expensive.filter(c => generated.mainboard.has(c.name.toLowerCase())).length).toBeLessThan(expensive.length);
    expect(old.some(c => generated.mainboard.has(c.name.toLowerCase()))).toBe(true);
  });

  // Supply cheap vanilla creatures as well as popular expensive cards that do the
  // same job. Meeting the mana-curve and individual role totals separately loses
  // the early plays the commander can actually use.
  async function earlyRoleExperiment(early, late, zones) {
    const filler = early.map((_, i) => card('Replaceable Attacker ' + i));
    const cheap = early.map((_, i) => card('Popular One Drop ' + i, { cmc: 1 }));
    const { heatmapReference } = await cohort({
      zones,
      incumbents: [...early, ...filler].map(printing => ({ printing, stats: view(printing, 5, 100, 1) })),
      challengers: [...late, ...cheap].map(printing => ({ printing, stats: view(printing, 85, 100, 3) })),
    });
    const deck = parse(heatmapReference.text).mainboard;
    return early.filter(c => deck.has(c.name.toLowerCase()));
  }

  it('retains cheap acceleration when slow mana producers and unrelated one-drops are better supported', async () => {
    const naya = card('Desert Commander', { type_line: 'Legendary Creature — Human Warrior', color_identity: ['R', 'G', 'W'] });
    const rocks = [
      card('Mana Ring', { type_line: 'Artifact', cmc: 1, oracle_text: '{T}: Add {C}{C}.', produced_mana: ['C'], color_identity: [] }),
      card('Mana Signet', { type_line: 'Artifact', cmc: 2, oracle_text: '{T}: Add one mana of any color.', produced_mana: ['W', 'U', 'B', 'R', 'G'], color_identity: [] }),
    ];
    const searches = ['Forest', 'Plains, Island, Swamp, or Mountain', 'basic land'].map((type, i) => card('Ramp Spell ' + i, {
      type_line: 'Sorcery', cmc: 2, color_identity: ['G'],
      oracle_text: 'Search your library for a ' + type + ' card, put that card onto the battlefield, then shuffle.',
    }));
    const early = [...rocks, ...searches];
    const late = early.map((c, i) => ({ ...c, id: 'slow-' + i, name: 'Slow Mana ' + i, cmc: 6 }));
    const retained = await earlyRoleExperiment(early, late, [naya]);
    expect(retained.length).toBeGreaterThanOrEqual(4);
    expect(retained.some(c => c.type_line === 'Sorcery')).toBe(true);
  });

  it('retains cheap removal that can answer threats during an opponent’s turn', async () => {
    const early = ['Exile target creature.', 'Destroy target artifact or enchantment.', 'Destroy target nonland permanent.']
      .map((oracle_text, i) => card('Cheap Answer ' + i, { cmc: 2, type_line: 'Instant', oracle_text }));
    const late = early.map((c, i) => card('Slow Answer ' + i, {
      cmc: 6, oracle_text: 'When this creature enters, ' + c.oracle_text.toLowerCase(),
    }));
    const sorcery = early.map((c, i) => ({ ...c, id: 'sorcery-' + i, name: 'Main Phase Answer ' + i, type_line: 'Sorcery' }));
    expect((await earlyRoleExperiment(early, [...late, ...sorcery], [giada])).length).toBeGreaterThanOrEqual(2);
  });

  it('retains protection that can save other permanents when popular attackers protect only themselves', async () => {
    const early = [
      'Permanents you control gain hexproof and indestructible until end of turn.',
      'Target creature you control gains protection from the color of your choice until end of turn.',
      'Target creature you control phases out.',
    ].map((oracle_text, i) => card('Defensive Trick ' + i, { cmc: 2, type_line: 'Instant', oracle_text }));
    const self = ['Flying, indestructible', 'Hexproof', 'Protection from black'].map((oracle_text, i) =>
      card('Resilient Attacker ' + i, { cmc: 2, oracle_text }));
    expect((await earlyRoleExperiment(early, self, [giada])).length).toBeGreaterThanOrEqual(2);
  });

  it('can improve a land from a type section while retaining its mana sources and land slots', async () => {
    const land = name => card(name, {
      cmc: 0, type_line: 'Land — Desert', color_identity: ['W'], produced_mana: ['W'], oracle_text: '{T}: Add {W}.',
    });
    const incumbent = land('Less Played Desert');
    const incoming = land('Well Supported Desert');
    const { heatmapReference } = await cohort({
      basicQuantity: 35, incumbents: [{ printing: incumbent, stats: view(incumbent, 3, 100, 1), tag: 'lands' }],
      challengers: [{ printing: incoming, tag: 'lands' }],
    });
    const generated = parse(heatmapReference.text);
    expect(generated.mainboard.has('well supported desert')).toBe(true);
    expect(generated.mainboard.get('plains').quantity).toBe(35);
    expect(heatmapReference.stats.landCount).toBe(36);
  });

  it('enriches average-only cards and preserves legal multiple copies and the command zone', async () => {
    const petitioner = card('Persistent Petitioners', {
      type_line: 'Creature — Human Advisor', color_identity: ['U'], cmc: 2,
      oracle_text: 'A deck can have any number of cards named Persistent Petitioners.',
    });
    const white = card('White Partner', { type_line: 'Legendary Creature — Angel', oracle_text: 'Partner' });
    const blue = card('Blue Partner', { type_line: 'Legendary Creature — Advisor', color_identity: ['U'], oracle_text: 'Partner' });
    const { heatmapReference } = await cohort({
      zones: [white, blue],
      incumbents: [{ printing: petitioner, qty: 4, inResearch: false }],
      challengers: [{ printing: blue, stats: view(blue, 100, 100, 4) }],
    });
    const generated = parse(heatmapReference.text);
    expect(generated.mainboard.get('persistent petitioners').quantity).toBe(4);
    expect(generated.mainboard.get('blue partner').quantity).toBe(1);
    expect(generated.commanders).toEqual([white.name, blue.name]);
    expect(heatmapReference.count).toBe(100);
  });

  it('exposes an unscored cohort as an average without labeling it as a generated heatmap list', async () => {
    const incumbent = card('Unscored Angel');
    const deck = average([giada.name], { Land: [['Plains', 98]], Creature: [[incumbent.name, 1]] });
    sources(recommendations(commander, [section('creatures', [incumbent])]), deck, [giada, incumbent, plains]);
    const result = await loadEdhrecResearch(giada.name);
    expect(result.reference.count).toBe(100);
    expect(result.heatmapReference).toBeNull();
    expect(result.heatmapIssue).toMatch(/inclusion|evidence|sample/i);
    expect(result.blocks[0].count).toBe(1);
  });

  it('keeps the average and research usable when the commander or an incumbent cannot be verified', async () => {
    const incumbent = card('Unverified Incumbent');
    const challenger = card('Known Candidate');
    for (const missing of [giada.name, incumbent.name]) {
      const result = await cohort({
        incumbents: [{ printing: incumbent, stats: view(incumbent, 4, 100, 1) }],
        challengers: [{ printing: challenger }], withoutMetadata: [missing],
      });
      expect(result.reference.count).toBe(100);
      expect(result.heatmapReference).toBeNull();
      expect(result.heatmapIssue).toMatch(/metadata|verify|verified/i);
      expect(result.blocks.flatMap(b => b.cards).some(c => c.name === challenger.name)).toBe(true);
    }
  });
});
