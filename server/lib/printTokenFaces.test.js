import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { printCardKey } from '../../src/lib/printSelection.js';
import { addPrintTokens } from '../../src/lib/printTokenSelection.js';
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
const treasure = { ...token, id: 'c3333333-3333-4333-8333-333333333333', name: 'Treasure', collector_number: '3',
  type_line: 'Token Artifact — Treasure', image_uris: { png: back } };
const vampire = { ...treasure, id: 'd4444444-4444-4444-8444-444444444444', name: 'Vampire', collector_number: '4',
  type_line: 'Token Creature — Vampire', image_uris: { png: 'https://cards.scryfall.io/vampire.png' } };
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
  vi.unstubAllEnvs();
  await rm(work, { recursive: true, force: true });
});

function tokenBack(printing, quantity = 1) {
  return { selectionKey: printCardKey(printing), scryfallId: printing.id, quantity };
}

function review(printing, tokenSides, selection = printing, tokenBacks, quantity = 2) {
  const { name, set: setCode, collector_number: collectorNumber } = selection;
  return buildPrintPlan(1, null, { cardText: `${quantity} ${name} (${setCode}) [${collectorNumber}]`, printingOverrides: [{
    selectionKey: printCardKey({ name, setCode, collectorNumber }), scryfallId: printing.id,
    ...(tokenSides === undefined ? {} : { tokenSides }),
    ...(tokenBacks === undefined ? {} : { tokenBacks }),
  }] });
}

it('reviews, freezes and recovers both printed faces of an originally single-sided token', async () => {
  const ordinary = await review(token, 'front');
  const plan = await review(token, 'both');
  // v2.73.0 already sent this exact plan in recoverable creation requests.
  expect(plan.planHash).toBe('b790c6bf3c4a25cf2bdeca1a78f507919d775dde46d503c55f7309f5759dd329');
  expect(plan.planHash).not.toBe(ordinary.planHash);
  expect(plan).toMatchObject({ readyToGenerate: true, totalCopies: 2, ordinaryCopies: 0, doubleFacedCopies: 2 });
  expect(plan.resolvedCards[0]).toMatchObject({ isPaperToken: true, isDFC: true, faceNames: ['Soldier', 'Soldier'],
    imageUrls: { front, back: front }, faces: [{ face: 'front', status: 'ready' }, { face: 'back', status: 'ready' }] });

  vi.stubEnv('IMAGE_CACHE_DIR', join(work, 'cache'));
  vi.resetModules();
  (await import('./imageCache.js')).initImageCache();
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

it.each([0, 251, 1.5, '2'])('rejects an invalid front-only copy count of %s before lookup', async frontOnlyQuantity => {
  await expect(buildPrintPlan(1, null, { cardText: '1 Angel // Demon (tset) [2]',
    printingOverrides: [{ ...tokenBack(paired), tokenSides: 'both', frontOnlyQuantity }] })).rejects.toThrow('Front-only token copies');
  expect(fetchFixture).not.toHaveBeenCalled();
});

it('reviews multiple exact back printings for one front and counts each pair as one physical copy', async () => {
  cards = [token, treasure, vampire];
  const backs = [tokenBack(vampire, 2), tokenBack(treasure)];
  const plan = await review(token, 'front', token, backs, 4);
  expect(plan).toMatchObject({ readyToGenerate: true, totalCopies: 4, ordinaryCopies: 1, doubleFacedCopies: 3 });
  expect(plan.cards.map(card => [card.selectionKey, card.quantity, card.baseQuantity, card.additionalQuantity]))
    .toEqual([[printCardKey(token), 1, 1, 0], [printCardKey(token), 2, 2, 0], [printCardKey(token), 1, 1, 0]]);
  expect(plan.resolvedCards).toMatchObject([
    { quantity: 1, isDFC: true, imageUrls: { front, back }, faces: [
      { face: 'front', name: 'Soldier', identifier: token.id }, { face: 'back', name: 'Treasure', identifier: treasure.id,
        sourceFace: 'front', setCode: 'tset', collectorNumber: '3', status: 'ready' },
    ] },
    { quantity: 2, isDFC: true, imageUrls: { front, back: vampire.image_uris.png }, faces: [
      { face: 'front', identifier: token.id }, { face: 'back', name: 'Vampire', identifier: vampire.id, status: 'ready' },
    ] },
    { quantity: 1, isDFC: false, faces: [{ face: 'front', identifier: token.id }] },
  ]);
  expect((await review(token, 'front', token, [...backs].reverse(), 4)).planHash).toBe(plan.planHash);
  const edited = await review(token, 'front', token, backs, 2);
  expect(edited).toMatchObject({ totalCopies: 2, doubleFacedCopies: 2, resolvedCards: [{ quantity: 1 }, { quantity: 1 }] });
  expect(edited.planHash).not.toBe(plan.planHash);
});

it('uses the matching added quantities for both faces when the same token is already in the list', async () => {
  cards = [token, treasure];
  const plan = await buildPrintPlan(1, null, {
    cardText: '2 Soldier (tset) [1]', additionalCardText: '1 Soldier (tset) [1]',
    printingOverrides: [{ selectionKey: printCardKey(token), scryfallId: token.id, tokenSides: 'front',
      tokenBacks: [tokenBack(treasure)] }],
  });
  expect(plan.resolvedCards).toMatchObject([
    { isDFC: true, quantity: 1, baseQuantity: 0, additionalQuantity: 1 },
    { isDFC: false, quantity: 2, baseQuantity: 2, additionalQuantity: 0 },
  ]);
});

it('keeps existing native backs when other copies of the same printing get custom or front-only faces', async () => {
  cards = [paired, treasure];
  const native = { ...paired, setCode: paired.set, collectorNumber: paired.collector_number, faces: paired.card_faces };
  const other = { ...treasure, setCode: treasure.set, collectorNumber: treasure.collector_number };
  const cardText = '2 Angel // Demon (tset) [2]';
  let added = addPrintTokens('', [], [], [], { pairs: [{ front: native, back: other, quantity: 1 }] });
  const reviewExtras = () => buildPrintPlan(1, null, { cardText, additionalCardText: added.text, printingOverrides: added.printingOverrides });
  const expectedFaces = plan => plan.resolvedCards.map(card => [card.quantity, card.additionalQuantity, ...card.faceNames]);
  expect(expectedFaces(await reviewExtras())).toEqual([[1, 1, 'Angel', 'Treasure'], [2, 0, 'Angel', 'Demon']]);
  added = addPrintTokens(added.text, [], added.printingOverrides, [], { pairs: [{ front: native, quantity: 2 }], otherText: cardText });
  added = addPrintTokens(added.text, [], added.printingOverrides, [], { pairs: [{ front: native, quantity: 1, nativeBack: true }], otherText: cardText });
  expect(expectedFaces(await reviewExtras())).toEqual([[1, 1, 'Angel', 'Treasure'], [2, 2, 'Angel'], [3, 1, 'Angel', 'Demon']]);
});

it('keeps genuine backs for remaining copies after replacing some with another token face', async () => {
  cards = [paired, vampire];
  const plan = await review(paired, 'both', paired, [tokenBack(vampire)]);
  expect(plan.resolvedCards).toMatchObject([
    { isDFC: true, quantity: 1, faces: [{ name: 'Angel' }, { name: 'Vampire', identifier: vampire.id, sourceFace: 'front' }] },
    { isDFC: true, quantity: 1, faces: [{ name: 'Angel' }, { name: 'Demon', identifier: paired.id }] },
  ]);
  expect(plan.resolvedCards[1].faces[1]).not.toHaveProperty('sourceFace');
});

it('uses the provider front of an exact two-faced printing selected as a custom back', async () => {
  const plan = await review(token, 'front', token, [tokenBack(paired)], 1);
  expect(plan.resolvedCards[0]).toMatchObject({ isDFC: true, imageUrls: { front, back: front },
    faces: [{ name: 'Soldier' }, { name: 'Angel', identifier: paired.id, sourceFace: 'front' }] });
});

it('rejects another art printing of the same token as a custom back', async () => {
  const oracle_id = '11111111-1111-4111-8111-111111111111';
  const otherSoldier = { ...token, id: treasure.id, collector_number: '3', oracle_id };
  cards = [{ ...token, oracle_id }, otherSoldier];
  await expect(review(token, 'front', token, [tokenBack(otherSoldier)])).rejects.toThrow('Choose a different token');
});

it('blocks a missing selected back rather than replacing it with the front', async () => {
  const plan = await review(token, 'front', token, [tokenBack(treasure)]);
  expect(plan).toMatchObject({ readyToGenerate: false, totalCopies: 2, ordinaryCopies: 1, doubleFacedCopies: 1,
    missingArtwork: [{ face: 'back', name: 'treasure', reason: expect.stringContaining('selected treasure back (TSET #3)') }] });
  expect(plan.resolvedCards[0].faces[1]).toMatchObject({ identifier: treasure.id, status: 'missing' });
});

it.each([
  { type_line: 'Artifact — Treasure' }, { games: ['arena'] }, { lang: 'fr' }, { collector_number: '49' },
])('rejects a selected back that is not the exact English paper token (%j)', async change => {
  cards = [token, { ...treasure, ...change }];
  await expect(review(token, 'front', token, [tokenBack(treasure)])).rejects.toThrow('exact English paper token printing for the back');
});

it('requires the exact front locator on a custom pair in an ordinary print list', async () => {
  cards = [{ ...token, set: 'different', collector_number: '99' }, treasure];
  await expect(review(token, 'front', token, [tokenBack(treasure)])).rejects.toThrow('exact English paper token printing for Soldier');
});

it.each([
  [[tokenBack(token)], 'different token'],
  [[tokenBack(treasure), tokenBack(treasure)], 'duplicate token back'],
  [[tokenBack(treasure, 0)], 'positive whole copy count'],
  [[tokenBack(treasure, 250), tokenBack(vampire)], 'up to 250 custom token backs'],
  [[{ ...tokenBack(treasure), selectionKey: '["treasure","","3"]' }], 'exact name, set and collector number'],
])('rejects invalid paired overrides before querying Scryfall (%j)', async (backs, message) => {
  await expect(review(token, 'front', token, backs)).rejects.toThrow(message);
  expect(fetchFixture).not.toHaveBeenCalled();
});
