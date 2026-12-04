import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { printCardKey } from '../../src/lib/printSelection.js';
import { prepareFrozenPrintImages, preparePrintImages } from './printQueueImages.js';
import { buildPrintPlan, sha256 } from './printQueuePlan.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const front = 'https://cards.scryfall.io/front.png';
const back = 'https://cards.scryfall.io/back.png';
const token = { id: 'a1111111-1111-4111-8111-111111111111', name: 'Soldier', set: 'tset', collector_number: '1',
  layout: 'token', type_line: 'Token Creature — Soldier', lang: 'en', games: ['paper'], image_uris: { png: front } };
const paired = { ...token, id: 'b2222222-2222-4222-8222-222222222222', name: 'Angel // Demon', collector_number: '2',
  layout: 'double_faced_token', type_line: 'Token Creature — Angel // Token Creature — Demon', image_uris: undefined,
  card_faces: [{ name: 'Angel', image_uris: { png: front } }, { name: 'Demon', image_uris: { png: back } }] };
let cards, fetchFixture, work;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'clc-token-faces-'));
  cards = [token, paired];
  fetchFixture = vi.fn(async (url, options) => {
    if (url === 'https://api.scryfall.com/cards/collection') {
      const identifiers = JSON.parse(options.body).identifiers;
      return Response.json({ data: cards.filter(card => identifiers.some(identifier => identifier.id === card.id)) });
    }
    if (url === front || url === back) return new Response(PNG, { headers: { 'Content-Type': 'image/png' } });
    throw new Error(`Unexpected fixture URL: ${url}`);
  });
  vi.stubGlobal('fetch', fetchFixture);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(work, { recursive: true, force: true });
});

function review(printing, tokenSides, selection = printing) {
  const { name, set: setCode, collector_number: collectorNumber } = selection;
  return buildPrintPlan(1, null, { cardText: `2 ${name} (${setCode}) [${collectorNumber}]`, printingOverrides: [{
    selectionKey: printCardKey({ name, setCode, collectorNumber }), scryfallId: printing.id,
    ...(tokenSides === undefined ? {} : { tokenSides }),
  }] });
}

it('reviews, freezes and recovers both printed faces of an originally single-sided token', async () => {
  const ordinary = await review(token, 'front');
  const plan = await review(token, 'both');
  expect(plan.planHash).not.toBe(ordinary.planHash);
  expect(plan).toMatchObject({ readyToGenerate: true, totalCopies: 2, ordinaryCopies: 0, doubleFacedCopies: 2 });
  expect(plan.resolvedCards[0]).toMatchObject({ isPaperToken: true, isDFC: true, faceNames: ['Soldier', 'Soldier'],
    imageUrls: { front, back: front }, faces: [{ face: 'front', status: 'ready' }, { face: 'back', status: 'ready' }] });

  const original = join(work, 'original');
  fetchFixture.mockClear();
  const copies = await preparePrintImages(plan, original);
  expect(fetchFixture.mock.calls.map(([url]) => url)).toEqual([front]);
  expect(await readdir(join(original, 'images'))).toHaveLength(1);
  for (const copy of copies) {
    expect(copy.front).toMatchObject({ face: 'front', identifier: token.id });
    expect(copy.back).toMatchObject({ face: 'back', identifier: token.id, sha256: copy.front.sha256, fileName: copy.front.fileName });
  }
  const manifest_json = JSON.stringify({ jobId: 'original', requesterId: 1, copies, plan });
  await rm(original, { recursive: true });
  fetchFixture.mockClear();
  const recovered = await prepareFrozenPrintImages({ id: 'original', user_id: 1, manifest_json, manifest_sha256: sha256(manifest_json) },
    original, join(work, 'retained'), join(work, 'regenerated'));
  expect(fetchFixture.mock.calls.map(([url]) => url)).toEqual([front]);
  expect(await readFile(recovered[0].back.path)).toEqual(PNG);
  expect(recovered.map(copy => [copy.front.sha256, copy.back.sha256])).toEqual(copies.map(copy => [copy.front.sha256, copy.back.sha256]));
});

it('preserves a paired token’s exact back and supports intentionally printing only its front', async () => {
  const plan = await review(paired, 'both');
  expect(plan.resolvedCards[0]).toMatchObject({ isDFC: true, faceNames: ['Angel', 'Demon'], imageUrls: { front, back } });
  cards = [{ ...paired, card_faces: [paired.card_faces[0], { name: 'Demon' }] }];
  expect(await review(paired, 'both')).toMatchObject({ readyToGenerate: false, missingArtwork: [{ face: 'back' }] });
  const fronts = await review(paired, 'front');
  expect(fronts).toMatchObject({ readyToGenerate: true, ordinaryCopies: 2, doubleFacedCopies: 0 });
  expect(fronts.resolvedCards[0]).toMatchObject({ isDFC: false, faceNames: ['Angel'], imageUrls: { front }, errors: [], faces: [{ face: 'front' }] });
  expect(fronts.resolvedCards[0].imageUrls).not.toHaveProperty('back');
});

it('keeps legacy one- and two-face overrides when no sides were requested', async () => {
  const ordinary = await review(token);
  expect(ordinary.resolvedCards[0]).toMatchObject({ isDFC: false, imageUrls: { front } });
  expect(ordinary.resolvedCards[0]).not.toHaveProperty('isPaperToken');
  expect(ordinary.printingOverrides[0]).not.toHaveProperty('tokenSides');
  expect((await review(paired)).resolvedCards[0]).toMatchObject({ isDFC: true, imageUrls: { front, back } });
});

it('keeps the side preference after choosing another exact printing in a regular print review', async () => {
  const differentPrinting = { ...token, id: paired.id, set: 'tsnc', collector_number: '123' };
  cards = [differentPrinting];
  const plan = await review(differentPrinting, 'both', token);
  expect(plan).toMatchObject({ readyToGenerate: true, doubleFacedCopies: 2 });
  expect(plan.resolvedCards[0]).toMatchObject({ scryfallId: paired.id, setCode: 'tsnc', collectorNumber: '123',
    imageUrls: { front, back: front } });
});

it.each([
  { type_line: 'Creature — Soldier' }, { games: ['arena'] }, { digital: true }, { lang: 'fr' },
])('rejects explicit token sides for an ineligible printing (%j)', async changes => {
  cards = [{ ...token, ...changes }];
  await expect(review(token, 'both')).rejects.toThrow('exact English paper token');
});

it('rejects unknown sides before resolving artwork', async () => {
  await expect(review(token, 'repeat')).rejects.toThrow('must be front or both');
  expect(fetchFixture).not.toHaveBeenCalled();
});
