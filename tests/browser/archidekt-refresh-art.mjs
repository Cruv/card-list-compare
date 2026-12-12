import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const { chromium } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');
const express = createRequire(new URL('../../server/package.json', import.meta.url))('express');
const directory = await mkdtemp(join(tmpdir(), 'clc-archidekt-art-'));
process.env.DB_PATH = join(directory, 'fixture.db');
process.env.PRINT_JOBS_DIR = join(directory, 'jobs');
process.env.JWT_SECRET = randomUUID();
const { initDb, run, get } = await import('../../server/db.js');
await initDb();
(await import('../../server/lib/integrationSchema.js')).initIntegrationSchema();
const { requireAuth, createToken } = await import('../../server/middleware/auth.js');
const { refreshArchidektDeck } = await import('../../server/lib/sourceSync.js');
const { createPrintJob } = await import('../../server/lib/printQueue.js');
const { buildPrintPlan, publicPrintPlan } = await import('../../server/lib/printQueuePlan.js');
const { latestSnapshot } = await import('../../server/lib/structuredSnapshots.js');
const user = { id: 1, username: 'art-fixture' };
const auth = createToken(user);
run("INSERT INTO users (id,username,password_hash) VALUES (1,'art-fixture','fixture')");
run("INSERT INTO tracked_owners (id,user_id,archidekt_username) VALUES (1,1,'fixture')");
run("INSERT INTO tracked_decks (id,user_id,tracked_owner_id,archidekt_deck_id,deck_name) VALUES (1,1,1,7,'Art fixture')");

const cover = number => `https://card-images.archidekt.com/art/front/a/b/fixture-${number}.webp`;
const ring = 'Sol Ring', unchanged = 'Arcane Signet';
function card(name, set, collector_number) {
  const id = randomUUID();
  const image = `https://cards.scryfall.io/normal/front/a/b/${id}.jpg`;
  return { name, set, collector_number, id, oracle_id: id, layout: 'normal', type_line: 'Artifact',
    image_uris: { normal: image, png: image, art_crop: image }, prices: {}, lang: 'en', games: ['paper'] };
}
const [old, chosen, retained] = [card(ring, 'c21', '263'), card(ring, 'cmm', '410'), card(unchanged, 'c21', '234')];
chosen.oracle_id = old.oracle_id;
let providerCards = [old, retained], providerCover = cover(1);
const provider = () => ({ name: 'Art fixture', customFeatured: providerCover, featured: cover(0),
  cards: providerCards.map(value => ({ quantity: 1, categories: [], modifier: 'Normal',
    card: { oracleCard: { name: value.name }, edition: { editioncode: value.set }, collectorNumber: value.collector_number } })) });
const collection = identifiers => ({ data: [old, retained, chosen].filter(c => identifiers.some(entry =>
  (!entry.id || entry.id === c.id) && (!entry.set || entry.set === c.set) && (!entry.collector_number || entry.collector_number === c.collector_number)
    && (!entry.name || entry.name === c.name))) });
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (url === 'https://archidekt.com/api/decks/7/') return Response.json(provider());
  assert.equal(url, 'https://api.scryfall.com/cards/collection');
  return Response.json(collection(JSON.parse(options.body).identifiers));
};
const app = express();
app.use(express.json());
app.get('/api/auth/me', requireAuth, (_req, res) => res.json({ user }));
app.use('/api/decks', (await import('../../server/routes/decks.js')).default);
app.use('/api/decks', (await import('../../server/routes/snapshots.js')).default);
app.get('/api/scryfall/cards/search', (_req, res) => res.json({ data: [old, chosen], has_more: false, total_cards: 2 }));
app.post('/api/scryfall/cards/collection', (req, res) => res.json(collection(req.body.identifiers)));
const capabilities = { canQueue: false, stationConfigured: false, paperSizes: ['letter'] };
const generator = { available: true };
app.post('/api/decks/1/print-plan', requireAuth, async (req, res) => {
  const plan = await buildPrintPlan(req.user.userId, 1, req.body);
  res.json({ plan: publicPrintPlan(plan), capabilities, generator });
});
app.post('/api/decks/1/print-jobs', requireAuth, async (req, res) => {
  assert.equal(req.body.queueOnReady, false);
  try {
    res.json(await createPrintJob(req.user.userId, 1, req.body));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});
app.use('/api', (_req, res) => res.json({ jobs: [], activeCount: 0, owners: [], items: [], capabilities, generator }));
app.use(express.static(resolve(process.argv[2] || 'dist')));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  await refreshArchidektDeck(1, 1);
  const original = latestSnapshot(1);
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(7000);
  await page.addInitScript(token => localStorage.setItem('clc-auth-token', token), auth);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (['cards.scryfall.io', 'card-images.archidekt.com'].includes(url.hostname)) {
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>' });
    }
    return route.abort();
  });
  await page.goto(origin + '/#library/1');
  const currentRow = page.locator('.card-line').filter({ has: page.getByRole('button', { name: 'View Sol Ring', exact: true }) });
  await currentRow.getByText('#263').waitFor();
  providerCards = [chosen, retained];
  providerCover = cover(2);
  await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
  await currentRow.getByText('#410').waitFor();
  await currentRow.getByRole('button').click();
  assert.equal(await page.getByRole('dialog').getByRole('img', { name: ring }).getAttribute('src'), chosen.image_uris.normal);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.deck-page-cover img').getAttribute('src'), providerCover);
  const revised = latestSnapshot(1);
  assert.notEqual(revised.id, original.id);
  assert.equal(get('SELECT deck_text FROM deck_snapshots WHERE id = ?', [original.id]).deck_text, original.deck_text);

  await page.getByRole('button', { name: 'Print cards', exact: true }).click();
  const scope = page.getByLabel('What to print');
  const review = page.getByRole('button', { name: 'Review print list', exact: true });
  const artLink = page.getByRole('link', { name: 'Enlarge Sol Ring front artwork' });
  async function checkPlan(mode, expectedCard, count) {
    await scope.selectOption(mode);
    const response = page.waitForResponse(r => r.url().endsWith('/print-plan'));
    await review.click();
    const { plan } = await (await response).json();
    assert.equal(plan.mode, mode);
    assert.equal(plan.totalCopies, count);
    await artLink.waitFor();
    assert.equal(await artLink.getAttribute('href'), expectedCard.image_uris.normal);
    await page.getByRole('button', { name: 'Edit source list' }).click();
  }
  await checkPlan('full', chosen, 2);
  await scope.selectOption('changes');
  await page.getByLabel('Compare from').selectOption(String(original.id));
  await page.getByLabel('Replace copies when the set or printing changes').check();
  await checkPlan('changes', chosen, 1);
  await scope.selectOption('full');
  await page.getByLabel('Target version').selectOption(String(original.id));
  await checkPlan('full', old, 2);

  // Cover-only edits must refresh the library even when the deck text is identical.
  await page.goto(origin + '/#library');
  const tile = page.getByRole('button', { name: 'Open Art fixture' });
  await tile.locator('img').waitFor();
  assert.equal(await tile.locator('img').getAttribute('src'), cover(2));
  providerCover = cover(3);
  await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
  await tile.locator(`img[src="${providerCover}"]`).waitFor();
  assert.equal(latestSnapshot(1).id, revised.id);
  await tile.click();
  await page.getByRole('button', { name: 'Print cards', exact: true }).click();
  await scope.selectOption('full');
  await review.click();
  await artLink.waitFor();
  // Simulate an independent refresh after the review is already visible.
  providerCards = [old, retained];
  await refreshArchidektDeck(1, 1);
  const creation = page.waitForResponse(r => r.url().endsWith('/print-jobs') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
  const rejected = await creation;
  assert.equal(rejected.request().postDataJSON().expectedLatestSnapshotId, revised.id);
  assert.equal(rejected.status(), 409);
  await page.getByText(/latest snapshot changed/i).waitFor();
  assert.equal(get('SELECT count(*) AS count FROM print_jobs').count, 0);
  await page.getByRole('button', { name: 'Review updated list', exact: true }).click();
  await page.locator(`a[href="${old.image_uris.normal}"]`).waitFor();
  await page.getByRole('button', { name: 'Edit source list' }).click();
  await scope.selectOption('changes');
  await page.getByLabel('Compare from').selectOption(String(original.id));
  async function readReview(label) {
    const wait = page.waitForResponse(r => r.url().endsWith('/print-plan'));
    await page.getByRole('button', { name: label, exact: true }).click();
    const response = await wait;
    assert.equal(response.status(), 200);
    return (await response.json()).plan;
  }
  await readReview('Review print list');
  await page.locator('.print-review-edit > summary').click();
  await page.locator('.print-review-edit .print-add-cards > summary').click();
  await page.getByLabel('Extra cards to print').fill('1 Sol Ring (C21) [263]');
  await readReview('Review updated list');
  await page.getByRole('button', { name: 'Pick art for Sol Ring' }).click();
  await page.getByRole('button', { name: 'Choose art: cmm, 410' }).click();
  const extraPlan = await readReview('Review updated list');
  const printings = plan => plan.resolvedCards.filter(c => c.displayName === ring)
    .map(c => [c.baseQuantity, c.additionalQuantity, c.scryfallId]);
  assert.deepEqual(printings(extraPlan), [[0, 1, chosen.id]]);
  await page.getByRole('button', { name: 'Edit source list' }).click();
  await scope.selectOption('full');
  const fullPlan = await readReview('Review print list');
  assert.deepEqual(printings(fullPlan), [[1, 0, old.id], [0, 1, chosen.id]]);
  const rows = page.locator('.print-review-card').filter({ has: page.getByRole('heading', { name: ring }) });
  await rows.getByText('C21 263 · Scryfall art', { exact: true }).waitFor();
  await rows.getByText('CMM 410 · Scryfall art · Custom selection', { exact: true }).waitFor();
  // A deliberate pick on a combined review still covers both visible copies.
  // Changing source afterward carries only the extra's share of that choice.
  await rows.getByRole('button', { name: 'Use original art for Sol Ring' }).click();
  const resetPlan = await readReview('Review updated list');
  assert.deepEqual(printings(resetPlan), [[1, 1, old.id]]);
  await page.getByRole('button', { name: 'Pick art for Sol Ring' }).click();
  const saveToDeck = page.getByLabel('Also save to this deck');
  if (await saveToDeck.count()) await saveToDeck.uncheck();
  await page.getByRole('button', { name: 'Choose art: cmm, 410' }).click();
  const jointPlan = await readReview('Review updated list');
  assert.deepEqual(printings(jointPlan), [[1, 1, chosen.id]]);
  await page.getByRole('button', { name: 'Edit source list' }).click();
  await scope.selectOption('changes');
  assert.deepEqual(printings(await readReview('Review print list')), printings(extraPlan));
  await page.getByRole('button', { name: 'Edit source list' }).click();
  await scope.selectOption('full');
  assert.deepEqual(printings(await readReview('Review print list')), printings(fullPlan));
  const submitting = page.waitForResponse(r => r.url().endsWith('/print-jobs') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
  const submitted = await submitting;
  assert.equal(submitted.status(), 200);
  const job = (await submitted.json()).job;
  const retried = await page.request.post(submitted.url(), {
    data: submitted.request().postDataJSON(), headers: { Authorization: 'Bearer ' + auth },
  });
  assert.equal(retried.status(), 200);
  const replay = await retried.json();
  assert.equal(replay.job.id, job.id);
  assert.equal(replay.isExisting, true);
  const stored = get('SELECT plan_json, queue_requested FROM print_jobs WHERE id = ?', [job.id]);
  assert.equal(stored.queue_requested, 0);
  assert.deepEqual(printings(JSON.parse(stored.plan_json)), printings(fullPlan));
  assert.equal(get('SELECT count(*) AS count FROM print_jobs').count, 1);
  console.log('Chrome kept extra-only art on the extra through a Whole snapshot review, PDF-only creation and exact retry.');
  console.log('A stale Latest snapshot was rejected before job creation and re-review showed the new artwork.');
  console.log('Chrome verified refreshed cover and exact card artwork in the deck, Whole snapshot, Changes between snapshots and an explicitly older snapshot.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  globalThis.fetch = originalFetch;
  await rm(directory, { recursive: true, force: true });
}
