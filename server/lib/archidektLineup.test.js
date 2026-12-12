import { describe, expect, it } from 'vitest';
import { parse } from '../../src/lib/parser.js';
import { reconcileArchidektPrintings } from './archidektLineup.js';
import { formatDeckCardLine } from './deckToText.js';

const cmmId = '11111111-1111-4111-a111-111111111111';
const lccId = '22222222-2222-4222-a222-222222222222';
const alternateId = '33333333-3333-4333-a333-333333333333';
const cmm = id => formatDeckCardLine(1, 'Sol Ring', 'CMM', '396', false, id);
const lcc = id => formatDeckCardLine(1, 'Sol Ring', 'LCC', '313', false, id);

function refresh(local, previous, incoming, preferSourcePrintings = false) {
  const text = reconcileArchidektPrintings(local, incoming, incoming, previous, {
    replaceRoster: false, sourceRosterChanged: false, preferSourcePrintings,
  });
  return [...parse(text).mainboard.values()].map(({ setCode, collectorNumber, printingId, quantity }) =>
    [setCode, collectorNumber, printingId, quantity]);
}

describe('Archidekt snapshots saved before printing IDs', () => {
  it.each([false, true])('keeps the surviving local copy when the source reorders and pins both copies (explicit %s)', explicit => {
    const previous = [cmm(), lcc()].join('\n');
    const incoming = [lcc(lccId), cmm(cmmId)].join('\n');
    expect(refresh(cmm(), previous, incoming, explicit)).toEqual([['CMM', '396', cmmId, 1]]);
  });

  it('keeps local art when unchanged provider art gains an ID during a background refresh', () => {
    for (const local of [lcc(), cmm(alternateId)]) {
      expect(refresh(local, cmm(), cmm(cmmId))).toEqual(refresh(local, cmm(), cmm()));
      expect(refresh(local, cmm(), cmm(cmmId), true)).toEqual([['CMM', '396', cmmId, 1]]);
    }
  });

  it('reserves already pinned copies before assigning the legacy copy at the same locator', () => {
    const previous = [cmm(), cmm(cmmId)].join('\n');
    const incoming = [cmm(cmmId), cmm(alternateId)].join('\n');
    expect(refresh(cmm(), previous, incoming)).toEqual([['CMM', '396', alternateId, 1]]);
    expect(refresh(cmm(cmmId), previous, incoming)).toEqual([['CMM', '396', cmmId, 1]]);
  });
});
