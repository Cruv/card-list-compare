import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import crypto from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { cardFaceTextProfiles } from '../lib/printPaper.js';

const services = vi.hoisted(() => ({ fetchCardImageUrls: vi.fn(), preparePrintImages: vi.fn(), generatePrintPdfs: vi.fn() }));
vi.mock('../lib/scryfallImages.js', () => ({ fetchCardImageUrls: services.fetchCardImageUrls }));
vi.mock('../lib/printQueueImages.js', () => ({ preparePrintImages: services.preparePrintImages }));
vi.mock('../lib/printGenerator.js', () => ({ generatePrintPdfs: services.generatePrintPdfs,
  getPrintGeneratorStatus: () => ({ available: true, revision: 'fixture' }), prunePrintGenerator: async () => {} }));
vi.mock('../middleware/auth.js', () => ({ requireAuth: (req, res, next) => {
  req.user = { userId: Number(req.headers['x-user'] ?? 1) }; next();
} }));

const printings = { Kratos: 'aaaaaaaa-0000-4000-8000-000000000001', Aloy: 'bbbbbbbb-0000-4000-8000-000000000002', 'Sol Ring': '00000000-0000-4000-8000-000000000003' };
const [kratos, aloy, solRing] = Object.values(printings);
// A Treasure with this Clue on its back, and the Clue on its own.
const treasure = 'cccccccc-0000-4000-8000-000000000004', clue = 'dddddddd-0000-4000-8000-000000000005';
const paper = { paperSize: 'a4', printPreset: 'dahle-a4-punch' };
const recipe = { ...paper, id: 'household-dahle-a4-punch-v1' };
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
let dir, db, queue, server, url;

beforeEach(async () => {
  vi.clearAllMocks(); vi.resetModules();
  services.fetchCardImageUrls.mockImplementation(async cards => cards.map(card => ({ ...card, scryfallId: printings[card.displayName],
    oracleId: `oracle-${card.displayName}`, layout: 'normal', isDFC: false, faceNames: [card.displayName],
    imageUrls: { front: 'https://cards.scryfall.io/front.png' }, lookupFailures: [] })));
  dir = mkdtempSync(join(tmpdir(), 'clc-text-choices-'));
  vi.stubEnv('DB_PATH', join(dir, 'db.sqlite'));
  vi.stubEnv('PRINT_JOBS_DIR', join(dir, 'jobs'));
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => ms === 10 && callback.toString().includes('processNextPrintJob')
    ? { unref() {} } : timer(callback, ms, ...args));
  db = await import('../db.js'); await db.initDb();
  queue = await import('../lib/printQueue.js');
  for (const id of [1, 2]) {
    db.run('INSERT INTO users (username, password_hash) VALUES (?, ?)', [`user-${id}`, 'unused']);
    db.run('INSERT INTO tracked_owners (user_id, archidekt_username) VALUES (?, ?)', [id, `owner-${id}`]);
    db.run('INSERT INTO tracked_decks (user_id, tracked_owner_id, archidekt_deck_id, deck_name) VALUES (?, ?, ?, ?)', [id, id, id, `Deck ${id}`]);
    db.run("INSERT INTO deck_snapshots (tracked_deck_id, deck_text) VALUES (?, '2 Kratos\n1 Aloy\n1 Sol Ring')", [id]);
  }
  writeFileSync(join(dir, 'front.png'), 'front');
  services.preparePrintImages.mockImplementation(async plan => plan.cards.flatMap(card => Array.from({ length: card.quantity }, (_, index) => ({
    id: `${card.displayName}-${index}`, displayName: card.displayName, scryfallId: printings[card.displayName],
    front: { path: join(dir, 'front.png'), sha256: hash('front'), fileName: 'images/front.png', source: 'scryfall' } }))));
  services.generatePrintPdfs.mockImplementation(render);
  const routes = await import('./print.js');
  const app = express().use(express.json()).use('/decks', routes.default).use('/print-batches', routes.printBatchesRouter);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  url = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => {
  server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
  vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true });
});

async function render({ cards, outputDir }) {
  mkdirSync(outputDir, { recursive: true });
  const bytes = Buffer.from('%PDF-1.4\nFixture\n%%EOF\n'), path = join(outputDir, 'fronts.pdf');
  writeFileSync(path, bytes);
  const confirmed = cardFaceTextProfiles(cards);
  return { revision: 'fixture', recipe, slots: [], images: cards.map(card => ({ id: card.id, front: { sha256: hash('front') }, ...(card.backPath ? { back: { sha256: hash('front') } } : {}) })),
    artifacts: [{ id: 'fronts', kind: 'ordinary', path, sha256: hash(bytes), size: bytes.length, pageCount: 1, sheetCount: 1, cardCount: cards.length, slotMap: [] }],
    ...(Object.keys(confirmed).length ? { cardTextProfiles: confirmed } : {}) };
}
const send = (path, method, body, user = 1) => fetch(url + path, { method, headers: { 'content-type': 'application/json', 'x-user': String(user) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const save = (choices, user = 1, deck = 1) => send(`/decks/${deck}/print-text`, 'PUT', { choices }, user);
const review = async (options = {}) => (await send('/decks/1/print-plan', 'POST', { mode: 'full', ...paper, ...options })).json();
async function submit(options = {}, { plan } = {}) {
  const reviewed = plan ?? (await review()).plan;
  return send('/decks/1/print-jobs', 'POST', { mode: 'full', ...paper, expectedLatestSnapshotId: reviewed.target.id,
    expectedPlanHash: reviewed.planHash, idempotencyKey: crypto.randomUUID(), ...options });
}
const stored = id => db.get('SELECT * FROM print_jobs WHERE id = ?', [id]);

describe('white text choices saved with a deck', () => {
  it('returns each deck its own choices with the review and changes only the named cards', async () => {
    const before = await review();
    expect(before).toMatchObject({ textChoices: [], capabilities: { textChoices: true } });
    expect(before.plan).not.toHaveProperty('textChoices');
    expect((await save([{ scryfallId: kratos.toUpperCase(), textProfile: 'light-v1' }])).status).toBe(200);
    const second = await save([{ scryfallId: aloy, textProfile: 'standard' }]);
    expect(await second.json()).toEqual({ textChoices: [{ scryfallId: kratos, textProfile: 'light-v1' }, { scryfallId: aloy, textProfile: 'standard' }] });
    await save([{ scryfallId: kratos, textProfile: 'medium-v1' }]);
    const after = await review();
    expect(after.textChoices).toEqual([{ scryfallId: aloy, textProfile: 'standard' }, { scryfallId: kratos, textProfile: 'medium-v1' }]);
    expect(after.plan).toEqual(before.plan);
    expect(db.get('SELECT print_text_choices AS saved FROM tracked_decks WHERE id = 2').saved).toBeNull();
  });

  it('refuses other accounts and unusable choices without changing what is saved', async () => {
    await save([{ scryfallId: kratos, textProfile: 'light-v1' }]);
    expect((await save([{ scryfallId: aloy, textProfile: 'light-v1' }], 2, 1)).status).toBe(404);
    for (const choices of [undefined, [], 'all', [null], [{ scryfallId: 'kratos', textProfile: 'light-v1' }], [{ scryfallId: aloy, textProfile: 'bold' }],
      [{ scryfallId: aloy, textProfile: 'light-v1' }, { scryfallId: aloy.toUpperCase(), textProfile: 'standard' }],
      Array.from({ length: 251 }, () => ({ scryfallId: crypto.randomUUID(), textProfile: 'light-v1' }))]) {
      expect((await save(choices)).status).toBe(400);
    }
    expect((await review()).textChoices).toEqual([{ scryfallId: kratos, textProfile: 'light-v1' }]);
  });

  it('returns the saved choices to their owner without a review', async () => {
    const read = (deck, user) => send(`/decks/${deck}/print-text`, 'GET', undefined, user);
    expect(await (await read(1, 1)).json()).toEqual({ textChoices: [] });
    await save([{ scryfallId: kratos, textProfile: 'medium-v1' }]);
    const response = await read(1, 1);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ textChoices: [{ scryfallId: kratos, textProfile: 'medium-v1' }] });
    for (const [deck, user] of [[1, 2], [2, 1], [99, 1]]) expect((await read(deck, user)).status).toBe(404);
  });

  it('keeps the newest thousand choices and still prints when the saved value is unreadable', async () => {
    const old = Array.from({ length: 1000 }, () => ({ scryfallId: crypto.randomUUID(), textProfile: 'light-v1' }));
    db.run('UPDATE tracked_decks SET print_text_choices = ? WHERE id = 1', [JSON.stringify(old)]);
    const { textChoices } = await (await save([{ scryfallId: kratos, textProfile: 'medium-v1' }])).json();
    expect(textChoices).toEqual([...old.slice(1), { scryfallId: kratos, textProfile: 'medium-v1' }]);
    db.run("UPDATE tracked_decks SET print_text_choices = '{broken' WHERE id = 1");
    expect((await review()).textChoices).toEqual([]);
  });
});

describe('white text choices in a batch', () => {
  const textChoices = [{ scryfallId: kratos, textProfile: 'medium-v1' }, { scryfallId: solRing, textProfile: 'light-v1' }];
  const sorted = [textChoices[1], textChoices[0]];

  it('thickens every copy of the chosen cards without another review', async () => {
    const response = await submit({ textChoices });
    expect(response.status).toBe(202);
    const { job } = await response.json();
    expect(job.textChoices).toEqual(sorted);
    await queue.processNextPrintJob();
    const [{ cards, textProfile }] = services.generatePrintPdfs.mock.lastCall;
    expect(textProfile).toBeUndefined();
    expect(cardFaceTextProfiles(cards)).toEqual({
      'Kratos-0': { front: 'medium-v1' }, 'Kratos-1': { front: 'medium-v1' }, 'Sol Ring-0': { front: 'light-v1' } });
    expect(Object.keys(cards.find(card => card.id === 'Aloy-0')).filter(key => /TextProfile/.test(key))).toEqual([]);
    expect(queue.getOwnedPrintJob(1, 1, job.id)).toMatchObject({ state: 'ready', textChoices: sorted });
    expect(queue.ownedPrintManifest(1, 1, job.id)).toMatchObject({ textChoices: sorted, plan: { textChoices: sorted } });
    const { jobs } = await (await send('/print-batches', 'GET')).json();
    expect(jobs.find(item => item.id === job.id).textChoices).toEqual(sorted);
  });

  it('leaves requests and batches without choices exactly as before', async () => {
    const { plan } = await review();
    const { job } = await (await submit({}, { plan })).json();
    const { job: empty } = await (await submit({ textChoices: [] }, { plan })).json();
    const receipt = { deckId: 1, expectedPlanHash: plan.planHash, queueOnReady: false, ...paper };
    const [first, second] = [stored(job.id), stored(empty.id)];
    expect(first.request_hash).toBe(second.request_hash);
    expect(first.request_hash).not.toBe(hash(JSON.stringify({ ...receipt, textChoices: [] })));
    expect(first.plan_json).toBe(second.plan_json);
    await queue.processNextPrintJob();
    for (const value of [job, JSON.parse(first.plan_json), queue.ownedPrintManifest(1, 1, job.id)]) expect(value).not.toHaveProperty('textChoices');
  });

  it('treats a retry with other choices as a different request', async () => {
    const { plan } = await review();
    const idempotencyKey = crypto.randomUUID();
    const { job } = await (await submit({ textChoices, idempotencyKey }, { plan })).json();
    const replay = await submit({ textChoices: sorted, idempotencyKey }, { plan });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ isExisting: true, job: { id: job.id, textChoices: sorted } });
    expect((await submit({ idempotencyKey }, { plan })).status).toBe(409);
    expect((await submit({ textChoices: [textChoices[0]], idempotencyKey }, { plan })).status).toBe(409);
  });

  it('refuses choices for other layouts, cards outside the batch and a whole-batch setting', async () => {
    const [choice] = textChoices;
    const outside = await submit({ textChoices: [{ ...choice, scryfallId: crypto.randomUUID() }] });
    expect(outside.status).toBe(409);
    expect((await outside.json()).error).toMatch(/not in this batch/);
    for (const options of [{ textChoices: [{ ...choice, textProfile: 'standard' }] }, { textChoices: [choice, choice] },
      { textChoices: [choice], textProfile: 'light-v1' }, { textChoices: [choice], printPreset: 'crowned-a4' }]) {
      expect((await submit(options)).status).toBe(400);
    }
    expect(db.get('SELECT COUNT(*) AS count FROM print_jobs').count).toBe(0);
  });

  it.each([
    ['nothing', () => undefined],
    ['another strength', confirmed => ({ ...confirmed, 'Kratos-1': { front: 'light-v1' } })],
    ['the wrong face', confirmed => ({ ...confirmed, 'Kratos-1': { back: 'medium-v1' } })],
    ['one copy too few', ({ 'Kratos-1': _missing, ...confirmed }) => confirmed],
    ['one card too many', confirmed => ({ ...confirmed, 'Aloy-0': { front: 'light-v1' } })],
  ])('withholds the batch when the generator confirms %s', async (_case, change) => {
    const { job } = await (await submit({ textChoices })).json();
    services.generatePrintPdfs.mockImplementationOnce(async input => {
      const result = await render(input);
      return { ...result, cardTextProfiles: change(result.cardTextProfiles) };
    });
    await queue.processNextPrintJob();
    expect(queue.getOwnedPrintJob(1, 1, job.id)).toMatchObject({ state: 'failed', artifacts: [], error: 'The PDF generator did not confirm the requested small white text setting' });
  });

  it.each([
    ['the Treasure', [[treasure, 'light-v1']], { pair: { front: 'light-v1' } }],
    ['the Clue', [[clue, 'medium-v1']], { pair: { back: 'medium-v1' }, clue: { front: 'medium-v1' } }],
    ['both', [[treasure, 'light-v1'], [clue, 'medium-v1']], { pair: { front: 'light-v1', back: 'medium-v1' }, clue: { front: 'medium-v1' } }],
  ])('thickens only the face of a paired token that shows %s', async (_case, choices, expected) => {
    const image = { path: join(dir, 'front.png'), sha256: hash('front'), fileName: 'images/front.png', source: 'scryfall' };
    services.preparePrintImages.mockResolvedValueOnce([
      { id: 'pair', displayName: 'Treasure', scryfallId: treasure, front: image, back: { ...image, sourceFace: 'front', identifier: clue.toUpperCase() } },
      { id: 'clue', displayName: 'Clue', scryfallId: clue, front: image },
    ]);
    const { job } = await (await submit()).json();
    db.run("UPDATE print_jobs SET plan_json = json_set(plan_json, '$.textChoices', json(?)) WHERE id = ?",
      [JSON.stringify(choices.map(([scryfallId, textProfile]) => ({ scryfallId, textProfile }))), job.id]);
    await queue.processNextPrintJob();
    expect(cardFaceTextProfiles(services.generatePrintPdfs.mock.lastCall[0].cards)).toEqual(expected);
  });

  it('stops an older server from publishing the batch without its choices', async () => {
    const { job } = await (await submit({ textChoices })).json();
    const before = stored(job.id);
    const publish = manifest => db.runTransaction([{ sql: "UPDATE print_jobs SET state = 'ready', manifest_json = ? WHERE id = ?", params: [JSON.stringify(manifest), job.id] }]);
    const manifest = { version: 1, plan: JSON.parse(before.plan_json) };
    expect(() => publish(manifest)).toThrow(/small white text/);
    expect(() => publish({ ...manifest, textChoices: [sorted[0]] })).toThrow(/small white text/);
    expect(stored(job.id)).toEqual(before);
    await queue.processNextPrintJob();
    expect(stored(job.id).state).toBe('ready');
  });
});
