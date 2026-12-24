import { describe, expect, it } from 'vitest';
import { THIN_STROKE, whiteTextStroke } from './thinWhiteText';

const width = 488, height = 680;
/** A card with lines of H shapes whose strokes are `stroke` pixels wide. */
function card({ stroke, ink = 255, paper = 30, lines = 6, perLine = 30, top = 430 }) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const fill = (left, y0, right, y1, value) => {
    for (let y = y0; y < y1; y++) for (let x = left; x < right; x++) data.fill(value, (y * width + x) * 4, (y * width + x) * 4 + 3);
  };
  fill(0, 0, width, height, paper);
  for (let line = 0; line < lines; line++) for (let letter = 0; letter < perLine; letter++) {
    const x = 40 + letter * 13, y = top + line * 22;
    fill(x, y, x + stroke, y + 11, ink);
    fill(x + 5 + stroke, y, x + 5 + 2 * stroke, y + 11, ink);
    fill(x, y + 5, x + 5 + stroke, y + 5 + stroke, ink);
  }
  return { data, width, height };
}

describe('thin white text', () => {
  it('separates thin from ordinary white lettering on a dark box', () => {
    expect(whiteTextStroke(card({ stroke: 1 }))).toBeLessThan(THIN_STROKE);
    expect(whiteTextStroke(card({ stroke: 3 }))).toBeGreaterThan(THIN_STROKE);
  });
  it('does not report the light gaps between dark letters', () => {
    expect(whiteTextStroke(card({ stroke: 1, ink: 20, paper: 235 }))).toBeGreaterThan(THIN_STROKE);
  });
  it.each([
    ['gray text', { stroke: 1, ink: 130 }],
    ['white text on a light box', { stroke: 1, paper: 190 }],
    ['a few words', { stroke: 1, lines: 1 }],
    ['text above the rules box', { stroke: 1, top: 200 }],
    ['a blank card', { lines: 0 }],
  ])('has nothing to report for %s', (_case, options) => expect(whiteTextStroke(card(options))).toBeNull());
});
