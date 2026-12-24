// Finds cards whose white rules text is drawn unusually thin, such as the light lettering
// on see-through dark boxes of borderless cards. Those strokes print faint first.
// Every size below is in pixels of Scryfall's "normal" picture, 488 pixels wide.
const PICTURE_WIDTH = 488;
const MIN_LETTERS = 60, MAX_LETTERS = 1500, MIN_LETTER_PIXELS = 1030;
/** Most white rules text measures 2 to 2.5 pixels. Kratos, Stoic Father (SLD 2213) measures 1.7. */
export const THIN_STROKE = 1.8;

/** Lightest or darkest value within `radius` pixels, across and then down. */
function windowed(values, width, height, radius, pick) {
  const across = new Float32Array(values.length), result = new Float32Array(values.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let best = values[y * width + x];
    for (let i = Math.max(0, x - radius), end = Math.min(width - 1, x + radius); i <= end; i++) best = pick(best, values[y * width + i]);
    across[y * width + x] = best;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let best = across[y * width + x];
    for (let i = Math.max(0, y - radius), end = Math.min(height - 1, y + radius); i <= end; i++) best = pick(best, across[i * width + x]);
    result[y * width + x] = best;
  }
  return result;
}

function connectedShapes(mask, width, height) {
  const shapes = [], seen = new Uint8Array(mask.length), waiting = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const shape = { left: width, right: 0, top: height, bottom: 0, pixels: [] };
    shapes.push(shape); seen[start] = 1; waiting.push(start);
    while (waiting.length) {
      const i = waiting.pop(), x = i % width, y = (i - x) / width;
      shape.left = Math.min(shape.left, x); shape.right = Math.max(shape.right, x);
      shape.top = Math.min(shape.top, y); shape.bottom = Math.max(shape.bottom, y);
      shape.pixels.push(i);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx;
          if (mask[next] && !seen[next]) { seen[next] = 1; waiting.push(next); }
        }
      }
    }
  }
  return shapes;
}

/** Average stroke width of the white rules text, or null when the card has none. */
export function whiteTextStroke({ data, width, height }) {
  const top = Math.round(.6 * height), rows = Math.round(.9 * height) - top;
  const luma = new Float32Array(rows * width), white = new Float32Array(rows * width);
  for (let i = 0, p = top * width * 4; i < luma.length; i++, p += 4) {
    luma[i] = .299 * data[p] + .587 * data[p + 1] + .114 * data[p + 2];
    white[i] = Math.min(data[p], data[p + 1], data[p + 2]);
  }
  // Removing every stroke narrower than the window leaves the tone the text is printed on.
  const ground = windowed(windowed(luma, width, rows, 4, Math.min), width, rows, 4, Math.max);
  const mask = luma.map((value, i) => value - ground[i] > 50 && white[i] > 140 && ground[i] < 150 ? 1 : 0);
  const letters = connectedShapes(mask, width, rows).filter(shape => {
    shape.height = shape.bottom - shape.top + 1;
    return shape.height >= 6 && shape.height <= 23 && shape.right - shape.left < 39 && shape.pixels.some(i => white[i] > 200);
  });
  if (letters.length < MIN_LETTERS || letters.length > MAX_LETTERS) return null;
  // Letters stand in a line. Sparks and highlights in artwork do not.
  const text = letters.filter(letter => letters.filter(other => Math.abs(letter.bottom - other.bottom) <= 1
    && other.left < letter.right + 40 && other.right > letter.left - 40
    && other.height < letter.height * 2 && other.height > letter.height / 2).length >= 6);
  const inked = text.flatMap(letter => letter.pixels.map(i => luma[i]));
  if (text.length < MIN_LETTERS || inked.length < MIN_LETTER_PIXELS) return null;
  const peak = inked.sort((a, b) => a - b)[Math.floor(inked.length * .95)];
  // The share of each pixel that a stroke covers. Area divided by outline gives the width even when edges are soft.
  const cover = new Float32Array(luma.length);
  for (const letter of text) {
    for (let y = Math.max(0, letter.top - 1); y <= Math.min(rows - 1, letter.bottom + 1); y++) {
      for (let x = Math.max(0, letter.left - 1); x <= Math.min(width - 1, letter.right + 1); x++) {
        const i = y * width + x;
        if (ground[i] < peak) cover[i] = Math.min(1, (luma[i] - ground[i]) / (peak - ground[i]));
      }
    }
  }
  let area = 0, outline = 0;
  for (let i = 0; i < cover.length; i++) {
    area += cover[i];
    if (i % width) outline += Math.abs(cover[i] - cover[i - 1]);
    if (i >= width) outline += Math.abs(cover[i] - cover[i - width]);
  }
  return 2.55 * area / outline;
}

function loadPicture(url, signal) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous'; // Scryfall allows reading its pictures.
    const stop = () => { image.src = ''; reject(signal.reason); };
    signal.addEventListener('abort', stop, { once: true });
    image.onload = () => { signal.removeEventListener('abort', stop); resolve(image); };
    image.onerror = () => { signal.removeEventListener('abort', stop); reject(new Error('Picture could not load')); };
    image.src = url;
  });
}

const measured = new Map();

/** Check one card picture. An unreadable picture is never reported as a problem. */
export async function hasThinWhiteText(url, signal) {
  if (measured.has(url)) return measured.get(url);
  try {
    const image = await loadPicture(url, signal);
    const canvas = document.createElement('canvas');
    canvas.width = PICTURE_WIDTH;
    canvas.height = Math.round(PICTURE_WIDTH * image.naturalHeight / image.naturalWidth);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const stroke = whiteTextStroke(context.getImageData(0, 0, canvas.width, canvas.height));
    const thin = stroke !== null && stroke <= THIN_STROKE;
    measured.set(url, thin);
    return thin;
  } catch { return false; }
}
