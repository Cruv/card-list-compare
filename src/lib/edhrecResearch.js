import { normalizedName } from './cardIdentity.js';
import { parse } from './parser.js';
import { primaryType } from './scryfall.js';

const EDHREC = 'https://edhrec.com';
const PAGES = 'https://json.edhrec.com/pages';
const PRIORITY = 'Top Cards + High Lift';
const PRIORITY_TAGS = ['topcards', 'highliftcards'];
const TYPES = {
  Creature: 'Creatures', Instant: 'Instants', Sorcery: 'Sorceries', Artifact: 'Artifacts',
  Enchantment: 'Enchantments', Planeswalker: 'Planeswalkers', Battle: 'Battles', Land: 'Lands',
  Other: 'Other cards',
};
const SECTION_TYPES = {
  creatures: 'Creature', instants: 'Instant', sorceries: 'Sorcery', artifacts: 'Artifact',
  utilityartifacts: 'Artifact', manaartifacts: 'Artifact', enchantments: 'Enchantment',
  planeswalkers: 'Planeswalker', battles: 'Battle', lands: 'Land', utilitylands: 'Land', basics: 'Land',
};
const PAGE_PATH = /^\/(commanders|average-decks)\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)\/?$/;

function slug(name) {
  return name.normalize('NFKD').toLowerCase().replace(/\p{M}+/gu, '')
    .replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/['’.,"]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function researchPath(input, { bracket = 'upgraded', budget = 'expensive', theme = '' } = {}) {
  const raw = input.trim();
  if (!raw) throw new Error('Enter a commander name or EDHREC commander URL.');
  if (/^(?:[a-z]+:\/\/|(?:www\.)?edhrec\.com[/#?]|\/)/i.test(raw)) {
    const url = new URL(raw.startsWith('/') ? raw : raw.replace(/^(?:www\.)?edhrec\.com/i, EDHREC), EDHREC);
    const match = PAGE_PATH.exec(url.pathname);
    if (!['https:', 'http:'].includes(url.protocol) || !['edhrec.com', 'www.edhrec.com'].includes(url.hostname) || !match) {
      throw new Error('Paste an EDHREC commander or average-deck URL.');
    }
    for (const key of url.searchParams.keys()) {
      if (!key.startsWith('utm_') && !['fbclid', 'gclid'].includes(key)) {
        throw new Error('This URL has an unsupported query filter. Use bracket, budget or theme filters in the EDHREC page path.');
      }
    }
    return match[2];
  }
  if (!['', 'core', 'upgraded', 'optimized'].includes(bracket) || !['', 'budget', 'expensive'].includes(budget)) {
    throw new Error('Choose a supported bracket and budget.');
  }
  const commander = raw.split(/\s+\+\s+/).map(name => slug(name.split(/\s*\/\/\s*/)[0])).join('-');
  if (!commander) throw new Error('Enter the commander’s name as it appears on EDHREC.');
  const themeSlug = slug(theme.trim().replace(/\+1\s*\/\s*\+1/g, 'plus-1-plus-1').replace(/-1\s*\/\s*-1/g, 'minus-1-minus-1'));
  if (theme.trim() && !themeSlug) throw new Error('Enter a theme name or paste its EDHREC page URL.');
  return [commander, bracket, themeSlug, budget].filter(Boolean).join('/');
}

async function readPage(kind, path, signal) {
  const response = await fetch(`${PAGES}/${kind}/${path}.json`, { signal });
  if (!response.ok) {
    throw new Error([403, 404].includes(response.status)
      ? 'EDHREC has no page for that commander and those filters.'
      : `EDHREC could not load this cohort (HTTP ${response.status}).`);
  }
  return response.json();
}

// EDHREC uses a JSON redirect for aliases and reversed partner order.
// Only the commander slug may change. Keeping every filter prevents cohort drift.
async function loadRecommendations(path, signal) {
  let page = await readPage('commanders', path, signal);
  if (page.redirect) {
    const match = PAGE_PATH.exec(page.redirect);
    if (match?.[1] !== 'commanders' || path.split('/').slice(1).join('/') !== match[2].split('/').slice(1).join('/')) {
      throw new Error('EDHREC redirected to a different cohort. Open the intended commander page and paste its URL.');
    }
    path = match[2];
    page = await readPage('commanders', path, signal);
  }
  if (!Array.isArray(page.container?.json_dict?.cardlists) || !page.container.json_dict.card?.name) {
    throw new Error('EDHREC returned no commander recommendations for these filters.');
  }
  return { path, page };
}

function collectCandidates(sections) {
  const cards = new Map();
  const ordered = [
    ...PRIORITY_TAGS.flatMap(tag => sections.filter(section => section.tag === tag)),
    ...sections.filter(section => !PRIORITY_TAGS.includes(section.tag)),
  ];
  for (const { tag, cardviews } of ordered) {
    if (!Array.isArray(cardviews)) throw new Error('EDHREC returned an unreadable recommendation section.');
    for (const view of cardviews) {
      if (!validName(view.name)) throw new Error('EDHREC returned an unreadable card name.');
      const key = normalizedName(view.name);
      if (!cards.has(key)) {
        cards.set(key, {
          ...view,
          priority: PRIORITY_TAGS.includes(tag),
          fallbackType: SECTION_TYPES[tag],
        });
      } else if (!cards.get(key).fallbackType) {
        cards.get(key).fallbackType = SECTION_TYPES[tag];
      }
    }
  }
  return [...cards.values()];
}

function validName(name) {
  return typeof name === 'string' && !!name.trim() && !/[\r\n]/.test(name);
}

async function loadPrintings(views, signal) {
  const cards = new Map();
  for (const view of views) {
    if (validName(view.name)) cards.set(view.id || view.name, view.id ? { id: view.id } : { name: view.name });
  }
  const identifiers = [...cards.values()];
  const found = new Map();
  for (let i = 0; i < identifiers.length; i += 75) {
    if (i) await new Promise(resolve => setTimeout(resolve, 120));
    const response = await fetch('/api/scryfall/cards/collection', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, signal,
      body: JSON.stringify({ identifiers: identifiers.slice(i, i + 75) }),
    });
    if (!response.ok) throw new Error('Scryfall card lookup is unavailable.');
    const { data } = await response.json();
    if (!Array.isArray(data)) throw new Error('Scryfall returned an unreadable card collection.');
    for (const card of data) {
      found.set(card.id, card);
      found.set(normalizedName(card.name), card);
      if (card.card_faces?.[0]?.name) found.set(normalizedName(card.card_faces[0].name), card);
    }
  }
  return found;
}

function makeBlocks(candidates, printings) {
  const groups = new Map();
  const seen = new Set();
  let missing = 0;
  for (const view of candidates) {
    const card = printings.get(view.id) || printings.get(normalizedName(view.name));
    const name = card?.name || view.name;
    const key = normalizedName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!card) missing++;
    const frontType = (card?.card_faces?.[0]?.type_line || card?.type_line || '').split(' // ')[0];
    // The export groups artifact/enchantment lands with other lands. A spell with a land back stays a spell.
    const type = /\bLand\b/.test(frontType) ? 'Land' : frontType ? primaryType(frontType) : view.fallbackType;
    const label = view.priority ? PRIORITY : TYPES[type] || TYPES.Other;
    if (!groups.has(label)) groups.set(label, []);
    const decks = Number.isFinite(view.num_decks) ? view.num_decks : null;
    const eligibleDecks = Number.isFinite(view.potential_decks) ? view.potential_decks : null;
    groups.get(label).push({
      name, decks, eligibleDecks, priority: view.priority,
      inclusion: decks !== null && eligibleDecks > 0 ? decks / eligibleDecks : null,
      lift: Number.isFinite(view.lift) ? view.lift : null,
    });
  }
  const blocks = [];
  for (const group of [PRIORITY, ...Object.values(TYPES)]) {
    const rows = groups.get(group) || [];
    for (let i = 0; i < rows.length; i += 50) {
      const cards = rows.slice(i, i + 50);
      const label = rows.length > 50 ? `${group} (${1 + i / 50}/${Math.ceil(rows.length / 50)})` : group;
      blocks.push({ label, cards, count: cards.length, text: cards.map(card => `1 ${card.name}`).join('\n') });
    }
  }
  return { blocks, cardCount: seen.size, missing };
}

function readReference(deck, commanders, printings) {
  const rowsByType = Object.values(deck?.cards || {});
  if (!Array.isArray(deck?.commander) || !rowsByType.length || !rowsByType.every(Array.isArray)) {
    throw new Error('EDHREC has no average deck for this cohort.');
  }
  const expected = new Set(commanders.map(normalizedName));
  if (deck.commander.length !== expected.size || !deck.commander.every(name => expected.delete(normalizedName(name)))) {
    throw new Error('The average deck and recommendations identify different commanders.');
  }
  const nameFor = name => printings.get(normalizedName(name))?.name || name;
  const lines = commanders.map(name => `1 ${nameFor(name)} (Commander)`);
  const library = new Set();
  const commandZone = new Set(commanders.map(name => normalizedName(nameFor(name))));
  let count = commanders.length;
  for (const row of rowsByType.flat()) {
    if (!Array.isArray(row) || !validName(row[0]) || !Number.isSafeInteger(row[1]) || row[1] < 1) {
      throw new Error('EDHREC returned an unreadable average-deck quantity or card name.');
    }
    const [name, quantity] = row;
    const card = nameFor(name);
    const key = normalizedName(card);
    if (library.has(key) || commandZone.has(key)) throw new Error('EDHREC repeated an average-deck entry.');
    library.add(key);
    count += quantity;
    lines.push(`${quantity} ${card}`);
  }
  if (count !== 100) throw new Error(`EDHREC’s average deck contains ${count} cards including the command zone. A complete reference needs 100.`);
  const text = lines.join('\n');
  const parsed = parse(text);
  const parsedCount = [...parsed.mainboard.values()].reduce((sum, entry) => sum + entry.quantity, 0);
  if (parsedCount !== 100 || parsed.commanders.length !== commanders.length || parsed.sideboard.size || parsed.problems.length) {
    throw new Error('The average deck could not be reproduced in CLC’s deck format.');
  }
  return { text, count };
}

const bySupport = (a, b) => b.inclusion - a.inclusion || b.lift - a.lift || a.name.localeCompare(b.name);

function creatureTypes(card) {
  const face = (card.card_faces?.[0]?.type_line || card.type_line || '').split(' // ')[0];
  const [types, subtypes = ''] = face.split(' — ');
  return types.includes('Creature') ? subtypes.replace(/Time Lord/g, 'Time-Lord').split(' ').filter(Boolean) : [];
}

function heatmapProfile(row, card, commanderTypes, colors) {
  if (!card || card.legalities?.commander !== 'legal' || typeof card.game_changer !== 'boolean' ||
      !Number.isFinite(card.cmc) || !card.type_line || !Array.isArray(card.color_identity) ||
      !card.color_identity.every(color => colors.has(color))) return null;
  // Preserve land drops (including spell/land cards) and mana production.
  if (/\bLand\b/.test(card.type_line) || card.produced_mana?.length) return null;
  if (!(row.eligibleDecks > 0 && row.decks > 0 && row.decks <= row.eligibleDecks && row.lift > 0)) return null;
  const types = creatureTypes(card);
  const shared = commanderTypes.filter(type => types.includes(type) || card.keywords?.includes('Changeling'));
  return { ...row, type: primaryType(card.type_line), shared: shared.join(' '), cmc: card.cmc, gameChanger: card.game_changer };
}

function refineReference(reference, zoneNames, blocks, printings) {
  const changes = [];
  const baseline = { ...reference, changes };
  const zone = zoneNames.map(name => printings.get(normalizedName(name)));
  if (!zone.every(card => card?.type_line && Array.isArray(card.color_identity))) return baseline;
  const commanderTypes = [...new Set(zone.flatMap(creatureTypes))].sort();
  const colors = new Set(zone.flatMap(card => card.color_identity));
  const deck = parse(reference.text);
  const commanderKeys = new Set(deck.commanders.map(normalizedName));
  const profiles = blocks.flatMap(block => block.cards)
    .map(row => heatmapProfile(row, printings.get(normalizedName(row.name)), commanderTypes, colors))
    .filter(Boolean).sort(bySupport);
  const additions = profiles.filter(row => row.priority && !deck.mainboard.has(normalizedName(row.name)));
  const available = profiles.filter(row => {
    const key = normalizedName(row.name);
    return !row.priority && !commanderKeys.has(key) && deck.mainboard.get(key)?.quantity === 1;
  }).reverse();
  for (const add of additions) {
    const index = available.findIndex(cut => cut.type === add.type && cut.shared === add.shared &&
      cut.gameChanger === add.gameChanger && cut.cmc >= add.cmc && cut.inclusion < add.inclusion &&
      cut.lift < add.lift && cut.decks <= add.decks);
    if (index < 0) continue;
    const [cut] = available.splice(index, 1);
    changes.push({ out: cut.name, in: add.name, before: cut, after: add });
    if (changes.length === 3) break;
  }
  if (!changes.length) return baseline;
  const swaps = new Map(changes.map(change => [normalizedName(change.out), change.in]));
  const library = [...deck.mainboard.entries()].filter(([key]) => !commanderKeys.has(key))
    .map(([key, card]) => [swaps.get(key) || card.displayName, card.quantity]);
  return { ...readReference({ commander: deck.commanders, cards: { library } }, deck.commanders, printings), changes };
}

/** Both resources are requested from the same public cohort; a missing average leaves the research blocks available. */
export async function loadEdhrecResearch(input, { bracket, budget, theme, signal } = {}) {
  const result = await loadRecommendations(researchPath(input, { bracket, budget, theme }), signal);
  const { path, page } = result;
  const { card, cardlists } = page.container.json_dict;
  const zone = card.is_partner ? card.cards : [card];
  if (!zone?.length || !zone.every(c => validName(c.name))) throw new Error('EDHREC returned an unreadable command zone.');
  const candidates = collectCandidates(cardlists);
  if (!candidates.length) throw new Error('This EDHREC cohort has no recommended cards.');
  let average, reference = null, heatmapReference = null, referenceIssue = '';
  try {
    average = await readPage('average-decks', path, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    referenceIssue = error.message;
  }
  const averageViews = average?.container?.json_dict?.cardlists?.flatMap(section => section.cardviews || []) || [];
  const warnings = [];
  let printings = new Map();
  try {
    printings = await loadPrintings([...candidates, ...averageViews, ...zone], signal);
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  const { blocks, cardCount, missing } = makeBlocks(candidates, printings);
  if (missing) warnings.push(`Using EDHREC names and available section types for ${missing} recommendation${missing === 1 ? '' : 's'} without Scryfall metadata.`);
  const names = zone.map(c => c.name);
  if (!referenceIssue) {
    try {
      reference = readReference(average?.deck, names, printings);
      heatmapReference = refineReference(reference, names, blocks, printings);
    }
    catch (error) { referenceIssue = error.message; }
  }
  return {
    title: page.header || card.name, commanders: names.map(name => printings.get(normalizedName(name))?.name || name),
    sourceUrl: `${EDHREC}/commanders/${path}`, averageUrl: `${EDHREC}/average-decks/${path}`,
    deckCount: Number.isSafeInteger(card.num_decks) ? card.num_decks : null,
    reference, heatmapReference, referenceIssue, blocks, cardCount, warnings,
  };
}
