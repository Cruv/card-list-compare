import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');
const express = createRequire(new URL('../../server/package.json', import.meta.url))('express');
const directory = await mkdtemp(join(tmpdir(), 'clc-printing-identity-'));
process.env.DB_PATH = join(directory, 'test.db');
process.env.PRINT_JOBS_DIR = join(directory, 'jobs');
process.env.JWT_SECRET = randomUUID();
const { initDb, run } = await import('../../server/db.js');
await initDb();
(await import('../../server/lib/integrationSchema.js')).initIntegrationSchema();
const { requireAuth, createToken } = await import('../../server/middleware/auth.js');
const { refreshArchidektDeck } = await import('../../server/lib/sourceSync.js');
const { buildPrintPlan, publicPrintPlan } = await import('../../server/lib/printQueuePlan.js');
const { latestSnapshot } = await import('../../server/lib/structuredSnapshots.js');
const user = { id: 1, username: 'printing-fixture' };
const auth = createToken(user);
run("INSERT INTO users (id,username,password_hash) VALUES (1,'printing-fixture','fixture')");
run("INSERT INTO tracked_owners (id,user_id,archidekt_username) VALUES (1,1,'fixture')");
run("INSERT INTO tracked_decks (id,user_id,tracked_owner_id,archidekt_deck_id,deck_name) VALUES (1,1,1,42,'Printing fixture')");

const name = 'Sol Ring';
const printings = Array.from({ length: 3 }, (_, i) => {
  const id = `00000000-0000-4000-8000-00000000000${i + 1}`;
  const url = `https://cards.scryfall.io/normal/front/0/0/${id}.jpg`;
  return { name, id, oracle_id: '00000000-0000-4000-8000-000000000099', set: 'c21', collector_number: '263',
    layout: 'normal', lang: ['en', 'ja', 'fr'][i], games: ['paper'], type_line: 'Artifact', prices: {},
    image_uris: { normal: url, png: url } };
});
let current = printings.slice(0, 2);
const archidekt = () => ({ name: 'Printing fixture', cards: current.map(p => ({ categories: [], modifier: 'Normal',
  quantity: 1, card: { oracleCard: { name }, uid: p.id, edition: { editioncode: p.set }, collectorNumber: p.collector_number } })) });
function collection(identifiers) {
  const selected = identifiers.map(q => q.id ? printings.find(p => p.id === q.id) : printings[0]).filter(Boolean);
  return { data: [...new Set(selected)].reverse() };
}
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (url === 'https://archidekt.com/api/decks/42/') return Response.json(archidekt());
  assert.equal(url, 'https://api.scryfall.com/cards/collection');
  return Response.json(collection(JSON.parse(options.body).identifiers));
};
const capabilities = { canQueue: false, stationConfigured: false, paperSizes: ['letter'] };
const generator = { available: true };
const app = express();
app.use(express.json());
app.get('/api/auth/me', requireAuth, (_req, res) => res.json({ user }));
app.get('/api/archidekt/decks/42/', (_req, res) => res.json(archidekt()));
app.post('/api/scryfall/cards/collection', (req, res) => res.json(collection(req.body.identifiers)));
app.use('/api/decks', (await import('../../server/routes/decks.js')).default);
app.use('/api/decks', (await import('../../server/routes/snapshots.js')).default);
app.post(['/api/decks/1/print-plan', '/api/print-lists/plan'], requireAuth, async (req, res) => {
  const deckId = req.path.startsWith('/api/decks/') ? 1 : null;
  const plan = await buildPrintPlan(req.user.userId, deckId, req.body);
  res.json({ plan: publicPrintPlan(plan), capabilities, generator });
});
app.use('/api', (_req, res) => res.json({ jobs: [], activeCount: 0, owners: [], items: [], capabilities, generator }));
app.use(express.static(resolve(process.argv[2] || 'dist')));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  await page.addInitScript(token => localStorage.setItem('clc-auth-token', token), auth);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.hostname === 'cards.scryfall.io') {
      const color = ['teal', 'gold', 'pink'][printings.findIndex(p => p.image_uris.normal === url.href)];
      return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="56"><rect width="40" height="56" fill="${color}"/></svg>` });
    }
    return route.abort();
  });
  async function checkReview(endpoint, expected) {
    const response = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Review print list', exact: true }).click();
    const { plan } = await (await response).json();
    assert.equal(plan.readyToGenerate, true);
    assert.equal(plan.totalCopies, expected.length);
    assert.deepEqual(plan.resolvedCards.map(row => row.faces[0].identifier).sort(), expected.map(p => p.id).sort());
    for (const p of expected) await page.locator(`a[href="${p.image_uris.normal}"]`).waitFor();
  }

  await page.goto(origin + '/#print-list');
  await page.getByRole('button', { name: 'Import URL' }).click();
  await page.getByRole('textbox', { name: 'Cards to print deck URL' }).fill('https://archidekt.com/decks/42');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('button', { name: 'Apply import' }).click();
  const input = page.getByRole('textbox', { name: /Cards to print/ }).first();
  for (const p of current) assert.ok((await input.inputValue()).includes(p.id));
  await checkReview('/api/print-lists/plan', current);

  await refreshArchidektDeck(1, 1);
  const first = latestSnapshot(1);
  await page.goto(origin + '/#library/1');
  await page.getByRole('button', { name: 'Gallery', exact: true }).click();
  const image = p => page.locator(`.deck-gallery-art img[src="${p.image_uris.normal}"]`);
  for (const p of current) await image(p).waitFor();
  current = [printings[0], printings[2]];
  await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
  await image(printings[2]).waitFor();
  assert.equal(await image(printings[1]).count(), 0);
  assert.notEqual(latestSnapshot(1).id, first.id);
  await page.getByRole('button', { name: 'Print cards', exact: true }).click();
  await page.getByLabel('What to print').selectOption('full');
  await checkReview('/api/decks/1/print-plan', current);
  await page.getByRole('button', { name: 'Edit source list' }).click();
  await page.getByLabel('What to print').selectOption('changes');
  await page.getByLabel('Compare from').selectOption(String(first.id));
  await page.getByLabel('Replace copies when the set or printing changes').check();
  await checkReview('/api/decks/1/print-plan', [printings[2]]);
  console.log('Chrome verified distinct Archidekt UUIDs at the same set/collector through URL import, Gallery refresh, Whole snapshot and Changes between snapshots.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  globalThis.fetch = originalFetch;
  await rm(directory, { recursive: true, force: true });
}
