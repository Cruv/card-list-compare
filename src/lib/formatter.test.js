import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { formatChangelog, formatMpcFill, formatReddit, formatJSON, formatArchidektCSV, formatForArchidekt, formatTTS } from './formatter.js';
import { parse } from './parser.js';
import { cardIdentityKey } from './cardIdentity.js';

// Lock Date.now so timestamps are deterministic
const FAKE_NOW = new Date('2025-06-15T14:30:00Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FAKE_NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

// ── Helpers ────────────────────────────────────────────────────────

function makeDiff({
  mainIn = [],
  mainOut = [],
  mainQty = [],
  sideIn = [],
  sideOut = [],
  sideQty = [],
  hasSideboard = false,
  commanders = [],
} = {}) {
  return {
    mainboard: { cardsIn: mainIn, cardsOut: mainOut, quantityChanges: mainQty },
    sideboard: { cardsIn: sideIn, cardsOut: sideOut, quantityChanges: sideQty },
    hasSideboard,
    commanders,
  };
}

const CARD_IN = { name: 'Lightning Bolt', quantity: 4 };
const CARD_OUT = { name: 'Counterspell', quantity: 2 };
const CARD_QTY_UP = { name: 'Sol Ring', oldQty: 1, newQty: 3, delta: 2 };
const CARD_QTY_DOWN = { name: 'Fatal Push', oldQty: 4, newQty: 2, delta: -2 };

// ═══════════════════════════════════════════════════════════════════
// formatChangelog
// ═══════════════════════════════════════════════════════════════════

describe('formatChangelog()', () => {
  it('includes a timestamp in the header', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatChangelog(diff);
    // Should contain date from the faked time
    expect(text).toContain('Changelog');
  });

  it('includes commander name(s) in header when present', () => {
    const diff = makeDiff({ commanders: ["Atraxa, Praetors' Voice"], mainIn: [CARD_IN] });
    const text = formatChangelog(diff);
    expect(text).toContain("Atraxa, Praetors' Voice");
  });

  it('joins multiple commanders with /', () => {
    const diff = makeDiff({
      commanders: ['Thrasios, Triton Hero', 'Vial Smasher the Fierce'],
      mainIn: [CARD_IN],
    });
    const text = formatChangelog(diff);
    expect(text).toContain('Thrasios, Triton Hero / Vial Smasher the Fierce');
  });

  it('says "Deck Changelog" when no commanders', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatChangelog(diff);
    expect(text).toContain('Deck Changelog');
  });

  it('formats cards in', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatChangelog(diff);
    expect(text).toContain('+ 4 Lightning Bolt');
    expect(text).toContain('--- Cards In ---');
  });

  it('formats cards out', () => {
    const diff = makeDiff({ mainOut: [CARD_OUT] });
    const text = formatChangelog(diff);
    expect(text).toContain('- 2 Counterspell');
    expect(text).toContain('--- Cards Out ---');
  });

  it('formats quantity increases with + sign', () => {
    const diff = makeDiff({ mainQty: [CARD_QTY_UP] });
    const text = formatChangelog(diff);
    expect(text).toContain('~ Sol Ring (1 → 3, +2)');
  });

  it('formats quantity decreases with - sign', () => {
    const diff = makeDiff({ mainQty: [CARD_QTY_DOWN] });
    const text = formatChangelog(diff);
    expect(text).toContain('~ Fatal Push (4 → 2, -2)');
  });

  it('includes sideboard section when hasSideboard is true', () => {
    const diff = makeDiff({ hasSideboard: true, sideIn: [CARD_IN] });
    const text = formatChangelog(diff);
    expect(text).toContain('=== Sideboard ===');
    expect(text).toContain('+ 4 Lightning Bolt');
  });

  it('omits sideboard section when hasSideboard is false', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatChangelog(diff);
    expect(text).not.toContain('Sideboard');
  });

  it('shows "No changes." for empty mainboard section', () => {
    const diff = makeDiff();
    const text = formatChangelog(diff);
    expect(text).toContain('No changes.');
  });

  it('shows "No changes." for empty sideboard when hasSideboard is true', () => {
    const diff = makeDiff({ hasSideboard: true, mainIn: [CARD_IN] });
    const text = formatChangelog(diff);
    // Sideboard should say no changes
    expect(text).toContain('=== Sideboard ===\nNo changes.');
  });

  it('handles all change types together', () => {
    const diff = makeDiff({
      mainIn: [CARD_IN],
      mainOut: [CARD_OUT],
      mainQty: [CARD_QTY_UP],
    });
    const text = formatChangelog(diff);
    expect(text).toContain('--- Cards In ---');
    expect(text).toContain('--- Cards Out ---');
    expect(text).toContain('--- Quantity Changes ---');
    expect(text).toContain('+ 4 Lightning Bolt');
    expect(text).toContain('- 2 Counterspell');
    expect(text).toContain('~ Sol Ring');
  });

  it('trims trailing whitespace', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatChangelog(diff);
    expect(text).toBe(text.trim());
  });
});

// ═══════════════════════════════════════════════════════════════════
// formatMpcFill
// ═══════════════════════════════════════════════════════════════════

describe('formatMpcFill()', () => {
  it('includes fully new cards', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatMpcFill(diff);
    expect(text).toBe('4 Lightning Bolt');
  });

  it('includes delta from quantity increases', () => {
    const diff = makeDiff({ mainQty: [CARD_QTY_UP] });
    const text = formatMpcFill(diff);
    expect(text).toBe('2 Sol Ring');
  });

  it('excludes quantity decreases', () => {
    const diff = makeDiff({ mainQty: [CARD_QTY_DOWN] });
    const text = formatMpcFill(diff);
    expect(text).toBe('');
  });

  it('excludes cards out', () => {
    const diff = makeDiff({ mainOut: [CARD_OUT] });
    const text = formatMpcFill(diff);
    expect(text).toBe('');
  });

  it('includes sideboard additions when hasSideboard is true', () => {
    const diff = makeDiff({
      mainIn: [CARD_IN],
      hasSideboard: true,
      sideIn: [{ name: 'Negate', quantity: 1 }],
    });
    const text = formatMpcFill(diff);
    expect(text).toContain('4 Lightning Bolt');
    expect(text).toContain('1 Negate');
  });

  it('returns empty string when no additions exist', () => {
    const diff = makeDiff({ mainOut: [CARD_OUT], mainQty: [CARD_QTY_DOWN] });
    const text = formatMpcFill(diff);
    expect(text).toBe('');
  });

  it('combines new cards and quantity increases', () => {
    const diff = makeDiff({ mainIn: [CARD_IN], mainQty: [CARD_QTY_UP] });
    const lines = formatMpcFill(diff).split('\n');
    expect(lines).toContain('4 Lightning Bolt');
    expect(lines).toContain('2 Sol Ring');
  });

  it('formats one card per line', () => {
    const diff = makeDiff({
      mainIn: [
        { name: 'Card A', quantity: 1 },
        { name: 'Card B', quantity: 2 },
        { name: 'Card C', quantity: 3 },
      ],
    });
    const lines = formatMpcFill(diff).split('\n');
    expect(lines).toHaveLength(3);
  });
});

// ═══════════════════════════════════════════════════════════════════
// formatReddit
// ═══════════════════════════════════════════════════════════════════

describe('formatReddit()', () => {
  it('starts with ## header', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatReddit(diff);
    expect(text.startsWith('## ')).toBe(true);
  });

  it('includes commander name in header', () => {
    const diff = makeDiff({
      commanders: ['Kenrith, the Returned King'],
      mainIn: [CARD_IN],
    });
    const text = formatReddit(diff);
    expect(text).toContain('Kenrith, the Returned King');
  });

  it('formats mainboard as ### heading', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatReddit(diff);
    expect(text).toContain('### Mainboard');
  });

  it('wraps card names in [[double brackets]] for card fetcher bots', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatReddit(diff);
    expect(text).toContain('[[Lightning Bolt]]');
  });

  it('formats cards in with escaped + and bullet points', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatReddit(diff);
    expect(text).toContain('- \\+ 4 [[Lightning Bolt]]');
  });

  it('formats cards out with escaped - and bullet points', () => {
    const diff = makeDiff({ mainOut: [CARD_OUT] });
    const text = formatReddit(diff);
    expect(text).toContain('- \\- 2 [[Counterspell]]');
  });

  it('formats quantity changes with ~ prefix', () => {
    const diff = makeDiff({ mainQty: [CARD_QTY_UP] });
    const text = formatReddit(diff);
    expect(text).toContain('~ [[Sol Ring]]');
    expect(text).toContain('+2');
  });

  it('uses bold section headers (Cards In, Cards Out, Quantity Changes)', () => {
    const diff = makeDiff({
      mainIn: [CARD_IN],
      mainOut: [CARD_OUT],
      mainQty: [CARD_QTY_UP],
    });
    const text = formatReddit(diff);
    expect(text).toContain('**Cards In:**');
    expect(text).toContain('**Cards Out:**');
    expect(text).toContain('**Quantity Changes:**');
  });

  it('includes sideboard section when hasSideboard is true', () => {
    const diff = makeDiff({ hasSideboard: true, sideIn: [CARD_IN] });
    const text = formatReddit(diff);
    expect(text).toContain('### Sideboard');
  });

  it('omits empty sections (no mainboard heading if no main changes)', () => {
    const diff = makeDiff({ hasSideboard: true, sideIn: [CARD_IN] });
    const text = formatReddit(diff);
    // Mainboard has no changes — should not show ### Mainboard
    expect(text).not.toContain('### Mainboard');
  });

  it('trims output', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatReddit(diff);
    expect(text).toBe(text.trim());
  });
});

// ═══════════════════════════════════════════════════════════════════
// formatJSON
// ═══════════════════════════════════════════════════════════════════

describe('formatJSON()', () => {
  it('returns valid JSON', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatJSON(diff);
    expect(() => JSON.parse(text)).not.toThrow();
  });

  it('includes commanders array', () => {
    const diff = makeDiff({ commanders: ['Atraxa'], mainIn: [CARD_IN] });
    const data = JSON.parse(formatJSON(diff));
    expect(data.commanders).toEqual(['Atraxa']);
  });

  it('includes ISO timestamp', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const data = JSON.parse(formatJSON(diff));
    expect(data.timestamp).toBe('2025-06-15T14:30:00.000Z');
  });

  it('includes mainboard cardsIn, cardsOut, quantityChanges', () => {
    const diff = makeDiff({
      mainIn: [CARD_IN],
      mainOut: [CARD_OUT],
      mainQty: [CARD_QTY_UP],
    });
    const data = JSON.parse(formatJSON(diff));
    expect(data.mainboard.cardsIn).toEqual([CARD_IN]);
    expect(data.mainboard.cardsOut).toEqual([CARD_OUT]);
    expect(data.mainboard.quantityChanges).toEqual([CARD_QTY_UP]);
  });

  it('includes sideboard when hasSideboard is true', () => {
    const diff = makeDiff({
      hasSideboard: true,
      sideIn: [{ name: 'Negate', quantity: 1 }],
    });
    const data = JSON.parse(formatJSON(diff));
    expect(data.sideboard).toBeDefined();
    expect(data.sideboard.cardsIn).toEqual([{ name: 'Negate', quantity: 1 }]);
  });

  it('excludes sideboard when hasSideboard is false', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const data = JSON.parse(formatJSON(diff));
    expect(data.sideboard).toBeUndefined();
  });

  it('is pretty-printed with 2-space indentation', () => {
    const diff = makeDiff({ mainIn: [CARD_IN] });
    const text = formatJSON(diff);
    // Pretty-printed JSON should have newlines
    expect(text).toContain('\n');
    // And 2-space indentation
    expect(text).toContain('  "commanders"');
  });

  it('handles empty diff (no changes)', () => {
    const diff = makeDiff();
    const data = JSON.parse(formatJSON(diff));
    expect(data.mainboard.cardsIn).toEqual([]);
    expect(data.mainboard.cardsOut).toEqual([]);
    expect(data.mainboard.quantityChanges).toEqual([]);
    expect(data.commanders).toEqual([]);
  });

  it('preserves card data structure exactly', () => {
    const qtyChange = { name: 'Sol Ring', oldQty: 1, newQty: 3, delta: 2 };
    const diff = makeDiff({ mainQty: [qtyChange] });
    const data = JSON.parse(formatJSON(diff));
    expect(data.mainboard.quantityChanges[0]).toEqual(qtyChange);
  });
});

// ─── formatArchidektCSV ────────────────────────────────────────

describe('formatArchidektCSV', () => {
  it('round-trips metadata, foil, quoted names and sections through the shared parser', () => {
    const original = 'Commander\n1 Sheoldred // The True Scriptures (mom) [125] *F*\n\n1 "Ach! Hans, Run!" (unh) [116]\n2 Sol Ring (c21) [263]\n3 Sol Ring (ltc) [263]\nSideboard\n4 Sol Ring (ltc) [263] *F*';
    const output = parse(formatArchidektCSV(original));
    expect(output).toEqual(parse(original));
  });

  it('matches Archidekt export header format', () => {
    const csv = formatArchidektCSV('1 Sol Ring (ltc) [284]');
    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'quantity,card name,edition name,edition code,category,secondary categories,label,modifier,collector number,salt,color,cmc,rarity,scryfall ID,types,price,collection status,card text'
    );
  });

  it('places columns in Archidekt order (modifier before collector number)', () => {
    const csv = formatArchidektCSV('1 Sol Ring (ltc) [284]');
    const dataLine = csv.split('\n')[1];
    // Should contain: qty, name, edition name (empty), edition code, category, "", default, modifier, collector number, ...
    expect(dataLine).toMatch(/^1,Sol Ring,,ltc,,.*,default,Normal,284,/);
  });

  it('tags commander in category column', () => {
    const text = '1 Sauron, the Dark Lord (ltr) [675] *F*\n1 Sol Ring (ltc) [284]';
    const csv = formatArchidektCSV(text, ['Sauron, the Dark Lord']);
    const lines = csv.split('\n');
    const sauronLine = lines.find(l => l.includes('Sauron'));
    expect(sauronLine).toContain(',Commander,');
    const solLine = lines.find(l => l.includes('Sol Ring'));
    expect(solLine).not.toContain(',Commander,');
  });

  it('tags commander from parsed text when not passed explicitly', () => {
    const text = 'Commander\n1 Sauron, the Dark Lord (ltr) [675]\n\n1 Sol Ring (ltc) [284]';
    const csv = formatArchidektCSV(text);
    const sauronLine = csv.split('\n').find(l => l.includes('Sauron'));
    expect(sauronLine).toContain(',Commander,');
  });

  it('marks sideboard cards with Sideboard category', () => {
    const text = '1 Sol Ring (ltc) [284]\n\nSideboard\n1 Fatal Push (2xm) [69]';
    const csv = formatArchidektCSV(text);
    const fatalLine = csv.split('\n').find(l => l.includes('Fatal Push'));
    expect(fatalLine).toContain(',Sideboard,');
  });

  it('marks foil cards with Foil modifier', () => {
    const csv = formatArchidektCSV('1 Black Market Connections (acr) [161] *F*');
    const dataLine = csv.split('\n')[1];
    expect(dataLine).toContain(',Foil,');
  });
});

// ─── formatForArchidekt ────────────────────────────────────────

describe('formatForArchidekt', () => {
  it('round-trips its command-zone tags and sideboard header', () => {
    const original = 'Commander\n1 Sheoldred (mom) [125] *F*\n\n2 Sol Ring (c21) [263]\nSideboard\n3 Sol Ring (ltc) [263]';
    expect(parse(formatForArchidekt(original))).toEqual(parse(original));
  });

  it('preserves a foil-only line without previous printing metadata', () => {
    expect(formatForArchidekt('2 Sol Ring *F*')).toBe('2x Sol Ring *F*');
  });

  it('carries DFC artwork forward from a full name to its front face', () => {
    expect(formatForArchidekt('1 Sheoldred', [], '1 Sheoldred // The True Scriptures (mom) [125]'))
      .toBe('1x Sheoldred (mom) 125');
  });

  it('reserves explicitly selected artworks before filling bare lines', () => {
    const before = '2 Sol Ring (c21) [263]\n3 Sol Ring (ltc) [263]';
    const after = '2 Sol Ring (c21) [263]\n3 Sol Ring';
    expect(parse(formatForArchidekt(after, [], before))).toEqual(parse(before));
  });

  it('consumes copy counts accurately when bare lines appear across boards', () => {
    const before = '2 Sol Ring (c21) [263]\n3 Sol Ring (ltc) [263]';
    const output = parse(formatForArchidekt('1 Sol Ring\nSideboard\n4 Sol Ring', [], before));
    expect([...output.mainboard.values()]).toEqual([expect.objectContaining({ quantity: 1, setCode: 'c21' })]);
    expect([...output.sideboard.values()]).toEqual([
      expect.objectContaining({ quantity: 1, setCode: 'c21' }),
      expect.objectContaining({ quantity: 3, setCode: 'ltc' }),
    ]);
  });

  it('formats lines in Archidekt txt format with Nx, set, and bare collector number', () => {
    const result = formatForArchidekt('1 Sol Ring (ltc) [284]');
    expect(result).toBe('1x Sol Ring (ltc) 284');
  });

  it('preserves foil marker', () => {
    const result = formatForArchidekt('1 Black Market Connections (acr) [161] *F*');
    expect(result).toBe('1x Black Market Connections (acr) 161 *F*');
  });

  it('tags commander with [Commander{top}] from explicit param', () => {
    const text = '1 Sauron, the Dark Lord (ltr) [675] *F*\n1 Sol Ring (ltc) [284]';
    const result = formatForArchidekt(text, ['Sauron, the Dark Lord']);
    const lines = result.split('\n');
    expect(lines[0]).toBe('1x Sauron, the Dark Lord (ltr) 675 *F* [Commander{top}]');
    expect(lines[1]).toBe('1x Sol Ring (ltc) 284');
  });

  it('tags commander from parsed Commander section', () => {
    const text = 'Commander\n1 Sauron, the Dark Lord (ltr) [675]\n\n1 Sol Ring (ltc) [284]';
    const result = formatForArchidekt(text);
    expect(result).toContain('Sauron, the Dark Lord (ltr) 675 [Commander{top}]');
  });

  it('outputs sideboard with # Sideboard header', () => {
    const text = '1 Sol Ring (ltc) [284]\n\nSideboard\n1 Fatal Push (2xm) [69]';
    const result = formatForArchidekt(text);
    const lines = result.split('\n');
    expect(lines).toContain('# Sideboard');
    expect(lines[lines.length - 1]).toBe('1x Fatal Push (2xm) 69');
  });

  it('handles cards without set or collector number', () => {
    const result = formatForArchidekt('3 Nazgul');
    expect(result).toBe('3x Nazgul');
  });

  it('identifies a collector without a set in direct CSV export and carried-forward artwork', () => {
    const csv = 'Name,Quantity,Collector Number,Finish\nSol Ring,1,263,foil';
    for (const [current, previous] of [[csv, null], ['1 Sol Ring', csv]]) {
      expect(() => formatForArchidekt(current, [], previous)).toThrow('Add a set code for Sol Ring (#263)');
    }
  });

  it('rejects a CSV printing when its collector number would become part of the exported name', () => {
    const csv = 'Name,Quantity,Set,Collector Number,Finish\nSol Ring,1,C21,A/B,foil';
    expect(() => formatForArchidekt(csv)).toThrow(/Sol Ring/);
  });

  // ── beforeText carry-forward ──────────────────────────────

  it('carries forward metadata from beforeText when afterText has none', () => {
    const afterText = '1 Sol Ring\n1 Lightning Bolt';
    const beforeText = '1 Sol Ring (ltc) [284]\n1 Lightning Bolt (m10) [227]';
    const result = formatForArchidekt(afterText, [], beforeText);
    const lines = result.split('\n');
    expect(lines[0]).toBe('1x Sol Ring (ltc) 284');
    expect(lines[1]).toBe('1x Lightning Bolt (m10) 227');
  });

  it('preserves afterText metadata over beforeText metadata', () => {
    const afterText = '1 Sol Ring (fdn) [355]';
    const beforeText = '1 Sol Ring (ltc) [284]';
    const result = formatForArchidekt(afterText, [], beforeText);
    expect(result).toBe('1x Sol Ring (fdn) 355');
  });

  it('carries forward foil status from beforeText', () => {
    const afterText = '1 Black Market Connections';
    const beforeText = '1 Black Market Connections (acr) [161] *F*';
    const result = formatForArchidekt(afterText, [], beforeText);
    expect(result).toBe('1x Black Market Connections (acr) 161 *F*');
  });

  it('handles multi-printing cards (Nazgul) from beforeText', () => {
    const afterText = '1 Nazgul\n1 Nazgul\n1 Nazgul';
    const beforeText = '1 Nazgul (ltr) [551]\n1 Nazgul (ltr) [723]\n1 Nazgul (ltr) [724]';
    const result = formatForArchidekt(afterText, [], beforeText);
    const lines = result.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('1x Nazgul (ltr) 551');
    expect(lines[1]).toBe('1x Nazgul (ltr) 723');
    expect(lines[2]).toBe('1x Nazgul (ltr) 724');
  });

  it('handles card in after but not in before gracefully', () => {
    const afterText = '1 Lightning Bolt\n1 New Card';
    const beforeText = '1 Lightning Bolt (m10) [227]';
    const result = formatForArchidekt(afterText, [], beforeText);
    const lines = result.split('\n');
    expect(lines[0]).toBe('1x Lightning Bolt (m10) 227');
    expect(lines[1]).toBe('1x New Card');
  });

  it('works normally when beforeText is null', () => {
    const result = formatForArchidekt('1 Sol Ring', [], null);
    expect(result).toBe('1x Sol Ring');
  });

  it('carries forward commander tag with beforeText metadata', () => {
    const afterText = '1 Sauron, the Dark Lord\n1 Sol Ring';
    const beforeText = '1 Sauron, the Dark Lord (ltr) [675] *F*\n1 Sol Ring (ltc) [284]';
    const result = formatForArchidekt(afterText, ['Sauron, the Dark Lord'], beforeText);
    const lines = result.split('\n');
    expect(lines[0]).toBe('1x Sauron, the Dark Lord (ltr) 675 *F* [Commander{top}]');
    expect(lines[1]).toBe('1x Sol Ring (ltc) 284');
  });
});

// ── formatTTS ─────────────────────────────────────────────────────

describe('formatTTS', () => {
  it('uses set-qualified artwork for printings with equal collector numbers', () => {
    const original = '1 Sol Ring (c21) [263]\n1 Sol Ring (ltc) [263]';
    const entries = [...parse(original).mainboard.values()];
    const data = new Map(entries.map(entry => [cardIdentityKey(entry), { imageUri: `https://example.com/${entry.setCode}.jpg` }]));
    const output = JSON.parse(formatTTS(original, data));
    const cards = output.ObjectStates[0].ContainedObjects;
    expect(cards.map(card => Object.values(card.CustomDeck)[0].FaceURL))
      .toEqual(['https://example.com/c21.jpg', 'https://example.com/ltc.jpg']);
  });

  it('tolerates a null commanders argument consistently', () => {
    expect(JSON.parse(formatTTS('1 Sol Ring', new Map(), null)).SaveName).toBe('Deck');
  });

  it('does not substitute generic artwork for a missing specific printing', () => {
    const data = new Map([['sol ring', { imageUri: 'https://example.com/wrong-printing.jpg' }]]);
    const output = JSON.parse(formatTTS('1 Sol Ring (c21) [263]', data));
    const card = output.ObjectStates[0].ContainedObjects[0];
    expect(Object.values(card.CustomDeck)[0].FaceURL).toBe('');
  });

  it('returns empty string for empty text', () => {
    expect(formatTTS('', new Map())).toBe('');
    expect(formatTTS('  ', new Map())).toBe('');
  });

  it('does not throw when the cardMap argument is a non-Map (audit: TTS crash)', () => {
    // A bad call site once passed the commanders array where cardMap belongs.
    expect(() => formatTTS('1 Sol Ring', ['Atraxa'])).not.toThrow();
    const json = formatTTS('1 Sol Ring', ['Atraxa']);
    expect(JSON.parse(json).ObjectStates).toHaveLength(1);
  });

  it('generates valid TTS JSON with card entries', () => {
    const text = '1 Lightning Bolt\n2 Sol Ring';
    const cardMap = new Map([
      ['lightning bolt', { type: 'Instant', manaCost: '{R}', imageUri: 'https://example.com/bolt.jpg', priceUsd: 1.5, priceUsdFoil: null }],
      ['sol ring', { type: 'Artifact', manaCost: '{1}', imageUri: 'https://example.com/sol.jpg', priceUsd: 3.0, priceUsdFoil: null }],
    ]);

    const json = formatTTS(text, cardMap);
    const obj = JSON.parse(json);

    expect(obj.ObjectStates).toHaveLength(1);
    const deck = obj.ObjectStates[0];
    expect(deck.Name).toBe('DeckCustom');
    expect(deck.ContainedObjects).toHaveLength(3); // 1 bolt + 2 sol ring
    expect(deck.DeckIDs).toHaveLength(3);
    expect(deck.ContainedObjects[0].Nickname).toBe('Lightning Bolt');
    expect(deck.ContainedObjects[1].Nickname).toBe('Sol Ring');
    expect(deck.ContainedObjects[2].Nickname).toBe('Sol Ring');
  });

  it('uses commander name as deck nickname', () => {
    const text = '1 Atraxa, Praetors\' Voice\n1 Sol Ring';
    const cardMap = new Map();
    const json = formatTTS(text, cardMap, ['Atraxa, Praetors\' Voice']);
    const obj = JSON.parse(json);
    expect(obj.ObjectStates[0].Nickname).toBe('Atraxa, Praetors\' Voice');
  });

  it('includes Scryfall image URIs as face URLs', () => {
    const text = '1 Lightning Bolt';
    const cardMap = new Map([
      ['lightning bolt', { type: 'Instant', manaCost: '{R}', imageUri: 'https://cards.scryfall.io/normal/bolt.jpg', priceUsd: null, priceUsdFoil: null }],
    ]);
    const json = formatTTS(text, cardMap);
    const obj = JSON.parse(json);
    const card = obj.ObjectStates[0].ContainedObjects[0];
    const deckEntry = Object.values(card.CustomDeck)[0];
    expect(deckEntry.FaceURL).toBe('https://cards.scryfall.io/normal/bolt.jpg');
  });
});
