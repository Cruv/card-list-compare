import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const { chromium } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');
const dist = process.argv[2];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  try {
    if (path === '/away') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<title>Another document</title>');
    }
    const file = path === '/' ? '/index.html' : path;
    const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' }[extname(file)];
    if (mime) res.setHeader('Content-Type', mime);
    res.end(await readFile(join(dist, file)));
  } catch { res.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: 'chrome', headless: true, ignoreDefaultArgs: ['--disable-back-forward-cache'] });
const draftKey = 'clc-print-list-draft:41', backupKey = 'clc-print-list-previous-draft:41';
const intentKey = 'clc-print-job-request:41:adhoc', paperKey = 'clc-print-paper-default:41';
const otherDraft = 'clc-print-list-draft:88', handoffKey = 'clc-print-comparison-handoff';
const id = '11111111-1234-4000-8000-123456789012';
const original = { listName: 'Saved manual list', cardText: '1 Island', additionalCardText: '1 Treasure (tset) [1]',
  comparison: { mode: 'changes', beforeText: '1 Wastes' }, replacePrintings: true, includeSideboard: true, excludeBasicLands: false,
  removedCards: [{ key: 'removed', name: 'Removed card', quantity: 2 }], excludedCards: ['removed'],
  printingOverrides: [{ selectionKey: '["treasure","tset","1"]', scryfallId: id, tokenSides: 'front',
    tokenBacks: [{ selectionKey: '["vampire","tset","2"]', scryfallId: '22222222-1234-4000-8000-123456789012', quantity: 1 }] }] };
const tokens = ['Treasure', 'Vampire'].map((name, index) => ({
  name, id: index ? original.printingOverrides[0].tokenBacks[0].scryfallId : id,
  set: 'tset', collector_number: String(index + 1), lang: 'en', games: ['paper'],
  layout: 'token', type_line: `Token — ${name}`, image_uris: { normal: `https://cards.scryfall.io/fixture/${index}.jpg` },
}));
const source = '1 Sol Ring (C21) [263] *F*', newSource = '1 Opt (ELD) [59]';
const backup = { ...original, listName: 'Replaced list', cardText: '1 Mountain' };
const handoff = { id: 'staged-comparison', userId: '41', listName: 'Compared lists', cardText: '1 Forest',
  comparison: { beforeText: '1 Plains', mode: 'changes' } };
const capabilities = { canQueue: false, paperSizes: ['letter'], printPresets: ['crowned-a4'] };
const generator = { available: true, revision: 'disposable' };

async function setup({ comparison = false, mobile = false, loseResponse = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    hasTouch: mobile, isMobile: mobile });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await context.addInitScript(({ values, handoff }) => {
    if (localStorage.getItem('fixture-loaded')) return;
    localStorage.setItem('fixture-loaded', '1');
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
    if (handoff) sessionStorage.setItem(handoff[0], JSON.stringify(handoff[1]));
  }, { values: { 'clc-auth-token': 'disposable-user-41', [paperKey]: 'crowned-a4', [draftKey]: JSON.stringify(original),
    [backupKey]: JSON.stringify(backup), [otherDraft]: JSON.stringify(backup) }, handoff: comparison ? [handoffKey, handoff] : null });
  const plans = [], creates = [];
  let job;
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const send = (json, status = 200) => route.fulfill({ status, json });
    const jobs = '/api/print-lists/jobs';
    if (request.method() !== 'GET') {
      assert.equal(request.method(), 'POST');
      assert.ok([jobs, '/api/print-lists/plan', '/api/scryfall/cards/collection'].includes(url.pathname),
        `Unexpected mutation to saved state: ${url.pathname}`);
    }
    if (url.pathname === '/api/auth/me') return send({ user: { id: 41, username: 'Manual print fixture' } });
    if (url.pathname === '/api/scryfall/cards/search') return send({ data: tokens, has_more: false });
    if (url.pathname === '/api/scryfall/cards/collection') return send({ data: [], not_found: [] });
    if (url.pathname === jobs + '/activity') {
      const watched = url.searchParams.get('watch')?.split(',') ?? [];
      return send({ jobs: [], activeCount: 0, watchedJobs: job && watched.includes(id) ? [job] : [], capabilities, generator });
    }
    if (url.pathname === jobs && request.method() === 'GET') return send({ jobs: job ? [job] : [], capabilities, generator });
    if (url.pathname === jobs + '/' + id) return send({ job });
    if (url.pathname === '/api/manasync/print-queue') return send({ items: [] });
    if (url.pathname === '/api/print-lists/plan') {
      const body = request.postDataJSON();
      plans.push(body);
      const name = body.cardText.includes('Opt') ? 'Opt' : 'Sol Ring';
      const card = { displayName: name, selectionKey: JSON.stringify([name.toLowerCase()]), quantity: 1, baseQuantity: 1 };
      return send({ capabilities, generator, plan: { ...body, planHash: 'a'.repeat(64), totalCopies: 1, ordinaryCopies: 1, doubleFacedCopies: 0,
        cards: [card], resolvedCards: [{ ...card, isDFC: false, errors: [], faces: [{ name, face: 'front', status: 'ready', identifier: id }] }], readyToGenerate: true } });
    }
    if (url.pathname === jobs && request.method() === 'POST') {
      const body = request.postDataJSON();
      creates.push(body);
      if (job) return send({ job, isExisting: true });
      job = { id, deckName: body.listName, mode: 'adhoc', state: 'ready', totalCopies: 1, createdAt: '2026-12-04T20:00:00Z',
        updatedAt: '2026-12-04T20:00:00Z', artifacts: [] };
      if (loseResponse && creates.length === 1) return route.abort('failed');
      return send({ job }, 201);
    }
    assert.equal(request.method(), 'GET', 'Unexpected mutation: ' + url.pathname);
    return send({});
  });
  await page.goto(origin + '/#print-list');
  await page.getByRole('heading', { name: 'Choose cards' }).waitFor();
  return { page, context, plans, creates };
}

const start = page => page.getByRole('button', { name: 'Start new list', exact: true });
const confirm = page => page.getByRole('dialog', { name: 'Start a new print list?' });
const acceptReset = async page => {
  await start(page).click();
  await confirm(page).getByRole('button', { name: 'Start new list', exact: true }).click();
  await page.getByRole('textbox', { name: 'Cards to print deck list', exact: true }).waitFor();
};
async function uploadSource(page) {
  await page.locator('input[type=file]').setInputFiles({ name: 'cards.txt', mimeType: 'text/plain', buffer: Buffer.from(source) });
  await page.getByRole('button', { name: 'Apply import' }).click();
}
const storage = (page, key) => page.evaluate(name => localStorage.getItem(name), key);
const checkEmpty = async page => {
  const field = page.getByRole('textbox', { name: 'Cards to print deck list', exact: true });
  assert.equal(await field.inputValue(), '');
  assert.equal(await page.getByRole('textbox', { name: /List name/ }).inputValue(), '');
  assert.equal(await page.getByText(/Previous draft|From Compare/, { exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Undo import' }).count(), 0);
  assert.equal(await storage(page, draftKey), null);
  assert.equal(await storage(page, backupKey), null);
  assert.equal(await storage(page, paperKey), 'crowned-a4');
  assert.equal(await storage(page, otherDraft), JSON.stringify(backup));
};


const cardsField = page => page.getByRole('textbox', { name: 'Cards to print deck list', exact: true });
const extrasField = page => page.getByRole('textbox', { name: 'Extra cards to print' });
async function addPairedExtra(page) {
  await page.getByRole('button', { name: 'Add tokens', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add tokens' });
  await dialog.getByRole('searchbox').fill('Treasure');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await dialog.getByRole('button', { name: 'Select all shown' }).click();
  await dialog.getByRole('button', { name: 'Add 1 token', exact: true }).click();
}
async function preview(page) {
  await page.getByRole('button', { name: 'Review print list', exact: true }).click();
  await page.getByRole('region', { name: 'Print list review' }).waitFor();
}
async function leaveAndReturn(page) {
  await page.goto(origin + '/#guide/dahle-punch');
  await page.getByText('91 mm from the blade', { exact: true }).waitFor();
  await page.goBack();
  await page.getByRole('heading', { name: 'Choose cards' }).waitFor();
}
async function openPrint(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin + '/#print-list');
  return page;
}

try {
  const { page, context, plans, creates } = await setup({ mobile: true, loseResponse: true });
  await checkEmpty(page);
  await page.getByRole('textbox', { name: /List name/ }).fill('First batch');
  await uploadSource(page);
  await addPairedExtra(page);
  await preview(page);
  assert.equal(plans.at(-1).additionalCardText, original.additionalCardText);
  assert.deepEqual(plans.at(-1).printingOverrides, original.printingOverrides);
  await start(page).click();
  await confirm(page).getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: /^Batches/ }).click();
  await page.getByRole('button', { name: 'Return to review' }).click();
  await page.getByRole('region', { name: 'Print list review' }).waitFor();

  const second = await openPrint(context);
  await checkEmpty(second);
  await cardsField(second).fill(newSource);
  await leaveAndReturn(page);
  await checkEmpty(page);
  assert.equal(await cardsField(second).inputValue(), newSource);
  await cardsField(page).fill('1 Forest');
  await page.evaluate(() => window.addEventListener('pageshow', event => {
    if (event.persisted) document.documentElement.dataset.restored = 'yes';
  }));
  await page.goto(origin + '/away');
  await page.goBack({ waitUntil: 'commit' });
  await checkEmpty(page);
  assert.equal(await page.locator('html').getAttribute('data-restored'), 'yes');
  await cardsField(page).fill('1 Island');
  await page.reload();
  await checkEmpty(page);
  await second.close();
  const reopened = await openPrint(context);
  await checkEmpty(reopened);
  await reopened.close();
  console.log('Chrome discarded imported text and paired extras on navigation, back/forward-cache restoration, reload and tab close. A second open tab kept its own list and both tabs kept the saved paper.');

  await uploadSource(page);
  await page.getByRole('textbox', { name: /List name/ }).fill('Recover this batch');
  await addPairedExtra(page);
  await preview(page);
  await page.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
  await page.getByRole('region', { name: 'Recover print batch request' }).waitFor();
  assert.ok(await start(page).isDisabled());
  const intent = JSON.parse(await storage(page, intentKey));
  assert.deepEqual(intent, creates[0]);
  await page.close();
  const recovery = await openPrint(context);
  const retry = recovery.getByRole('button', { name: 'Retry same batch request' });
  await retry.waitFor();
  assert.ok(await start(recovery).isDisabled());
  await retry.click();
  const saved = recovery.getByRole('region', { name: 'Current print batch' });
  await saved.getByRole('heading', { name: 'Recover this batch' }).waitFor();
  assert.deepEqual(creates, [intent, intent]);
  await recovery.getByRole('button', { name: 'Prepare another batch' }).click();
  await checkEmpty(recovery);
  await cardsField(recovery).fill(newSource);
  await preview(recovery);
  const next = plans.at(-1);
  assert.equal(next.cardText, newSource);
  assert.equal(next.additionalCardText || '', '');
  assert.deepEqual(next.printingOverrides || [], []);
  assert.deepEqual(next.excludedCards || [], []);
  assert.equal(next.comparison ?? null, null);
  assert.equal(next.printPreset, 'crowned-a4');
  await recovery.goto(origin + '/#print-list?batch=' + id);
  await recovery.reload();
  await saved.getByRole('heading', { name: 'Recover this batch' }).waitFor();
  assert.deepEqual(creates, [intent, intent]);
  console.log('Closing Chrome with a pending create recovered the same printings and idempotency key. Prepare another batch opened empty, and the saved batch remained available by deep link.');

  const { page: comparison } = await setup({ comparison: true });
  const afterField = page => page.getByRole('textbox', { name: 'After list deck list' });
  assert.equal(await afterField(comparison).inputValue(), handoff.cardText);
  await acceptReset(comparison);
  await checkEmpty(comparison);
  assert.equal(await comparison.evaluate(k => sessionStorage.getItem(k), handoffKey), null);
  await comparison.reload();
  await checkEmpty(comparison);

  const { page: concurrent, creates: concurrentCreates } = await setup();
  await cardsField(concurrent).fill(source);
  await start(concurrent).click();
  await confirm(concurrent).waitFor();
  const otherTab = await openPrint(concurrent.context());
  const anotherRequest = { ...intent, queueOnReady: true };
  await otherTab.evaluate(([key, saved]) => localStorage.setItem(key, JSON.stringify(saved)), [intentKey, anotherRequest]);
  await confirm(concurrent).getByRole('button', { name: 'Start new list' }).click();
  await concurrent.getByRole('alert').filter({ hasText: /batch request is pending/ }).waitFor();
  assert.equal(await cardsField(concurrent).inputValue(), source);
  await preview(concurrent);
  await concurrent.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
  const pending = concurrent.getByRole('region', { name: 'Recover print batch request' });
  await pending.getByText(/Generate and print/).waitFor();
  assert.deepEqual(concurrentCreates, []);
  assert.deepEqual(JSON.parse(await storage(concurrent, intentKey)), anotherRequest);
  await pending.getByRole('button', { name: 'Retry same batch request' }).click();
  await concurrent.getByRole('region', { name: 'Current print batch' }).waitFor();
  assert.deepEqual(concurrentCreates, [anotherRequest]);
  await concurrent.getByRole('button', { name: 'Return to review' }).click();
  await concurrent.getByRole('button', { name: 'Edit source list' }).click();
  assert.equal(await cardsField(concurrent).inputValue(), source);
  await otherTab.close();
  console.log('A pending print from another tab required its own explicit retry. Recovering it preserved the current tab’s unsubmitted PDF review.');

  const { page: extras, plans: extraPlans } = await setup({ comparison: true });
  await addPairedExtra(extras);
  await uploadSource(extras);
  await extras.getByText('Add extra cards · included', { exact: true }).click();
  await extras.getByRole('button', { name: 'Clear extra cards' }).click();
  assert.equal((await cardsField(extras).inputValue()).trim(), source);
  assert.equal(await extrasField(extras).inputValue(), '');
  await extras.getByRole('button', { name: 'Undo import' }).click();
  assert.equal(await afterField(extras).inputValue(), handoff.cardText);
  await preview(extras);
  assert.equal(extraPlans.at(-1).additionalCardText, '');
  assert.deepEqual(extraPlans.at(-1).printingOverrides, []);
  assert.deepEqual(extraPlans.at(-1).comparison, handoff.comparison);
  assert.equal(extraPlans.at(-1).listName, handoff.listName);
  console.log('Clearing extras and undoing an import restored the original comparison without reviving discarded token pairs.');

  const { page: typing, plans: typedPlans } = await setup();
  await uploadSource(typing);
  await typing.getByText('Add extra cards', { exact: true }).click();
  await extrasField(typing).fill('1 Clue');
  await extrasField(typing).press('Tab');
  assert.equal(await typing.getByRole('button', { name: 'Undo import' }).count(), 0);
  await extrasField(typing).fill('');
  await preview(typing);
  assert.deepEqual(typedPlans.at(-1).printingOverrides, []);
  assert.equal(typedPlans.at(-1).additionalCardText, '');

  const { page: keyboard, plans: keyboardPlans } = await setup();
  await cardsField(keyboard).fill(source);
  await addPairedExtra(keyboard);
  await keyboard.getByText('Add extra cards · included', { exact: true }).click();
  const pairedInput = extrasField(keyboard);
  await pairedInput.focus();
  await pairedInput.press('ControlOrMeta+a');
  await pairedInput.press('Backspace');
  assert.equal(await pairedInput.inputValue(), '');
  await pairedInput.press('ControlOrMeta+z');
  assert.equal(await pairedInput.inputValue(), original.additionalCardText);
  await pairedInput.press('ControlOrMeta+Shift+z');
  assert.equal(await pairedInput.inputValue(), '');
  await pairedInput.press('ControlOrMeta+z');
  await pairedInput.press('Tab');
  await preview(keyboard);
  assert.equal(keyboardPlans.at(-1).additionalCardText, original.additionalCardText);
  assert.deepEqual(keyboardPlans.at(-1).printingOverrides, original.printingOverrides);
  console.log('Editing extras invalidated import Undo. Native keyboard erase, Undo and Redo retained the exact paired artwork on the open page.');

  const { page: importing } = await setup();
  await importing.getByRole('textbox', { name: /List name/ }).fill('Clear during import');
  const url = '**/api/archidekt/decks/12345/';
  const release = Promise.withResolvers();
  await importing.route(url, async route => {
    await release.promise;
    await route.fulfill({ json: { cards: [{ quantity: 1, card: { name: 'Late import', edition: { editioncode: 'tst' }, collectorNumber: '1' } }] } });
  });
  await importing.getByRole('button', { name: 'Import URL' }).click();
  await importing.getByRole('textbox', { name: 'Cards to print deck URL' }).fill('https://archidekt.com/decks/12345');
  await Promise.all([importing.waitForRequest(url), importing.getByRole('button', { name: 'Import', exact: true }).click()]);
  await acceptReset(importing);
  const finished = importing.waitForEvent('requestfinished', request => request.url().endsWith('/api/archidekt/decks/12345/'));
  release.resolve();
  await finished;
  await importing.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await checkEmpty(importing);
  assert.equal(await importing.getByRole('button', { name: 'Apply import' }).count(), 0);
  console.log('An import that finished after a reset could not repopulate the blank source.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
