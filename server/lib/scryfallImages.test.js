import { MAX_IMAGE_BYTES } from './imageValidation.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchCardImageUrls, downloadCardImages, downloadCardImagesWithCache, ImageCompletenessError,
} from './scryfallImages.js';

const cache = vi.hoisted(() => ({
  getCachedImage: vi.fn(), getCachedImageByName: vi.fn(), cacheImage: vi.fn(), cacheImageByName: vi.fn(),
  getCachedReviewedImage: vi.fn(), cacheReviewedImage: vi.fn(),
}));
vi.mock('./imageCache.js', () => cache);

// A real 1x1 PNG keeps invalid/truncated response tests distinct from good bytes.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const image = (body = PNG, type = 'image/png', status = 200) => new Response(body, { status, headers: { 'Content-Type': type } });
const card = (overrides = {}) => ({ displayName: 'Lightning Bolt', quantity: 1, setCode: 'm10', collectorNumber: '146', ...overrides });
const dataCard = (overrides = {}) => ({ name: 'Lightning Bolt', set: 'm10', collector_number: '146', image_uris: { png: 'https://images.test/bolt.png' }, ...overrides });
const resolved = (overrides = {}) => card({ imageUrls: { front: 'https://images.test/front.png' }, isDFC: false, ...overrides });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  for (const getter of [cache.getCachedImage, cache.getCachedImageByName, cache.getCachedReviewedImage]) getter.mockReturnValue(null);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// Attach a rejection handler immediately so fake timers cannot create an unhandled rejection.
async function settle(promise) {
  const settled = promise.then(value => ({ value }), error => ({ error }));
  await vi.runAllTimersAsync();
  return settled;
}
function metadata(data, not_found = []) {
  fetch.mockImplementation(async () => Response.json({ data, not_found }));
}

describe('Scryfall lookup completeness', () => {
  it('resolves selected token variants separately and keeps both faces of a double-sided token', async () => {
    const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const goblin = n => dataCard({ id: id(n), name: 'Goblin', layout: 'token', set: 'tset', collector_number: String(n) });
    const paired = { id: id(3), name: 'Angel // Demon', set: 'phel', collector_number: '1★', layout: 'double_faced_token',
      card_faces: ['Angel', 'Demon'].map(name => ({ name, image_uris: { png: `https://images.test/${name}.png` } })) };
    metadata([goblin(2), paired, goblin(1)]);
    const requests = [goblin(1), goblin(2), paired].map((item, index) => ({ displayName: item.name, quantity: index + 1,
      setCode: item.set, collectorNumber: item.collector_number, requestedScryfallId: item.id }));
    const { value } = await settle(fetchCardImageUrls(requests));
    expect(value.map(({ scryfallId, quantity, isDFC }) => [scryfallId, quantity, isDFC])).toEqual([
      [id(1), 1, false], [id(2), 2, false], [id(3), 3, true],
    ]);
    expect(value[2]).toMatchObject({ faceNames: ['Angel', 'Demon'],
      imageUrls: { front: 'https://images.test/Angel.png', back: 'https://images.test/Demon.png' } });
  });
  it('resolves an explicit selected ID without falling back to the original printing', async () => {
    const requestedScryfallId = 'a1111111-1111-4111-8111-111111111111';
    metadata([dataCard({ id: requestedScryfallId, set: 'lea', collector_number: '161' })]);
    const { value } = await settle(fetchCardImageUrls([card({ requestedScryfallId, selectionKey: 'original-key', baseQuantity: 1 })]));
    expect(JSON.parse(fetch.mock.calls[0][1].body).identifiers).toEqual([{ id: requestedScryfallId }]);
    expect(value[0]).toMatchObject({ selectionKey: 'original-key', baseQuantity: 1, requestedScryfallId, scryfallId: requestedScryfallId, setCode: 'lea', collectorNumber: '161' });
    expect(value[0]).not.toHaveProperty('printingDetails');
    metadata([dataCard({ id: 'b2222222-2222-4222-8222-222222222222' })]);
    const wrongId = await settle(fetchCardImageUrls([card({ requestedScryfallId })]));
    expect(wrongId.error.failures[0].reason).toContain('Selected printing');
    metadata([dataCard({ id: requestedScryfallId, name: 'Giant Growth' })]);
    const wrongCard = await settle(fetchCardImageUrls([card({ requestedScryfallId })]));
    expect(wrongCard.error.failures[0].reason).toContain('does not match');
  });
  it('exposes trusted paper-printing details only when needed for a deck save', async () => {
    const scryfallId = 'a1111111-1111-4111-8111-111111111111';
    metadata([dataCard({ id: scryfallId, set: 'plst', collector_number: 'M10-146', lang: 'en', games: ['paper'] })]);
    const { value } = await settle(fetchCardImageUrls([card({ requestedScryfallId: scryfallId })], { includePrintingDetails: true }));
    expect(value[0].printingDetails).toEqual({ setCode: 'plst', collectorNumber: 'M10-146', paper: true, language: 'en' });
    metadata([dataCard({ id: scryfallId, digital: true, games: ['arena'] })]);
    const { value: digital } = await settle(fetchCardImageUrls([card({ requestedScryfallId: scryfallId })], { includePrintingDetails: true }));
    expect(digital[0].printingDetails.paper).toBe(false);
  });
  it('resolves both faces of a selected ID requested through its back-face alias', async () => {
    const requestedScryfallId = 'a1111111-1111-4111-8111-111111111111';
    metadata([dataCard({ id: requestedScryfallId, name: 'Malakir Rebirth // Malakir Mire', set: 'znr', collector_number: '111', image_uris: undefined,
      card_faces: [{ name: 'Malakir Rebirth', image_uris: { png: 'front.png' } }, { name: 'Malakir Mire', image_uris: { png: 'back.png' } }] })]);
    const { value } = await settle(fetchCardImageUrls([card({ displayName: 'Malakir Mire', requestedScryfallId })]));
    expect(value[0]).toMatchObject({ requestedScryfallId, isDFC: true, imageUrls: { front: 'front.png', back: 'back.png' } });
  });
  it('fails the whole lookup with specific missing printing and copy count', async () => {
    metadata([dataCard()], [{ set: 'lea', collector_number: '999' }]);
    const { error } = await settle(fetchCardImageUrls([card(), card({ setCode: 'lea', collectorNumber: '999', quantity: 3 })]));
    expect(error).toBeInstanceOf(ImageCompletenessError);
    expect(error.failures).toEqual([expect.objectContaining({ setCode: 'lea', collectorNumber: '999', quantity: 3, face: 'card' })]);
    expect(error.message).toContain('3x Lightning Bolt (lea #999)');
  });

  it('rejects a printing whose set/collector identifies a different named card', async () => {
    metadata([dataCard({ name: 'Giant Growth' })]);
    const { error } = await settle(fetchCardImageUrls([card()]));
    expect(error).toBeInstanceOf(ImageCompletenessError);
    expect(error.failures[0]).toMatchObject({ displayName: 'Lightning Bolt', setCode: 'm10', collectorNumber: '146' });
  });

  it('rejects a collector number without a set rather than picking generic art', async () => {
    const { error } = await settle(fetchCardImageUrls([card({ setCode: '' })]));
    expect(error.message).toContain('Collector number requires a set code');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('matches alphanumeric collector numbers case-insensitively while preserving the resolved printing', async () => {
    metadata([dataCard({ name: 'Mother of Runes', set: 'plst', collector_number: 'DDO-20' })]);
    const { value } = await settle(fetchCardImageUrls([card({ displayName: 'Mother of Runes', setCode: 'PLST', collectorNumber: 'ddo-20' })]));
    expect(value[0]).toMatchObject({ displayName: 'Mother of Runes', setCode: 'plst', collectorNumber: 'DDO-20' });
    expect(JSON.parse(fetch.mock.calls[0][1].body).identifiers).toContainEqual({ set: 'plst', collector_number: 'DDO-20' });
  });

  it('rejects more than 1000 aggregated copies before a lookup, including separate printings', async () => {
    const { error } = await settle(fetchCardImageUrls([card({ quantity: 600 }), card({ quantity: 401, collectorNumber: '147' })]));
    expect(error.message).toContain('at most 1000 physical card copies');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('maps generic and exact requests to the same returned card without dropping either', async () => {
    metadata([dataCard()]);
    const { value } = await settle(fetchCardImageUrls([card({ setCode: '', collectorNumber: '', quantity: 2 }), card({ quantity: 3 })]));
    expect(value.map(c => c.quantity)).toEqual([2, 3]);
    expect(value.every(c => c.setCode === 'm10' && c.collectorNumber === '146')).toBe(true);
  });

  it.each([false, true])('resolves each lookup using its own printing in collection response order (reversed: %s)', async reverse => {
    const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const printing = (n, set, collector_number) => dataCard({ id: id(n), set, collector_number, image_uris: { png: `art-${n}` } });
    // UUID-selected, collector-selected, preferred in this set, and preferred globally.
    const variants = [printing(1, 'm10', '146'), printing(2, 'm10', '146'), printing(3, 'm10', '147'), printing(4, 'lea', '161')];
    fetch.mockImplementation(async (_url, options) => {
      const result = JSON.parse(options.body).identifiers.map(query => variants[query.id ? 0 : query.collector_number ? 1 : query.set ? 2 : 3]);
      return Response.json({ data: reverse ? result.reverse() : result });
    });
    const rows = [card({ printingId: id(1), quantity: 2 }), card(), card({ collectorNumber: '' }), card({ setCode: '', collectorNumber: '' })];
    const { value } = await settle(fetchCardImageUrls(rows));
    expect(value.map(row => [row.scryfallId, row.imageUrls.front, row.quantity])).toEqual(variants.map((v, i) => [v.id, v.image_uris.png, rows[i].quantity]));
    expect(value[0].printingId).toBe(id(1));
    expect(value[0]).not.toHaveProperty('requestedScryfallId');
  });

  it('keeps different pinned printings and separately selected rows even when they share a collector number or final artwork', async () => {
    const a = 'a1111111-1111-4111-8111-111111111111';
    const b = 'b2222222-2222-4222-8222-222222222222';
    const chosen = 'c3333333-3333-4333-8333-333333333333';
    metadata([dataCard({ id: b }), dataCard({ id: chosen, set: 'lea' }), dataCard({ id: a })]);
    const rows = [card({ printingId: a }), card({ printingId: b }),
      card({ printingId: a, requestedScryfallId: chosen, selectionKey: 'base', baseQuantity: 1 }),
      card({ printingId: a, requestedScryfallId: chosen, selectionKey: 'extra', additionalQuantity: 2, quantity: 2 })];
    const { value } = await settle(fetchCardImageUrls(rows));
    expect(value.map(c => c.scryfallId)).toEqual([a, b, chosen, chosen]);
    expect(value[2]).toMatchObject({ printingId: a, selectionKey: 'base', baseQuantity: 1, quantity: 1, setCode: 'lea' });
    expect(value[3]).toMatchObject({ printingId: a, selectionKey: 'extra', additionalQuantity: 2, quantity: 2 });
    expect(JSON.parse(fetch.mock.calls[0][1].body).identifiers).toEqual([{ id: a }, { id: b }, { id: chosen }]);
  });

  it.each([{ set: 'lea' }, { collector_number: '147' }, { name: 'Giant Growth' }, { id: 'another-id' }])(
    'rejects mismatched stored printing metadata (%j) without selecting the default', async change => {
      const printingId = 'a1111111-1111-4111-8111-111111111111';
      metadata([dataCard({ id: printingId, ...change })]);
      const { value } = await settle(fetchCardImageUrls([card({ printingId })], { allowIncomplete: true }));
      expect(value[0]).toMatchObject({ printingId, imageUrls: null, lookupFailures: [{ face: 'card', reason: expect.stringMatching(/printing/i) }] });
      expect(JSON.parse(fetch.mock.calls[0][1].body).identifiers).toEqual([{ id: printingId }]);
    });

  it('keeps a missing set-only lookup unresolved when the exact printing succeeds', async () => {
    fetch.mockImplementation(async (_url, options) => {
      const { identifiers } = JSON.parse(options.body);
      return Response.json({ data: identifiers.filter(q => q.collector_number).map(() => dataCard()), not_found: identifiers.filter(q => !q.collector_number) });
    });
    const { value } = await settle(fetchCardImageUrls([card({ collectorNumber: '' }), card()], { allowIncomplete: true }));
    expect(value[0]).toMatchObject({ imageUrls: null, lookupFailures: [{ reason: expect.stringContaining('not found') }] });
    expect(value[1].imageUrls.front).toBe('https://images.test/bolt.png');
  });

  it('keeps a DFC back alias and a full name attached to their own provider picks when two fronts share the alias', async () => {
    const token = front => dataCard({ name: `${front} // Soldier`, id: front, image_uris: undefined,
      card_faces: [front, 'Soldier'].map(name => ({ name, image_uris: { png: `${front}-${name}` } })) });
    const rows = ['Angel // Soldier', 'Soldier'].map(displayName => card({ displayName, setCode: '', collectorNumber: '' }));
    fetch.mockImplementation(async (_url, options) => Response.json({ data: JSON.parse(options.body).identifiers.map(
      q => token(q.name === 'Soldier' ? 'Knight' : 'Angel')) }));
    const { value } = await settle(fetchCardImageUrls(rows));
    expect(value.map(c => c.imageUrls)).toEqual([
      { front: 'Angel-Angel', back: 'Angel-Soldier' }, { front: 'Knight-Knight', back: 'Knight-Soldier' },
    ]);
  });

  it('does not substitute a name match for a missing specified printing', async () => {
    metadata([dataCard({ set: 'lea', collector_number: '161' })]);
    const { error } = await settle(fetchCardImageUrls([card()]));
    expect(error.failures[0].collectorNumber).toBe('146');
  });

  it('preserves set restrictions without a collector number and normalizes accents', async () => {
    metadata([dataCard({ name: 'Nazgûl', set: 'ltr', collector_number: '100' })]);
    const { value } = await settle(fetchCardImageUrls([card({ displayName: 'Nazgul', setCode: 'LTR', collectorNumber: '' })]));
    expect(JSON.parse(fetch.mock.calls[0][1].body).identifiers).toEqual([{ name: 'Nazgul', set: 'ltr' }]);
    expect(value[0].collectorNumber).toBe('100');
  });

  it('queries full split and front-face DFC names and keeps their distinct face counts', async () => {
    const split = dataCard({ name: 'Who // What // When // Where // Why', set: 'und', collector_number: '75' });
    const dfc = dataCard({ name: 'Malakir Rebirth // Malakir Mire', set: 'znr', collector_number: '111', image_uris: undefined,
      card_faces: [{ name: 'Malakir Rebirth', image_uris: { png: 'front' } }, { name: 'Malakir Mire', image_uris: { png: 'back' } }] });
    fetch.mockImplementation(async (_url, options) => {
      const { identifiers } = JSON.parse(options.body);
      const data = identifiers.flatMap(q => q.name === split.name ? [split] : q.name === 'Malakir Rebirth' ? [dfc] : []);
      return Response.json({ data, not_found: identifiers.filter(q => q.name === dfc.name) });
    });
    const requests = [split.name, dfc.name].map(displayName => card({ displayName, setCode: '', collectorNumber: '' }));
    const { value } = await settle(fetchCardImageUrls(requests));
    expect(fetch.mock.calls.map(([, options]) => JSON.parse(options.body).identifiers.map(i => i.name))).toEqual([
      [split.name, dfc.name], ['Malakir Rebirth'],
    ]);
    expect(value.map(c => c.isDFC)).toEqual([false, true]);
  });

  it('does not turn a missing alias into artwork from a sibling DFC or accept a different back through the front-name fallback', async () => {
    const name = 'Angel // Soldier';
    const dfc = dataCard({ id: 'angel', name, image_uris: undefined,
      card_faces: ['Angel', 'Soldier'].map(faceName => ({ name: faceName, image_uris: { png: faceName } })) });
    fetch.mockImplementation(async (_url, options) => {
      const { identifiers } = JSON.parse(options.body);
      return Response.json({ data: [dfc], not_found: identifiers.filter(q => q.name !== name && q.name !== 'Angel') });
    });
    const requests = [name, 'Soldier', 'Angel // Treasure'].map(displayName => card({ displayName, setCode: '', collectorNumber: '' }));
    const { value } = await settle(fetchCardImageUrls(requests, { allowIncomplete: true }));
    expect(value.map(c => c.imageUrls)).toEqual([{ front: 'Angel', back: 'Soldier' }, null, null]);
    expect(value.slice(1).every(c => c.lookupFailures.length === 1)).toBe(true);
  });

  it('keeps a failed generic batch local to its own rows and blocks strict image generation', async () => {
    fetch.mockImplementation(async (_url, options) => {
      const { identifiers } = JSON.parse(options.body);
      return identifiers[0].name ? new Response('unavailable', { status: 503 }) : Response.json({ data: [dataCard()] });
    });
    const rows = [card(), card({ setCode: '', collectorNumber: '', quantity: 2 })];
    const { value } = await settle(fetchCardImageUrls(rows, { allowIncomplete: true }));
    expect(value[0].lookupFailures).toEqual([]);
    expect(value[1]).toMatchObject({ imageUrls: null, lookupFailures: [{ quantity: 2, reason: expect.stringContaining('503') }] });
    const { error } = await settle(fetchCardImageUrls(rows));
    expect(error).toBeInstanceOf(ImageCompletenessError);
    expect(error.failures).toEqual(value[1].lookupFailures);
  });

  it('reports an absent DFC back URL instead of throwing on missing image_uris', async () => {
    metadata([dataCard({ image_uris: undefined, card_faces: [{ image_uris: { png: 'front' } }, {}] })]);
    const { error } = await settle(fetchCardImageUrls([card({ quantity: 2 })]));
    expect(error.failures).toEqual([expect.objectContaining({ face: 'back', quantity: 2, reason: 'No image URL available' })]);
  });

  it('returns complete and unresolved review rows in order without weakening strict downloads', async () => {
    metadata([dataCard({ layout: 'normal' })]);
    const requested = [card(), card({ collectorNumber: '999', quantity: 2 }), card({ displayName: 'Sol Ring', setCode: '', collectorNumber: '1' })];
    const { value } = await settle(fetchCardImageUrls(requested, { allowIncomplete: true }));
    expect(value.map(item => item.quantity)).toEqual([1, 2, 1]);
    expect(value[0]).toMatchObject({ layout: 'normal', lookupFailures: [] });
    expect(value[1].lookupFailures[0].reason).toContain('not found');
    expect(value[2].lookupFailures[0].reason).toContain('Collector number requires a set');
    expect(JSON.parse(fetch.mock.calls[0][1].body).identifiers).not.toContainEqual({ name: 'Sol Ring' });
  });

  it('preserves actual meld layout and both DFC thumbnail identities for review', async () => {
    metadata([
      dataCard({ name: 'Bruna, the Fading Light', layout: 'meld' }),
      dataCard({ name: 'Malakir Rebirth // Malakir Mire', layout: 'modal_dfc', set: 'znr', collector_number: '111', image_uris: undefined,
        card_faces: [{ name: 'Malakir Rebirth', image_uris: { png: 'front.png', normal: 'front.jpg' } },
          { name: 'Malakir Mire', image_uris: { png: 'back.png', normal: 'back.jpg' } }] }),
    ]);
    const { value } = await settle(fetchCardImageUrls([
      card({ displayName: 'Bruna, the Fading Light' }), card({ displayName: 'Malakir Rebirth', setCode: 'znr', collectorNumber: '111' }),
    ], { allowIncomplete: true }));
    expect(value[0].layout).toBe('meld');
    expect(value[1]).toMatchObject({ isDFC: true, layout: 'modal_dfc', faceNames: ['Malakir Rebirth', 'Malakir Mire'],
      thumbnailUrls: { front: 'front.jpg', back: 'back.jpg' }, imageUrls: { front: 'front.png', back: 'back.png' } });
  });

  const gisela = { name: 'Gisela, the Broken Blade', id: '04506bad-3856-4184-8dda-941ded60f41a', number: '24',
    back: '130c9fd0-22e2-434a-afc9-0890ce7b368c' };
  const bruna = { name: 'Bruna, the Fading Light', id: '6fccdb60-5fce-4a6e-a709-b986f9a4b653', number: '14',
    back: '5353eb15-86a9-42fb-87e6-10d0b2fda365' };
  const brisela = { name: 'Brisela, Voice of Nightmares', id: '7e926e19-553c-470a-afde-358541af5caa', number: '14b',
    back: '0aeebaf5-8c7d-4636-9e82-8c27447861f7' };
  const meldParts = [bruna, brisela, gisela].map(({ name, id }) => ({ name, id, component: id === brisela.id ? 'meld_result' : 'meld_part' }));
  const meldPrinting = (part, changes = {}) => dataCard({ layout: 'meld', name: part.name, id: part.id, set: 'inr',
    collector_number: part.number, games: ['paper'], card_back_id: part.back, all_parts: meldParts,
    image_uris: { png: `https://images.test/${part.number}.png` }, ...changes });
  const meldRequest = (part, quantity = 1) => card({ displayName: part.name, setCode: 'inr', collectorNumber: part.number, quantity });

  it('resolves the same complete INR result for either component and preserves each requested front and quantity', async () => {
    metadata([meldPrinting(gisela), meldPrinting(bruna)]);
    const { value } = await settle(fetchCardImageUrls([meldRequest(bruna), meldRequest(gisela, 2)], { resolveMeld: true }));
    for (const [i, part] of [bruna, gisela].entries()) {
      const path = `front/7/e/${brisela.id}`;
      expect(value[i]).toMatchObject({ isDFC: true, scryfallId: part.id, quantity: i + 1,
        meldBack: { id: brisela.id, resultName: brisela.name, sourceFace: 'meld_result' }, faceNames: [part.name, `${brisela.name} (full meld result)`],
        imageUrls: { front: `https://images.test/${part.number}.png`, back: `https://cards.scryfall.io/png/${path}.png` },
        thumbnailUrls: { back: `https://cards.scryfall.io/normal/${path}.jpg` } });
    }
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('follows the selected treatment’s result even when its component relationship refers to the main printing', async () => {
    const alternateId = 'a1111111-1111-4111-8111-111111111111';
    const alternateResultId = '5a7a212e-e0b6-4f12-a95c-173cae023f93';
    const parts = meldParts.map(part => part.component === 'meld_result' ? { ...part, id: alternateResultId } : part);
    metadata([meldPrinting(gisela, { id: alternateId, card_back_id: undefined, all_parts: parts })]);
    const { value } = await settle(fetchCardImageUrls([{ ...meldRequest(gisela), requestedScryfallId: alternateId }], { resolveMeld: true }));
    expect(value[0]).toMatchObject({ scryfallId: alternateId, meldBack: { id: alternateResultId }, isDFC: true });
  });

  it.each([
    ['combined result', brisela, {}, 'individual front cards'],
    ['missing result', gisela, { all_parts: [meldParts[2]] }, 'could not confirm the meld result'],
    ['malformed result', gisela, { all_parts: [meldParts[2], { ...meldParts[1], id: '../other' }] }, 'could not confirm the meld result'],
    ['self-referential result', gisela, { all_parts: [meldParts[2], { ...meldParts[1], id: gisela.id.toUpperCase() }] }, 'individual front cards'],
    ['result points to the partner front', gisela, { all_parts: [meldParts[0], { ...meldParts[1], id: bruna.id }, meldParts[2]] }, 'could not confirm the meld result'],
    ['digital-only card', gisela, { games: ['arena'] }, 'another paper printing'],
    ['unidentified part', gisela, { all_parts: [meldParts[1]] }, 'could not confirm the meld result'],
    ['ambiguous result', gisela, { all_parts: [...meldParts, { ...meldParts[1], name: 'Other result' }] }, 'could not confirm the meld result'],
  ])('identifies an unusable meld back on the correct row: %s', async (_label, part, changes, message) => {
    metadata([meldPrinting(part, changes)]);
    const { value } = await settle(fetchCardImageUrls([meldRequest(part, 3)], { resolveMeld: true, allowIncomplete: true }));
    expect(value[0]).toMatchObject({ layout: 'meld', isDFC: true, imageUrls: { front: expect.any(String), back: null },
      lookupFailures: [{ face: 'back', displayName: part.name, quantity: 3, reason: expect.stringContaining(message) }] });
    expect(value[0].meldBack).toBeUndefined();
  });

  it('retries transient batch failures and lists every unresolved card if a batch stays unavailable', async () => {
    fetch.mockImplementation(async () => new Response('unavailable', { status: 503 }));
    const { error } = await settle(fetchCardImageUrls([card(), card({ collectorNumber: '147' })]));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(error.failures).toHaveLength(2);
    expect(error.message).toContain('HTTP 503');
  });

  it('aborts Retry-After waits at the review deadline without retrying or starting later batches', async () => {
    fetch.mockImplementation(async () => new Response('busy', { status: 429, headers: { 'Retry-After': '30' } }));
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('Review metadata deadline expired')), 1000);
    const { value } = await settle(fetchCardImageUrls(Array.from({ length: 76 }, (_, n) => card({ collectorNumber: String(n + 1) })), { allowIncomplete: true, signal: controller.signal }));
    expect(fetch).toHaveBeenCalledOnce();
    expect(value).toHaveLength(76);
    expect(value.every(card => card.lookupFailures[0].reason.includes('deadline expired'))).toBe(true);
  });

  it('resolves all cards across batches of at most 75 identifiers', async () => {
    fetch.mockImplementation(async (_url, options) => {
      const { identifiers } = JSON.parse(options.body);
      expect(identifiers.length).toBeLessThanOrEqual(75);
      return new Response(JSON.stringify({ data: identifiers.map(i => dataCard({ collector_number: i.collector_number })) }));
    });
    const { value } = await settle(fetchCardImageUrls(Array.from({ length: 76 }, (_, n) => card({ collectorNumber: String(n + 1) }))));
    expect(value).toHaveLength(76);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('physical image and face completeness', () => {
  it('stops image retries and later faces when the preparing job is canceled', async () => {
    const controller = new AbortController();
    fetch.mockImplementation(async () => {
      controller.abort(new Error('Canceled by owner'));
      return new Response('busy', { status: 429, headers: { 'Retry-After': '30' } });
    });
    const { error } = await settle(downloadCardImagesWithCache([
      resolved({ isDFC: true, imageUrls: { front: 'front.png', back: 'back.png' } }),
    ], undefined, controller.signal));
    expect(error?.message).toBe('Canceled by owner');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('counts both DFC faces per copy, preserves pairs, and downloads each URL once', async () => {
    fetch.mockImplementation(async () => image());
    const progress = vi.fn();
    const { value } = await settle(downloadCardImages([
      resolved({ displayName: 'Front // Back', quantity: 2, isDFC: true, imageUrls: { front: 'https://images.test/front.png', back: 'https://images.test/back.png' } }),
      resolved(),
    ], progress));
    expect(value).toMatchObject({ totalCards: 3, totalImages: 5, downloadedCards: 3, downloadedImages: 5, cachedImages: 3, failures: [] });
    expect(value.images.map(i => i.filename)).toEqual([
      '0001_Front_Back_(m10)_146_1_front.png', '0001_Front_Back_(m10)_146_2_back.png',
      '0002_Front_Back_(m10)_146_1_front.png', '0002_Front_Back_(m10)_146_2_back.png',
      '0003_Lightning_Bolt_(m10)_146.png',
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(5, 3, 5);
  });

  it('applies the copy limit to direct downloads and sorts all 1000 allowed copies correctly', async () => {
    const { error } = await settle(downloadCardImages([resolved({ quantity: 1001 })]));
    expect(error.message).toContain('at most 1000 physical card copies');
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockImplementation(async () => image());
    const { value } = await settle(downloadCardImages([resolved({ quantity: 1000 })]));
    const names = value.images.map(image => image.filename);
    expect(names).toEqual([...names].sort());
    expect(names.at(-1)).toContain('1000_');
  });

  it('rejects an oversized Content-Length without reading or retrying the response body', async () => {
    const pull = vi.fn(), cancel = vi.fn();
    fetch.mockImplementation(async () => new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), {
      headers: { 'Content-Type': 'image/png', 'Content-Length': String(MAX_IMAGE_BYTES + 1) },
    }));
    const { value } = await settle(downloadCardImages([resolved()]));
    expect(value.failures[0].reason).toContain('20 MiB');
    expect(value.images).toEqual([]);
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('bounds chunked image bodies even when the server omits Content-Length', async () => {
    const cancel = vi.fn();
    fetch.mockImplementation(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(MAX_IMAGE_BYTES + 1)); }, cancel,
    }), { headers: { 'Content-Type': 'image/png' } }));
    const { value } = await settle(downloadCardImages([resolved()]));
    expect(value.failures[0].reason).toContain('20 MiB');
    expect(value.images).toEqual([]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('withholds the front image for every copy when a DFC back download fails', async () => {
    fetch.mockImplementation(async url => url.endsWith('front.png') ? image() : image('missing', 'text/plain', 404));
    const { value } = await settle(downloadCardImages([resolved({ quantity: 3, isDFC: true, imageUrls: { front: 'https://images.test/front.png', back: 'https://images.test/back.png' } })]));
    expect(value).toMatchObject({ images: [], totalCards: 3, failedCards: 3, downloadedCards: 0, totalImages: 6, downloadedImages: 3 });
    expect(value.failures).toEqual([expect.objectContaining({ face: 'back', quantity: 3, reason: 'HTTP 404' })]);
  });

  it.each([
    ['HTML with a 200 response', '<html>CDN error</html>', 'text/html'],
    ['HTML mislabeled as PNG', '<html>CDN error</html>', 'image/png'],
    ['truncated PNG', PNG.subarray(0, PNG.length - 5), 'image/png'],
    ['empty image', Buffer.alloc(0), 'image/png'],
    ['empty JPEG marker pair', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg'],
    ['PNG with bad CRC', Buffer.from(PNG).fill(0, PNG.length - 4), 'image/png'],
  ])('rejects %s', async (_description, body, type) => {
    fetch.mockImplementation(async () => image(body, type));
    const { value } = await settle(downloadCardImages([resolved()]));
    expect(value.images).toHaveLength(0);
    expect(value.failedCards).toBe(1);
    expect(value.failures[0].face).toBe('front');
  });

  it('retries network failure then accepts a complete image', async () => {
    fetch.mockRejectedValueOnce(new Error('connection reset')).mockImplementation(async () => image());
    const { value } = await settle(downloadCardImages([resolved()]));
    expect(value.images).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('rejects stale cached error pages and replaces them with valid downloaded images', async () => {
    cache.getCachedImage.mockReturnValue(Buffer.from('<html>old error</html>'));
    fetch.mockImplementation(async () => image());
    const { value } = await settle(downloadCardImagesWithCache([resolved()]));
    expect(value).toMatchObject({ downloadedImages: 1, cachedImages: 0, failures: [] });
    expect(cache.cacheImage).toHaveBeenCalledWith('m10', '146', null, PNG);
  });

  it('uses both valid cached DFC faces with zero requests and consistent image counts', async () => {
    cache.getCachedImage.mockReturnValue(PNG);
    const { value } = await settle(downloadCardImagesWithCache([resolved({ quantity: 2, isDFC: true, imageUrls: { front: 'front', back: 'back' } })]));
    expect(value).toMatchObject({ downloadedImages: 4, cachedImages: 4, downloadedCards: 2, cachedCards: 2, failures: [] });
    expect(fetch).not.toHaveBeenCalled();
    expect(cache.getCachedImage.mock.calls.map(args => args[2])).toEqual([null, 'back']);
  });
  it.each(['requestedScryfallId', 'printingId'])('never substitutes a set/collector cache entry for an explicitly selected printing ID (%s)', async source => {
    cache.getCachedImage.mockReturnValue(PNG);
    fetch.mockImplementation(async () => image());
    const requestedScryfallId = 'a1111111-1111-4111-8111-111111111111';
    const selected = resolved({ [source]: requestedScryfallId, quantity: 2 });
    const { value } = await settle(downloadCardImagesWithCache([resolved(), selected]));
    expect(value).toMatchObject({ totalCards: 3, failures: [], downloadedImages: 3, cachedImages: 2 });
    // The first row's ambiguous persistent hit must not poison the selected ID's
    // session cache either, even when its resolved image URL is identical.
    expect(cache.getCachedImage).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(selected.imageUrls.front);
    expect(cache.cacheImage).not.toHaveBeenCalled();
  });
  it('binds a paired token back to its own front scan and distinguishes native front and back faces', async () => {
    const frontId = 'a1111111-1111-4111-8111-111111111111', backId = 'b2222222-2222-4222-8222-222222222222';
    const url = 'https://cards.scryfall.io/fixture.png';
    const source = (id, face, sourceFace) => ({ identifier: id, face, source: 'scryfall', sourceFace });
    const token = (id, faces) => resolved({ scryfallId: id, quantity: 2, isDFC: faces.length === 2, faces,
      imageUrls: { front: url, back: url } });
    const pair = token(frontId, [source(frontId, 'front'), source(backId, 'back', 'front')]);
    const native = token(backId, [source(backId, 'front'), source(backId, 'back')]);
    const persisted = new Map();
    cache.getCachedReviewedImage.mockImplementation(key => persisted.get(key) ?? null);
    cache.cacheReviewedImage.mockImplementation((key, bytes) => persisted.set(key, bytes));
    cache.getCachedImage.mockReturnValue(PNG);
    fetch.mockImplementation(async () => image());
    const first = await settle(downloadCardImagesWithCache([pair, native]));
    expect(first.value).toMatchObject({ totalImages: 8, cachedImages: 5, failures: [] });
    expect(fetch).toHaveBeenCalledTimes(3);
    const repeat = await settle(downloadCardImagesWithCache([pair, native]));
    expect(repeat.value).toMatchObject({ totalImages: 8, cachedImages: 8, failures: [] });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(cache.getCachedImage).not.toHaveBeenCalled();
    expect([...persisted.keys()].map(key => JSON.parse(key))).toEqual([
      [frontId, 'front', url], [backId, 'front', url], [backId, 'back', url],
    ]);
  });
  it('reuses one complete result image across different fronts and bypasses the old set/collector cache', async () => {
    cache.getCachedImage.mockReturnValue(PNG);
    fetch.mockImplementation(async () => image());
    const id = '7e926e19-553c-470a-afde-358541af5caa';
    const back = `https://cards.scryfall.io/png/front/7/e/${id}.png`;
    const parts = ['04506bad-3856-4184-8dda-941ded60f41a', '6fccdb60-5fce-4a6e-a709-b986f9a4b653'].map((scryfallId, i) =>
      resolved({ layout: 'meld', quantity: i + 1, isDFC: true, scryfallId,
        meldBack: { id, resultName: 'Brisela, Voice of Nightmares', sourceFace: 'meld_result' },
        imageUrls: { front: `https://cards.scryfall.io/part-${i}.png`, back } }));
    const { value } = await settle(downloadCardImagesWithCache(parts));
    expect(value).toMatchObject({ failures: [], downloadedImages: 6, cachedImages: 3 });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([parts[0].imageUrls.front, back, parts[1].imageUrls.front]);
    expect(fetch.mock.calls[1][1].redirect).toBe('error');
    expect(cache.getCachedImage).not.toHaveBeenCalled();
  });
  it('fetches a legacy pending job’s physical half independently of the old printing cache', async () => {
    cache.getCachedImage.mockReturnValue(PNG);
    fetch.mockImplementation(async () => image());
    const id = '130c9fd0-22e2-434a-afc9-0890ce7b368c';
    const back = `https://backs.scryfall.io/png/1/3/${id}.png`;
    const front = 'https://cards.scryfall.io/gisela.png';
    const part = resolved({ layout: 'meld', quantity: 2, isDFC: true, scryfallId: '04506bad-3856-4184-8dda-941ded60f41a',
      meldBack: { id, resultName: 'Brisela, Voice of Nightmares' }, imageUrls: { front, back } });
    const { value } = await settle(downloadCardImagesWithCache([part]));
    expect(value).toMatchObject({ failures: [], downloadedImages: 4, cachedImages: 2 });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([front, back]);
    expect(fetch.mock.calls[1][1].redirect).toBe('error');
    expect(cache.getCachedImage).not.toHaveBeenCalled();
    expect(cache.cacheImage).not.toHaveBeenCalled();
  });
});
