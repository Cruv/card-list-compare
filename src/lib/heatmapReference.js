import { normalizedName } from './cardIdentity.js';
import { parse } from './parser.js';

// Floors use the selected cohort's actual curve and functions. They do not prescribe
// a universal land count or force the mix of instants, creatures and other spell types.
const roleTests = {
  draw: /\bdraw (?:a|an additional|two|three|four|five|x|that many|cards equal to)[\s\S]{0,24}?cards?\b|\bdraw cards?\b|\bexile the top [^.]{0,110}\b(?:play|cast)\b/i,
  ramp: /\bsearch your library for [^.]{0,115}\b(?:lands?|Plains|Islands?|Swamps?|Mountains?|Forests?|Deserts?|Gates?)\b[^.]{0,100}\bbattlefield|\bput (?:a|an?|up to two|any number of) (?:basic )?land cards? from your [^.]{0,40}onto the battlefield|\b(?:play|put) (?:an|one|two) additional lands?\b|\bcreate [^.]{0,60}\bTreasure tokens?|\bspells? you cast cost[^.]{0,50}less to cast/i,
  interaction: /\b(?:destroy|exile|counter|return) (?:up to (?:one|two|three) )?target (?![^.\n]{0,60}(?:you (?:own|control)|from (?:your|a) graveyard))(?:non\w+ |tapped |attacking |blocking |artifact |creature |enchantment )*(?:spell|ability|permanent|creature|artifact|enchantment|planeswalker)\b|\bdeals? [^.]{0,45}damage to (?:any target|target creature)/i,
  wipe: /\b(?:destroy|exile|return) (?:all|each) [^.]{0,45}(?:creatures|permanents|artifacts|enchantments)|\bdamage to each creature|\ball creatures get -/i,
  protection: /\b(?:indestructible|hexproof|protection from|phases? out)\b/i,
  shieldsOthers: /\b(?:target|other|all|each|permanents? you control|creatures? you control)[^.\n]{0,100}(?:indestructible|hexproof|gains? protection|phase[sd]? out)|\byou gain protection|\b(?:permanents|creatures) you control phase out/i,
  recursion: /\b(?:return|cast|play) [^.]{0,130}\b(?:your|a) graveyard\b/i,
};
const basicColors = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G', Wastes: 'C' };

function basicMetadata(name) {
  const base = name.replace(/^Snow-Covered /, '');
  if (!Object.hasOwn(basicColors, base)) return null;
  const color = basicColors[base];
  return { name, type_line: 'Basic Land', cmc: 0, game_changer: false, produced_mana: [color],
    color_identity: color === 'C' ? [] : [color], legalities: { commander: 'legal' } };
}

function verified(card) {
  return card?.type_line && Number.isFinite(card.cmc) && Array.isArray(card.color_identity) &&
    typeof card.game_changer === 'boolean' && typeof card.legalities?.commander === 'string';
}

function oracle(card) {
  return card.oracle_text || (card.card_faces || []).map(face => face.oracle_text || '').join('\n');
}

// Screen direct mass land denial. Intentional interactions between multiple cards
// (including an early infinite or recurring extra turns) still require review.
function massLandDenial(text) {
  const landSweep = /\b(?:destroy|exile|return) (?:all|each) (?:(?:artifacts?|creatures?|enchantments?|planeswalkers?|battles?|and|or)[, ]+)*(?:(?:(?:basic|nonbasic|other|tapped|untapped) )?lands|(?:other )?permanents)\b(?![^.\n]*(?:you own|you control|onto the battlefield))/i;
  const lock = /\b(?:nonbasic lands are mountains|(?:players|opponents) can.t untap more than one (?:land|permanent)|lands don.t untap during|players skip their untap steps)/i;
  return landSweep.test(text) || lock.test(text);
}

function bracketAllows(text, bracket) {
  return (bracket > 3 || !massLandDenial(text)) && (bracket !== 1 || !/\bextra turn\b/i.test(text));
}

// Inclusion and lift have different meanings. The small-sample discount applies
// to each, and bounded log lift keeps an uncommon 100× card from winning on lift alone.
function support(row) {
  if (!(row?.eligibleDecks > 0 && row.decks > 0 && row.decks <= row.eligibleDecks)) return null;
  const inclusion = row.decks / (row.eligibleDecks + 12);
  const lift = Math.min(4, Math.max(-2, Math.log2(row.lift > 0 ? row.lift : 1)));
  return inclusion + 0.095 * lift * row.decks / (row.decks + 12);
}

function landGroup(card, landType, text) {
  // Keep named land families (Deserts, Gates, fetchable basics etc.), fetch
  // targets and available mana colors when selecting alternative utility lands.
  const subtypes = (landType.split(' — ')[1] || '').split(' ').sort().join(' ');
  const colors = [...(card.produced_mana || [])].sort().join('');
  const fetch = (text.match(/search your library for [^.\n,]+/i) || [''])[0].toLowerCase();
  const faces = (card.card_faces || [card]).filter(face => /\bLand\b/.test(face.type_line));
  const alwaysTapped = faces.length && faces.every(face =>
    /(?:this (?:land|artifact)|it) enters (?:the battlefield )?tapped[.\n]|this land enters tapped with/i.test(face.oracle_text || '') &&
    !/as [^.]* enters|unless|if you don.t/i.test(face.oracle_text || ''));
  const slowFetch = fetch && !colors && /onto the battlefield tapped/i.test(text);
  return [subtypes, colors, fetch, alwaysTapped || slowFetch ? 'tapped' : 'available'].join('|');
}

function profile(name, card, row, commanderText, colors) {
  const text = oracle(card);
  const [front, back] = card.type_line.split(' // ');
  const land = /\bLand\b/.test(front);
  // Transforming into a land requires playing the spell first. Only a modal DFC
  // can occupy a land-drop slot in the opening hand.
  const landBack = card.layout === 'modal_dfc' && /\bLand\b/.test(back || '');
  const group = land || landBack ? (land ? 'land:' : 'land back:') + landGroup(card, land ? front : back, text) : 'spell';
  const roles = Object.entries(roleTests).filter(([, pattern]) => pattern.test(text)).map(([role]) => role);
  if (!land && card.produced_mana?.length && !roles.includes('ramp') && !landBack) roles.push('ramp');
  if (!land) {
    if (card.cmc <= 2 && roles.includes('ramp')) {
      roles.push('earlyRamp');
      // Immediate repeatable multi-mana acceleration supports hands that a
      // conditional land drop, Treasure trigger or one-shot search cannot.
      if (/\{T\}: Add (?:\{[WUBRGC]\}){2,}/.test(text)) roles.push('fastMana');
      if (colors.size > 1 && (card.produced_mana?.filter(color => colors.has(color)).length > 1 || /search [^.]{0,120}(?:land|Forest|Plains|Island|Swamp|Mountain)/i.test(text))) roles.push('earlyFixing');
    }
    if (card.cmc <= 2 && roles.includes('interaction')) {
      roles.push('earlyInteraction');
      if (/\bInstant\b/.test(front) || card.keywords?.includes('Flash')) roles.push('earlyInstantInteraction');
    }
    if (card.cmc <= 2 && roles.includes('shieldsOthers')) {
      roles.push('earlyProtection');
      if (/\bInstant\b/.test(front) || card.keywords?.includes('Flash') || text.includes(':')) roles.push('earlyResponsiveProtection');
    }
    if (card.cmc <= 2) roles.push('early');
    if (card.cmc <= 4) roles.push('byFour');
    if (/\bCreature\b/.test(front)) roles.push('creature');
    const types = (front.split(' — ')[1] || '').split(' ').filter(Boolean);
    if (/\bCreature\b/.test(front) && types.some(type => commanderText.includes(' ' + type.toLowerCase() + ' '))) roles.push('kindred');
  }
  if (/\btoken/.test(commanderText) && /\bcreat(?:e|es) [^.]{0,140}\btokens?\b/i.test(text)) roles.push('tokens');
  if (/\btokens?\b/.test(commanderText) && /twice that many [^.]*tokens?|that many plus one [^.]*tokens?/i.test(text)) roles.push('tokenMultiplier');
  if (/creatures you control [^.\n]{0,120}(?:get \+[x2-9]|double strike|gain trample)/i.test(text)) roles.push('teamCombat');
  if (commanderText.includes('+1/+1 counter') && /\+1\/\+1 counters?/i.test(text)) roles.push('counters');
  if (/\blands?\b/.test(commanderText) && /lands you control enter untapped|(?:land|permanent) you control enters tapped, (?:choose one [\s\S]{0,50})?untap (?:it|that permanent)/i.test(text)) roles.push('landUntap');
  if (/\blands?\b/.test(commanderText) && /\blandfall\b|land you control enters|land enters [^.]{0,45}under your control|additional land|land (?:cards? )?from your graveyard/i.test(text)) roles.push('landEngine');
  return {
    name, roles, group, land, landBack, basic: /\bBasic\b/.test(front), text,
    gameChanger: card.game_changer, score: support(row),
    inclusion: row?.inclusion ?? null, lift: row?.lift ?? null, decks: row?.decks ?? null, eligibleDecks: row?.eligibleDecks ?? null,
  };
}

function allowedCopies(item) {
  if (item.basic || /a deck can have any number of cards named/i.test(item.text)) return Infinity;
  const limit = /a deck can have up to (\d+|seven|nine|twelve) cards named/i.exec(item.text);
  return limit ? ({ seven: 7, nine: 9, twelve: 12 }[limit[1]] || Number(limit[1])) : 1;
}

function roleCounts(items) {
  const counts = {};
  for (const item of items) {
    for (const role of item.roles) counts[role] = (counts[role] || 0) + (item.quantity || 1);
  }
  return counts;
}

function rank(a, b) {
  return (b.score ?? -1) - (a.score ?? -1) || Number(!!b.quantity) - Number(!!a.quantity) || a.name.localeCompare(b.name);
}

function fitRoles(selected, alternatives, targets, gameChangers, gameChangerLimit) {
  const totals = roleCounts(selected);
  // Each exchange strictly improves the (integer) role deficit or, at equal
  // coverage, the summed support. There is no iteration budget or swap quota.
  for (;;) {
    let best;
    for (const add of alternatives) {
      for (const cut of selected) {
        if (cut.fixed || add.group !== cut.group || (add.gameChanger && !cut.gameChanger && gameChangers >= gameChangerLimit)) continue;
        let benefit = 0;
        for (const role of add.roles) {
          if (!cut.roles.includes(role) && (totals[role] || 0) < targets[role]) benefit++;
        }
        for (const role of cut.roles) {
          if (!add.roles.includes(role) && totals[role] <= targets[role]) benefit--;
        }
        const gain = (add.score ?? -1) - (cut.score ?? -1);
        if (benefit < 0 || (benefit === 0 && gain <= 1e-9)) continue;
        if (!best || benefit > best.benefit || (benefit === best.benefit && gain > best.gain)) {
          best = { add, cut, benefit, gain };
        }
      }
    }
    if (!best) return;
    const { add, cut } = best;
    for (const role of cut.roles) totals[role]--;
    for (const role of add.roles) totals[role] = (totals[role] || 0) + 1;
    gameChangers += Number(add.gameChanger) - Number(cut.gameChanger);
    selected.delete(cut);
    selected.add(add);
    alternatives.delete(add);
    alternatives.add(cut);
  }
}

/** Assemble from all scored rows. The average supplies targets, source groups and copy counts. */
export function buildHeatmapReference(reference, names, blocks, printings, bracket) {
  const gameChangerLimit = bracket < 3 ? 0 : bracket === 3 ? 3 : Infinity;
  const deck = parse(reference.text);
  const zone = names.map(name => printings.get(normalizedName(name)));
  if (!zone.every(verified)) throw new Error('Missing verified Scryfall metadata for the command zone.');
  const colors = new Set(zone.flatMap(card => card.color_identity));
  const commanderText = ' ' + zone.map(oracle).join(' ').toLowerCase() + ' ';
  const zoneKeys = new Set(zone.map(card => normalizedName(card.name)));
  const records = new Map();
  const research = blocks.flatMap(block => block.cards);
  for (const row of research) records.set(normalizedName(row.name), { name: row.name, row });
  for (const [key, entry] of deck.mainboard) {
    if (zoneKeys.has(key)) continue;
    records.set(key, { ...records.get(key), name: entry.displayName, quantity: entry.quantity });
  }
  const original = [], pool = [], capacities = new Map();
  let gameChangers = zone.filter(card => card.game_changer).length;
  if (zone.some(card => card.legalities.commander !== 'legal' || !bracketAllows(oracle(card), bracket))) {
    throw new Error('The command zone conflicts with the Commander legality or mass land denial screen.');
  }
  for (const [key, record] of records) {
    if (zoneKeys.has(key)) continue;
    const card = printings.get(key) || basicMetadata(record.name);
    if (!verified(card)) {
      if (record.quantity) throw new Error('Missing verified Scryfall metadata for ' + record.name + '.');
      continue;
    }
    const item = profile(record.name, card, record.row, commanderText, colors);
    item.quantity = record.quantity || 0;
    item.fixed = item.quantity > 1 || (item.basic && item.quantity === 1);
    const allowed = card.legalities.commander === 'legal' && card.color_identity.every(color => colors.has(color)) &&
      (!item.gameChanger || gameChangerLimit > 0) && bracketAllows(item.text, bracket);
    if (item.quantity) {
      if (item.quantity > allowedCopies(item) || (item.fixed && !allowed)) {
        throw new Error('The cohort includes an invalid repeated or fixed card: ' + item.name + '.');
      }
      original.push(item);
      if (!item.fixed) capacities.set(item.group, (capacities.get(item.group) || 0) + 1);
    }
    if (allowed && (item.quantity || (!item.basic && item.score !== null))) pool.push(item);
  }
  if (!pool.some(item => item.score !== null)) throw new Error('Insufficient verified EDHREC inclusion data to rank this pool.');
  const selected = new Set(pool.filter(item => item.fixed));
  for (const item of selected) if (item.gameChanger) gameChangers += item.quantity;
  if (gameChangers > gameChangerLimit) throw new Error('The command zone and fixed copies exceed the Bracket ' + bracket + ' Game Changer allowance.');
  const ranked = pool.filter(item => !item.fixed).sort(rank);
  // Reserve any Game Changer slots that a source group cannot fill with
  // ordinary cards. The remaining allowance goes to the best-ranked options.
  const gap = new Map();
  for (const [group, capacity] of capacities) {
    const ordinary = ranked.filter(item => item.group === group && !item.gameChanger).length;
    gap.set(group, Math.max(0, capacity - ordinary));
  }
  let reserved = [...gap.values()].reduce((sum, slots) => sum + slots, 0);
  for (const item of ranked) {
    const open = capacities.get(item.group);
    if (!open) continue;
    if (item.gameChanger) {
      const needed = gap.get(item.group);
      if (!needed && gameChangers + reserved >= gameChangerLimit) continue;
      if (gameChangers >= gameChangerLimit) continue;
      if (needed) { reserved--; gap.set(item.group, needed - 1); }
      gameChangers++;
    }
    selected.add(item);
    capacities.set(item.group, open - 1);
  }
  if ([...capacities.values()].some(open => open > 0)) {
    throw new Error('Too few verified legal alternatives for the cohort’s mana base and Game Changer allowance.');
  }
  const targets = Object.fromEntries(Object.entries(roleCounts(original)).map(([role, count]) => [role, Math.ceil(count * 0.9)]));
  const alternatives = new Set(ranked.filter(item => !selected.has(item)));
  fitRoles(selected, alternatives, targets, gameChangers, gameChangerLimit);
  const additions = [...selected].filter(item => !item.quantity).sort(rank);
  const cuts = original.filter(item => !selected.has(item)).sort((a, b) => rank(b, a));
  const changes = additions.map(add => {
    // Pair the differences for display by source group and overlapping roles.
    const matches = cuts.filter(cut => cut.group === add.group);
    const shared = cut => cut.roles.filter(role => add.roles.includes(role)).length;
    const cut = matches.sort((a, b) => shared(b) - shared(a))[0];
    cuts.splice(cuts.indexOf(cut), 1);
    return { in: add.name, out: cut.name, before: cut, after: add, reason: add.land || add.landBack
      ? 'Retains the land slot and its mana-source profile.'
      : 'Selected on cohort support and the library’s curve and role coverage.' };
  });
  const stats = {
    bracket, gameChangerLimit: Number.isFinite(gameChangerLimit) ? gameChangerLimit : null,
    candidateCount: research.length, eligibleCount: pool.filter(item => item.score !== null).length,
    landCount: [...selected].reduce((n, item) => n + (item.land ? item.quantity || 1 : 0), 0),
    landBackCount: [...selected].filter(item => item.landBack).length,
    gameChangers: zone.filter(card => card.game_changer).length + [...selected].reduce((n, item) => n + (item.gameChanger ? item.quantity || 1 : 0), 0),
    roles: roleCounts(selected), averageRoles: roleCounts(original),
  };
  if (!changes.length) return { ...reference, changes, stats };
  const text = [...zone.map(card => '1 ' + card.name + ' (Commander)'), ...[...selected].map(item => (item.quantity || 1) + ' ' + item.name)].join('\n');
  const parsed = parse(text);
  const count = [...parsed.mainboard.values()].reduce((n, item) => n + item.quantity, 0);
  if (count !== 100 || parsed.problems.length || parsed.sideboard.size || parsed.commanders.length !== zone.length) {
    throw new Error('The assembled library could not be verified as a complete 100-card reference.');
  }
  return { text, count, changes, stats };
}
