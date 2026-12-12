import { describe, it, expect } from 'vitest';
import { parse, rewriteDeckPrinting, rewriteDeckPrintings } from './parser.js';
import { printCardKey } from './printSelection.js';

// Helper: convert a Map to a plain object keyed by lowercase card name
function mapToObj(map) {
  const obj = {};
  for (const [key, val] of map) {
    obj[key] = { displayName: val.displayName, quantity: val.quantity };
  }
  return obj;
}

describe('rewriteDeckPrinting()', () => {
  const printing = { setCode: 'dmr', collectorNumber: '12a' };
  const bolt = printCardKey({ displayName: 'Lightning Bolt', setCode: 'm10', collectorNumber: '146' });

  it('changes the exact printing across foil and nonfoil lines while preserving command and sideboard syntax', () => {
    const text = [
      '// Note', 'Commander', '   2x Lightning   Bolt (M10) 146 *F* [Commander{top}]  ',
      'SB: 1 Lightning Bolt (m10) [146]', '', '1 Lightning Bolt (M10) [146]',
      'SB: 2 Lightning Bolt (m10) [146]', '# Sideboard', '1 Lightning Bolt (M11) [146]', '',
    ].join('\r\n');
    const expected = text.replace('(M10) 146', '(dmr) 12a').replace('(M10) [146]', '(dmr) [12a]');
    const updated = rewriteDeckPrinting(text, bolt, printing);
    expect(updated).toBe(expected);
    expect(parse(updated).commanders).toEqual(['Lightning Bolt']);
    expect(parse(updated).mainboard.get('lightning bolt|dmr|12a|foil')?.quantity).toBe(2);
    expect(parse(updated).sideboard.get('lightning bolt|m10|146|nonfoil')?.quantity).toBe(2);
    expect(rewriteDeckPrinting(text, bolt, printing, { includeSideboard: true }))
      .toBe(expected.replace('SB: 2 Lightning Bolt (m10) [146]', 'SB: 2 Lightning Bolt (dmr) [12a]'));
  });

  it('supports bare and no-header CSV lines while respecting the implicit sideboard', () => {
    const text = 'Lightning Bolt\n4,"Lightning Bolt"\n\nLightning Bolt\n';
    const key = printCardKey({ displayName: 'Lightning Bolt' });
    const expected = '1 Lightning Bolt (dmr) [12a]\n4 Lightning Bolt (dmr) [12a]\n\nLightning Bolt\n';
    expect(rewriteDeckPrinting(text, key, printing)).toBe(expected);
    expect(rewriteDeckPrinting(text, bolt, printing)).toBe(text);
  });

  it('adds missing CSV printing columns without changing quoted fields, zones or unnamed values', () => {
    const name = "Atraxa, Praetors' Voice";
    const lines = ['Name,Quantity,Board,Printing Note', `"${name}",2,Commander,"A, ""quoted"" note"`,
      `"${name}",1,Sideboard,"Other"`, `"${name}",1,Considering,"Maybe"`, 'Sol Ring,2,Main,"Loose",extra', ''];
    const updated = rewriteDeckPrinting(lines.join('\r\n'), printCardKey({ displayName: name }), printing, { includeSideboard: true });
    expect(updated).toBe([
      `${lines[0]},set code,collector number`, `${lines[1]},dmr,12a`, `${lines[2]},dmr,12a`,
      lines[3], 'Sol Ring,2,Main,"Loose",,,extra', '',
    ].join('\r\n'));
    const result = parse(updated);
    expect(result.commanders).toEqual([name]);
    expect([...result.mainboard.values()].map(card => card.quantity)).toEqual([2, 2]);
    expect([...result.sideboard.values()]).toEqual([{ displayName: name, quantity: 1, ...printing, isFoil: false }]);
  });

  it('rewrites recognized CSV printing columns and keeps existing finish and notes', () => {
    const text = 'Count,Card,Edition Code,CN,Modifier,Notes\n2,Lightning Bolt,M10,146,Etched,"a,b"\n1,Lightning Bolt,M10,147,Normal,"c,d"';
    const updated = rewriteDeckPrinting(text, bolt, printing);
    expect(updated).toBe(text.replace('M10,146', 'dmr,12a'));
    expect(parse(updated).mainboard.get('lightning bolt|dmr|12a|foil')?.quantity).toBe(2);
  });
});

describe('rewriteDeckPrintings()', () => {
  it('preserves provider decorations and excludes Maybeboard lines when saving artwork', () => {
    const text = [
      '# Commander',
      '1x Sol Ring (ltc) 284 [Commander{top}] ^Have,#7289da^',
      '# Maybeboard',
      '1x Sol Ring (ltc) 284 [Artifact]',
    ].join('\r\n');
    const updated = rewriteDeckPrintings(text, [{ selectionKey: printCardKey({ displayName: 'Sol Ring', setCode: 'ltc', collectorNumber: '284' }), setCode: 'CMM', collectorNumber: '410' }]);
    expect(updated).toBe(text.replace('284 [Commander', '410 [Commander').replace('(ltc) 410', '(CMM) 410'));
    expect(parse(updated).commanders).toEqual(['Sol Ring']);
    expect([...parse(updated).mainboard.values()]).toMatchObject([{ displayName: 'Sol Ring', collectorNumber: '410' }]);
  });

  const bolt = (setCode, collectorNumber) => printCardKey({ displayName: 'Lightning Bolt', setCode, collectorNumber });
  const swaps = [
    { selectionKey: bolt('m10', '146'), setCode: 'm11', collectorNumber: '149' },
    { selectionKey: bolt('m11', '149'), setCode: 'm10', collectorNumber: '146' },
  ];

  it('swaps two printings in one pass and respects commander, finish, and sideboard qualifications', () => {
    const text = [
      'Commander', '1 Lightning Bolt (M10) [146] *F* [Commander{top}]', '',
      '2 Lightning Bolt (M11) 149', '# Sideboard', '3 Lightning Bolt (M10) [146]', '',
    ].join('\r\n');
    const expected = [
      'Commander', '1 Lightning Bolt (m11) [149] *F* [Commander{top}]', '',
      '2 Lightning Bolt (m10) 146', '# Sideboard', '3 Lightning Bolt (M10) [146]', '',
    ].join('\r\n');
    expect(rewriteDeckPrintings(text, swaps)).toBe(expected);
    expect(rewriteDeckPrintings(text, swaps.toReversed())).toBe(expected);
    expect(rewriteDeckPrintings(text, swaps, { includeSideboard: true }))
      .toBe(expected.replace('3 Lightning Bolt (M10) [146]', '3 Lightning Bolt (m11) [149]'));
  });

  it('applies a three-printing cycle to CSV without changing other cells', () => {
    const choices = [
      swaps[0],
      { selectionKey: bolt('m11', '149'), setCode: 'dmr', collectorNumber: '12a' },
      { selectionKey: bolt('dmr', '12a'), setCode: 'm10', collectorNumber: '146' },
    ];
    const text = [
      'Count,Card,Edition Code,CN,Modifier,Notes',
      '2,Lightning Bolt,M10,146,Etched,"a,b"',
      '1,Lightning Bolt,M11,149,Normal,"c,d"',
      '3,Lightning Bolt,DMR,12a,Normal,"e,f"',
      '1,Lightning Bolt,M10,147,Normal,"g,h"',
      '',
    ].join('\n');
    expect(rewriteDeckPrintings(text, choices)).toBe([
      'Count,Card,Edition Code,CN,Modifier,Notes',
      '2,Lightning Bolt,m11,149,Etched,"a,b"',
      '1,Lightning Bolt,dmr,12a,Normal,"c,d"',
      '3,Lightning Bolt,m10,146,Normal,"e,f"',
      '1,Lightning Bolt,M10,147,Normal,"g,h"',
      '',
    ].join('\n'));
  });
});

describe('parse()', () => {
  // ── Empty / blank input ──────────────────────────────────────────

  it('returns empty deck for empty string', () => {
    const result = parse('');
    expect(result.mainboard.size).toBe(0);
    expect(result.sideboard.size).toBe(0);
    expect(result.commanders).toEqual([]);
  });

  it('returns empty deck for whitespace-only input', () => {
    const result = parse('   \n\n  \t  ');
    expect(result.mainboard.size).toBe(0);
    expect(result.sideboard.size).toBe(0);
  });

  it('returns empty deck for null/undefined', () => {
    expect(parse(null).mainboard.size).toBe(0);
    expect(parse(undefined).mainboard.size).toBe(0);
  });

  // ── Simple "qty name" format ─────────────────────────────────────

  it('parses "4 Lightning Bolt"', () => {
    const result = parse('4 Lightning Bolt');
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt']).toEqual({ displayName: 'Lightning Bolt', quantity: 4 });
  });

  it('parses "4x Lightning Bolt" (x separator)', () => {
    const result = parse('4x Lightning Bolt');
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  it('parses "4X Lightning Bolt" (uppercase X)', () => {
    const result = parse('4X Lightning Bolt');
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  it('parses a bare card name with implicit quantity 1', () => {
    const result = parse('Lightning Bolt');
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(1);
  });

  it('ignores bare numbers', () => {
    const result = parse('42');
    expect(result.mainboard.size).toBe(0);
  });

  // ── Arena/MTGO format with set code + collector number ───────────

  it('parses Arena format "4 Lightning Bolt (M10) 123" with bare collector number', () => {
    const result = parse('4 Lightning Bolt (M10) 123');
    // Arena bare collector numbers are now captured as metadata
    const entry = result.mainboard.get('lightning bolt|m10|123|nonfoil');
    expect(entry).toBeDefined();
    expect(entry.displayName).toBe('Lightning Bolt');
    expect(entry.quantity).toBe(4);
    expect(entry.setCode).toBe('M10');
    expect(entry.collectorNumber).toBe('123');
  });

  it('parses Arena format with just set code "2 Counterspell (MH2)"', () => {
    const result = parse('2 Counterspell (MH2)');
    const main = mapToObj(result.mainboard);
    expect(main['counterspell|mh2||nonfoil'].quantity).toBe(2);
  });

  // ── Alphanumeric collector numbers (promos, special printings) ───

  it('parses bracketed alphanumeric collector number "1 Dragon Tempest (pdtk) [136p]"', () => {
    const result = parse('1 Dragon Tempest (pdtk) [136p]');
    const entry = result.mainboard.get('dragon tempest|pdtk|136p|nonfoil');
    expect(entry).toBeDefined();
    expect(entry.displayName).toBe('Dragon Tempest');
    expect(entry.setCode).toBe('pdtk');
    expect(entry.collectorNumber).toBe('136p');
  });

  it('parses collector number with hyphen "1 Mother of Runes (plst) [DDO-20]"', () => {
    const result = parse('1 Mother of Runes (plst) [DDO-20]');
    const entry = result.mainboard.get('mother of runes|plst|ddo-20|nonfoil');
    expect(entry).toBeDefined();
    expect(entry.setCode).toBe('plst');
    expect(entry.collectorNumber).toBe('DDO-20');
  });

  it('parses year-style collector number "1 Nykthos, Shrine to Nyx (ppro) [2022-3]"', () => {
    const result = parse('1 Nykthos, Shrine to Nyx (ppro) [2022-3]');
    const entry = result.mainboard.get('nykthos, shrine to nyx|ppro|2022-3|nonfoil');
    expect(entry).toBeDefined();
    expect(entry.setCode).toBe('ppro');
    expect(entry.collectorNumber).toBe('2022-3');
  });

  it('parses bare alphanumeric collector number after set code "1x Dragon Tempest (pdtk) 136p"', () => {
    const result = parse('1x Dragon Tempest (pdtk) 136p');
    const entry = result.mainboard.get('dragon tempest|pdtk|136p|nonfoil');
    expect(entry).toBeDefined();
    expect(entry.setCode).toBe('pdtk');
    expect(entry.collectorNumber).toBe('136p');
  });

  // ── CSV format ───────────────────────────────────────────────────

  it('parses CSV with quantity,name header', () => {
    const csv = `quantity,name
4,Lightning Bolt
2,Counterspell
1,Sol Ring`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(4);
    expect(main['counterspell'].quantity).toBe(2);
    expect(main['sol ring'].quantity).toBe(1);
  });

  it('parses CSV with card,count header', () => {
    const csv = `card,count
Lightning Bolt,4
Counterspell,2`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  it('parses CSV with section/board column', () => {
    const csv = `name,quantity,section
Lightning Bolt,4,mainboard
Fatal Push,2,sideboard`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    const side = mapToObj(result.sideboard);
    expect(main['lightning bolt'].quantity).toBe(4);
    expect(side['fatal push'].quantity).toBe(2);
  });

  it('parses CSV with "sb" section value', () => {
    const csv = `name,quantity,board
Lightning Bolt,4,main
Fatal Push,2,sb`;
    const result = parse(csv);
    expect(mapToObj(result.sideboard)['fatal push'].quantity).toBe(2);
  });

  it('returns null for CSV without name column', () => {
    const csv = `quantity,foo
4,bar`;
    // Falls through to text parsing
    const result = parse(csv);
    // Should still parse something (falls back to text parsing)
    expect(result).toBeDefined();
  });

  it('handles CSV with quoted values', () => {
    const csv = `quantity,name
4,"Lightning Bolt"
2,"Sol Ring"`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  it('parses quoted CSV names that contain commas without corruption (H4)', () => {
    const csv = `quantity,name
1,"Atraxa, Praetors' Voice"
4,Lightning Bolt`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    expect(main["atraxa, praetors' voice"]).toBeTruthy();
    expect(main["atraxa, praetors' voice"].quantity).toBe(1);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  it('keeps commas inside a quoted CSV field (H4)', () => {
    const csv = `quantity,name
2,"Borrowing 100,000 Arrows"`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    expect(main['borrowing 100,000 arrows']).toBeTruthy();
    expect(main['borrowing 100,000 arrows'].quantity).toBe(2);
  });

  it('unescapes doubled quotes inside a quoted CSV field', () => {
    const csv = `quantity,name\n1,"""Ach! Hans, Run!"""`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    expect(main['"ach! hans, run!"']).toBeTruthy();
  });

  it('degrades gracefully on an unbalanced quote instead of swallowing the row', () => {
    // A stray opening quote must not consume the remaining columns.
    const csv = `name,quantity\n"Lightning Bolt,4`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt']).toBeTruthy();
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  it('aggregates duplicate card names in CSV', () => {
    const csv = `name,quantity
Lightning Bolt,2
Lightning Bolt,2`;
    const result = parse(csv);
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  // ── Comment lines ────────────────────────────────────────────────

  it('ignores // comment lines', () => {
    const text = `// This is a comment
4 Lightning Bolt
// Another comment
2 Counterspell`;
    const result = parse(text);
    const main = mapToObj(result.mainboard);
    expect(Object.keys(main)).toHaveLength(2);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  it('ignores # comment lines', () => {
    const text = `# Header
4 Lightning Bolt`;
    const result = parse(text);
    expect(result.mainboard.size).toBe(1);
  });

  // ── Sideboard detection ──────────────────────────────────────────

  it('splits sideboard via "Sideboard" header', () => {
    const text = `4 Lightning Bolt
2 Counterspell

Sideboard
3 Fatal Push
1 Negate`;
    const result = parse(text);
    const main = mapToObj(result.mainboard);
    const side = mapToObj(result.sideboard);
    expect(main['lightning bolt'].quantity).toBe(4);
    expect(side['fatal push'].quantity).toBe(3);
    expect(side['negate'].quantity).toBe(1);
  });

  it('splits sideboard via "Sideboard:" header (with colon)', () => {
    const text = `4 Lightning Bolt
Sideboard:
3 Fatal Push`;
    const result = parse(text);
    expect(mapToObj(result.sideboard)['fatal push'].quantity).toBe(3);
  });

  it('splits sideboard via "SB" header', () => {
    const text = `4 Lightning Bolt
SB
3 Fatal Push`;
    const result = parse(text);
    expect(mapToObj(result.sideboard)['fatal push'].quantity).toBe(3);
  });

  it('splits sideboard via blank line (implicit)', () => {
    const text = `4 Lightning Bolt
2 Counterspell

3 Fatal Push
1 Negate`;
    const result = parse(text);
    const main = mapToObj(result.mainboard);
    const side = mapToObj(result.sideboard);
    expect(Object.keys(main)).toHaveLength(2);
    expect(Object.keys(side)).toHaveLength(2);
  });

  it('handles SB: prefix on individual lines', () => {
    const text = `4 Lightning Bolt
SB: 3 Fatal Push
2 Counterspell`;
    const result = parse(text);
    const main = mapToObj(result.mainboard);
    const side = mapToObj(result.sideboard);
    expect(main['lightning bolt'].quantity).toBe(4);
    expect(main['counterspell'].quantity).toBe(2);
    expect(side['fatal push'].quantity).toBe(3);
  });

  // ── Mainboard header ────────────────────────────────────────────

  it('handles "Mainboard" header', () => {
    const text = `Mainboard
4 Lightning Bolt
Sideboard
3 Fatal Push`;
    const result = parse(text);
    expect(mapToObj(result.mainboard)['lightning bolt'].quantity).toBe(4);
    expect(mapToObj(result.sideboard)['fatal push'].quantity).toBe(3);
  });

  it('handles "Deck" header as mainboard', () => {
    const text = `Deck
4 Lightning Bolt`;
    const result = parse(text);
    expect(mapToObj(result.mainboard)['lightning bolt'].quantity).toBe(4);
  });

  // ── Commander detection ──────────────────────────────────────────

  it('detects commanders from "Commander" section header', () => {
    const text = `Commander
1 Atraxa, Praetors' Voice

4 Lightning Bolt
2 Counterspell`;
    const result = parse(text);
    expect(result.commanders).toEqual(["Atraxa, Praetors' Voice"]);
    // Commander cards also appear in mainboard
    const main = mapToObj(result.mainboard);
    expect(main["atraxa, praetors' voice"].quantity).toBe(1);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  it('detects commanders from "Command Zone" header', () => {
    const text = `Command Zone
1 Kenrith, the Returned King

Deck
4 Sol Ring`;
    const result = parse(text);
    expect(result.commanders).toContain('Kenrith, the Returned King');
  });

  it('detects partner commanders', () => {
    const text = `Commander
1 Thrasios, Triton Hero
1 Vial Smasher the Fierce

4 Lightning Bolt`;
    const result = parse(text);
    expect(result.commanders).toHaveLength(2);
    expect(result.commanders).toContain('Thrasios, Triton Hero');
    expect(result.commanders).toContain('Vial Smasher the Fierce');
  });

  it('keeps blank-separated Commander deck groups in the mainboard', () => {
    const result = parse(`Commander
1 Atraxa, Praetors' Voice

1 Sol Ring


1 Counterspell

2 Forest`);
    expect([...result.mainboard.keys()]).toEqual([
      'sol ring', 'counterspell', 'forest', "atraxa, praetors' voice",
    ]);
    expect(result.sideboard.size).toBe(0);
    expect(result.commanders).toEqual(["Atraxa, Praetors' Voice"]);
  });

  it('recognizes a Commander header after blank-separated mainboard groups', () => {
    const result = parse(`1 Sol Ring

1 Counterspell

Command Zone
1 Kenrith, the Returned King`);
    expect(result.mainboard.size).toBe(3);
    expect(result.sideboard.size).toBe(0);
    expect(result.commanders).toEqual(['Kenrith, the Returned King']);
  });

  it('still honors explicit sideboards and SB: lines in a Commander deck', () => {
    const result = parse(`Commander
1 Atraxa, Praetors' Voice

1 Sol Ring

1 Counterspell
SB: 1 Negate

Sideboard
2 Fatal Push

1 Dispel`);
    expect(result.mainboard.size).toBe(3);
    expect([...result.sideboard.keys()]).toEqual(['fatal push', 'dispel', 'negate']);
    expect(result.sideboard.get('fatal push').quantity).toBe(2);
  });

  it('detects inline (Commander) tag (Deckcheck format)', () => {
    const text = `1 Atraxa, Praetors' Voice (Commander)
4 Lightning Bolt
2 Counterspell`;
    const result = parse(text);
    expect(result.commanders).toEqual(["Atraxa, Praetors' Voice"]);
    const main = mapToObj(result.mainboard);
    expect(main["atraxa, praetors' voice"].quantity).toBe(1);
  });

  it('prefers section-header commanders over inline tags', () => {
    const text = `Commander
1 Kenrith, the Returned King

1 Some Card (Commander)
4 Lightning Bolt`;
    const result = parse(text);
    // Section header takes precedence, inline commander not added
    expect(result.commanders).toEqual(['Kenrith, the Returned King']);
  });

  // ── Name normalization ───────────────────────────────────────────

  it('normalizes fancy apostrophes', () => {
    const result = parse('1 Atraxa, Praetors\u2019 Voice');
    const main = mapToObj(result.mainboard);
    expect(main["atraxa, praetors' voice"]).toBeDefined();
  });

  it('normalizes extra whitespace', () => {
    const result = parse('4  Lightning   Bolt');
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].displayName).toBe('Lightning Bolt');
  });

  // ── Duplicate aggregation ────────────────────────────────────────

  it('aggregates duplicate card entries', () => {
    const text = `2 Lightning Bolt
2 Lightning Bolt`;
    const result = parse(text);
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(4);
  });

  // ── Multi-section full deck ──────────────────────────────────────

  it('parses a full EDH deck with commander, mainboard, sideboard', () => {
    const text = `Commander
1 Atraxa, Praetors' Voice

Deck
4 Sol Ring
4 Lightning Bolt
2 Counterspell

Sideboard
3 Fatal Push
1 Negate`;
    const result = parse(text);
    expect(result.commanders).toEqual(["Atraxa, Praetors' Voice"]);
    const main = mapToObj(result.mainboard);
    const side = mapToObj(result.sideboard);
    expect(Object.keys(main)).toHaveLength(4); // Atraxa + 3 cards
    expect(Object.keys(side)).toHaveLength(2);
  });

  // ── Windows line endings ─────────────────────────────────────────

  it('handles Windows \\r\\n line endings', () => {
    const text = '4 Lightning Bolt\r\n2 Counterspell\r\n\r\n3 Fatal Push';
    const result = parse(text);
    const main = mapToObj(result.mainboard);
    const side = mapToObj(result.sideboard);
    expect(main['lightning bolt'].quantity).toBe(4);
    expect(side['fatal push'].quantity).toBe(3);
  });

  // ── Mixed formats ────────────────────────────────────────────────

  it('handles mixed quantity formats in same list', () => {
    const text = `4 Lightning Bolt
2x Counterspell
Sol Ring
3 Fatal Push (MH2) 45`;
    const result = parse(text);
    expect(result.mainboard.get('lightning bolt').quantity).toBe(4);
    expect(result.mainboard.get('counterspell').quantity).toBe(2);
    expect(result.mainboard.get('sol ring').quantity).toBe(1);
    // Fatal Push with bare collector number gets composite key
    const fatalPush = result.mainboard.get('fatal push|mh2|45|nonfoil');
    expect(fatalPush).toBeDefined();
    expect(fatalPush.quantity).toBe(3);
    expect(fatalPush.setCode).toBe('MH2');
    expect(fatalPush.collectorNumber).toBe('45');
  });

  // ── Edge cases ───────────────────────────────────────────────────

  it('handles trailing/leading whitespace on lines', () => {
    const text = `  4 Lightning Bolt
  2 Counterspell  `;
    const result = parse(text);
    expect(result.mainboard.size).toBe(2);
  });

  it('handles single-card deck', () => {
    const result = parse('1 Sol Ring');
    expect(result.mainboard.size).toBe(1);
  });

  it('SB: prefix in sideboard section merges to sideboard', () => {
    const text = `4 Lightning Bolt

SB: 2 Fatal Push
3 Negate`;
    const result = parse(text);
    const side = mapToObj(result.sideboard);
    expect(side['fatal push'].quantity).toBe(2);
    expect(side['negate'].quantity).toBe(3);
  });

  it('maps are case-insensitive but preserve display name', () => {
    const text = `2 lightning bolt
2 Lightning Bolt`;
    const result = parse(text);
    const main = mapToObj(result.mainboard);
    expect(main['lightning bolt'].quantity).toBe(4);
    // Display name should be from one of the entries
    expect(main['lightning bolt'].displayName).toBeDefined();
  });
});

describe('printing and export completeness', () => {
  it('recognizes a plain F finish marker without losing exact printing metadata', () => {
    const parsed = parse("1 Sigarda's Aid (sld) [731] F\n1 Rhystic Study (j18) [7] F\n2 Sol Ring (C21) 263 F");
    expect([...parsed.mainboard.values()]).toEqual([
      expect.objectContaining({ displayName: "Sigarda's Aid", quantity: 1, setCode: 'sld', collectorNumber: '731', isFoil: true }),
      expect.objectContaining({ displayName: 'Rhystic Study', quantity: 1, setCode: 'j18', collectorNumber: '7', isFoil: true }),
      expect.objectContaining({ displayName: 'Sol Ring', quantity: 2, setCode: 'C21', collectorNumber: '263', isFoil: true }),
    ]);
    expect([...parse('1 F').mainboard.values()][0].displayName).toBe('F');
  });

  it('keeps equal collector numbers across sets and finishes separate', () => {
    const parsed = parse('2 Sol Ring (c21) [263]\n3 Sol Ring (ltc) [263]\n4 Sol Ring (ltc) [263] *F*');
    expect(parsed.mainboard.size).toBe(3);
    expect([...parsed.mainboard.values()].map(entry => entry.quantity)).toEqual([2, 3, 4]);
    expect(parsed.mainboard.get('sol ring|ltc|263|foil')).toMatchObject({ quantity: 4, isFoil: true });
  });

  it('normalizes set and collector casing without changing displayed metadata', () => {
    const parsed = parse('1 Mother of Runes (PLST) [DDO-20]\n2 Mother of Runes (plst) [ddo-20]');
    expect(parsed.mainboard.size).toBe(1);
    expect([...parsed.mainboard.values()][0]).toMatchObject({ quantity: 3, setCode: 'PLST', collectorNumber: 'DDO-20' });
  });

  it('preserves partial set and foil metadata as distinct rows', () => {
    const parsed = parse('1 Sol Ring\n2 Sol Ring (c21)\n3 Sol Ring *F*');
    expect(parsed.mainboard.size).toBe(3);
    expect([...parsed.mainboard.values()].map(entry => entry.quantity)).toEqual([1, 2, 3]);
  });

  it('retains metadata for uppercase X quantity markers', () => {
    expect([...parse('2X Sol Ring (C21) [263] *F*').mainboard.values()][0])
      .toMatchObject({ displayName: 'Sol Ring', quantity: 2, setCode: 'C21', collectorNumber: '263', isFoil: true });
  });

  it('imports CSV printing metadata, command zone and sideboard', () => {
    const parsed = parse('quantity,card name,edition code,collector number,modifier,category\n1,Sheoldred,mom,125,Foil,Commander\n2,Sol Ring,c21,263,Normal,\n3,Sol Ring,ltc,263,Foil,Sideboard');
    expect(parsed.commanders).toEqual(['Sheoldred']);
    expect(parsed.mainboard.get('sheoldred|mom|125|foil')).toMatchObject({ quantity: 1, isFoil: true });
    expect(parsed.sideboard.get('sol ring|ltc|263|foil')).toMatchObject({ quantity: 3, setCode: 'ltc' });
  });

  it('skips invalid explicit copy counts instead of inventing one copy', () => {
    expect(parse('0 Sol Ring\n9007199254740992 Island').mainboard.size).toBe(0);
    const parsed = parse('quantity,name\n0,Sol Ring\n-2,Island\n1.5,Mountain\nabc,Swamp\n2,Plains');
    expect([...parsed.mainboard.values()]).toEqual([
      expect.objectContaining({ displayName: 'Plains', quantity: 2 }),
    ]);
  });
});

describe('exact printing annotations', () => {
  const first = 'ffff0000-0000-4000-a000-000000000001';
  const second = 'ffff0000-0000-4000-a000-000000000002';
  const line = '1 Sol Ring (c21) [263] *F* [Ramp]';
  it('rewrites one exact copy and its comment, retaining nearby notes, finish and line endings', () => {
    const text = [line, `# [scryfall:${first}]`, '# my own note', line, `# [scryfall:${second}]`].join('\r\n');
    const copies = [...parse(text).mainboard.values()];
    expect(copies.map(card => card.printingId)).toEqual([first, second]);
    const rewritten = rewriteDeckPrinting(text, printCardKey(copies[0]), { setCode: 'c21', collectorNumber: '263', printingId: second });
    expect(rewritten).toBe(text.replace(first, second));
    expect([...parse(rewritten).mainboard.values()]).toMatchObject([{ printingId: second, quantity: 2, isFoil: true }]);
  });
  it('reads and updates the printing ID in Archidekt CSV without touching other columns', () => {
    const text = `Quantity,Name,Set Code,Collector Number,Notes,scryfall ID\r\n1,Sol Ring,c21,263,"A, B",${first}`;
    const [card] = parse(text).mainboard.values();
    expect(card.printingId).toBe(first);
    expect(rewriteDeckPrinting(text, printCardKey(card), { setCode: 'c21', collectorNumber: '263', printingId: second }))
      .toBe(text.replace(first, second));
  });
});
