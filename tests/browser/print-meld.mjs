import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { buildPrintPlan, publicPrintPlan } from '../../server/lib/printQueuePlan.js';

const { chromium } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');
const dist = process.argv[2];
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path;
  try {
    const bytes = await readFile(join(dist, file));
    const type = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' }[extname(file)];
    if (type) response.setHeader('Content-Type', type);
    response.end(bytes);
  } catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const gisela = 'Gisela, the Broken Blade', bruna = 'Bruna, the Fading Light', brisela = 'Brisela, Voice of Nightmares';
const fronts = ['04506bad-3856-4184-8dda-941ded60f41a', '6fccdb60-5fce-4a6e-a709-b986f9a4b653'];
const backs = ['130c9fd0-22e2-434a-afc9-0890ce7b368c', '5353eb15-86a9-42fb-87e6-10d0b2fda365'];
const result = '7e926e19-553c-470a-afde-358541af5caa';
const resultThumbnail = `https://cards.scryfall.io/normal/front/7/e/${result}.jpg`;
const parts = [{ id: fronts[0], name: gisela, component: 'meld_part' }, { id: fronts[1], name: bruna, component: 'meld_part' },
  { id: result, name: brisela, component: 'meld_result' }];
const cards = [gisela, bruna].map((name, i) => ({
  name, id: fronts[i], oracle_id: fronts[i], layout: 'meld', set: 'inr', set_name: 'Innistrad Remastered',
  collector_number: i ? '14' : '24', lang: 'en', games: ['paper'], all_parts: parts, card_back_id: backs[i],
  image_uris: { normal: `https://cards.scryfall.io/normal/front/${fronts[i]}.jpg` },
}));
const capabilities = { canQueue: false, stationConfigured: false, paperSizes: ['letter'] };
const generator = { available: true };
const originalFetch = globalThis.fetch;
globalThis.fetch = async url => {
  assert.equal(url, 'https://api.scryfall.com/cards/collection');
  return Response.json({ data: cards });
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => localStorage.setItem('clc-auth-token', 'meld-fixture'));
  let reviewed, creation;
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (['cards.scryfall.io', 'backs.scryfall.io'].includes(url.hostname)) {
      const label = url.href === resultThumbnail ? 'Brisela' : 'Front';
      return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" fill="teal"/><text y="20">${label}</text></svg>` });
    }
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: 41, username: 'Meld fixture' } } });
    if (url.pathname.endsWith('/activity')) return route.fulfill({ json: { jobs: [], activeCount: 0, capabilities, generator } });
    if (url.pathname.endsWith('/cards/search')) return route.fulfill({ json: { data: [cards[0]], has_more: false } });
    if (url.pathname === '/api/print-lists/plan') {
      reviewed = await buildPrintPlan(41, null, request.postDataJSON());
      return route.fulfill({ json: { plan: publicPrintPlan(reviewed), capabilities, generator } });
    }
    if (url.pathname === '/api/print-lists/jobs' && request.method() === 'POST') {
      creation = request.postDataJSON();
      return route.fulfill({ json: { job: { id: '26888fdd-9589-4693-81b8-31147ff693fc', state: 'preparing', deckName: 'Meld fixture' } } });
    }
    return route.fulfill({ json: { jobs: [], items: [] } });
  });
  await page.goto(origin + '/#print-list');
  await page.getByRole('textbox', { name: 'Cards to print' }).fill(`2 ${gisela} (INR) [24]\n1 ${bruna} (INR) [14]`);
  await page.getByRole('button', { name: 'Review print list', exact: true }).click();
  for (const [i, name] of [gisela, bruna].entries()) {
    const row = page.locator('.print-review-card').filter({ has: page.getByRole('heading', { name }) });
    await row.getByText('Double-sided', { exact: true }).waitFor();
    assert.equal(await row.getByRole('link', { name: `Enlarge ${name} front artwork` }).getAttribute('href'), cards[i].image_uris.normal);
    const back = row.getByRole('link', { name: `Enlarge ${name} back artwork` });
    assert.equal(await back.getAttribute('href'), resultThumbnail);
    await row.getByText(`Back · ${brisela} (full meld result)`, { exact: true }).waitFor();
    assert.equal(await back.locator('img').evaluate(img => img.decode().then(() => img.naturalWidth)), 63);
    if (i === 0) {
      await row.getByRole('button', { name: 'Pick art' }).click();
      const picker = page.getByRole('dialog');
      await picker.getByText(`Back · ${brisela} (full meld result)`, { exact: true }).waitFor();
      assert.equal(await picker.locator('img').nth(1).getAttribute('src'), resultThumbnail);
      await page.keyboard.press('Escape');
    }
  }
  assert.equal(reviewed.doubleFacedCopies, 3);
  assert.equal(reviewed.ordinaryCopies, 0);
  await Promise.all([page.waitForRequest(request => request.url().endsWith('/api/print-lists/jobs') && request.method() === 'POST'),
    page.getByRole('button', { name: 'Generate PDFs', exact: true }).click()]);
  await page.getByRole('heading', { name: 'Print-list batches' }).waitFor();
  assert.equal(creation.expectedPlanHash, reviewed.planHash);
  assert.equal(creation.queueOnReady, false);
  console.log('Chrome verified distinct INR fronts, the same complete Brisela back in both reviews and Pick art, and PDF-only creation for all three requested copies.');
} finally {
  globalThis.fetch = originalFetch;
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
