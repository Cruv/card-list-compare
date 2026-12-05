import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const { chromium } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');
const dist = process.argv[2], baseline = process.argv.includes('--baseline');
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  try {
    const file = path === '/' ? '/index.html' : path;
    const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' }[extname(file)];
    if (mime) res.setHeader('Content-Type', mime);
    res.end(await readFile(join(dist, file)));
  } catch { res.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const draftKey = 'clc-print-list-draft:41', backupKey = 'clc-print-list-previous-draft:41';
const intentKey = 'clc-print-job-request:41:adhoc', paperKey = 'clc-print-paper-default:41';
const otherDraft = 'clc-print-list-draft:88', handoffKey = 'clc-print-comparison-handoff';
const id = '11111111-1234-4000-8000-123456789012';
const original = { listName: 'Saved manual list', cardText: '1 Island', additionalCardText: '1 Treasure (TSET) [1]',
  comparison: { mode: 'changes', beforeText: '1 Wastes' }, replacePrintings: true, includeSideboard: true, excludeBasicLands: false,
  removedCards: [{ key: 'removed', name: 'Removed card', quantity: 2 }], excludedCards: ['removed'],
  printingOverrides: [{ selectionKey: '["treasure","tset","1"]', scryfallId: id, tokenSides: 'front',
    tokenBacks: [{ selectionKey: '["vampire","tset","2"]', scryfallId: '22222222-1234-4000-8000-123456789012', quantity: 1 }] }] };
const source = '1 Sol Ring (C21) [263] *F*', newSource = '1 Opt (ELD) [59]';
const backup = { ...original, listName: 'Replaced list', cardText: '1 Mountain' };
const handoff = { id: 'staged-comparison', userId: '41', listName: 'Compared lists', cardText: '1 Forest',
  comparison: { beforeText: '1 Plains', mode: 'changes' } };
const capabilities = { canQueue: false, paperSizes: ['letter'], printPresets: ['crowned-a4'] };
const generator = { available: true, revision: 'disposable' };

async function setup({ comparison = false, mobile = false, loseResponse = false, initialDraft = original } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    hasTouch: mobile, isMobile: mobile });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(({ values, handoff }) => {
    if (sessionStorage.getItem('fixture-loaded')) return;
    sessionStorage.setItem('fixture-loaded', '1');
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
    if (handoff) sessionStorage.setItem(handoff[0], JSON.stringify(handoff[1]));
  }, { values: { 'clc-auth-token': 'disposable-user-41', [paperKey]: 'crowned-a4', [draftKey]: JSON.stringify(initialDraft),
    [backupKey]: JSON.stringify(backup), [otherDraft]: JSON.stringify(backup) }, handoff: comparison ? [handoffKey, handoff] : null });
  const plans = [], creates = [];
  let job;
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const send = (json, status = 200) => route.fulfill({ status, json });
    if (url.pathname === '/api/auth/me') return send({ user: { id: 41, username: 'Manual print fixture' } });
    const jobs = '/api/print-lists/jobs';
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
  return { page, plans, creates };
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
  const draft = JSON.parse(await storage(page, draftKey)) || {};
  for (const key of ['listName', 'cardText', 'additionalCardText']) assert.equal(draft[key] || '', '');
  for (const key of ['printingOverrides', 'excludedCards', 'removedCards']) assert.deepEqual(draft[key] || [], []);
  assert.equal(draft.comparison ?? null, null);
  assert.equal(await storage(page, backupKey), null);
  assert.equal(await storage(page, paperKey), 'crowned-a4');
  assert.equal(await storage(page, otherDraft), JSON.stringify(backup));
};

try {
  const { page, plans, creates } = await setup({ mobile: true, loseResponse: true });
  await uploadSource(page);
  await page.getByText('Add extra cards · included', { exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: 'Extra cards to print' }).inputValue(), original.additionalCardText);
  await page.reload();
  assert.equal((await page.getByRole('textbox', { name: 'Cards to print deck list', exact: true }).inputValue()).trim(), source);
  const imported = JSON.parse(await storage(page, draftKey));
  assert.equal(imported.additionalCardText, original.additionalCardText);
  assert.deepEqual(imported.printingOverrides, original.printingOverrides);
  if (baseline) {
    await page.getByRole('button', { name: 'Batches', exact: true }).click();
    await page.getByRole('button', { name: 'Prepare another batch' }).click();
    assert.equal((await page.getByRole('textbox', { name: 'Cards to print deck list', exact: true }).inputValue()).trim(), source);
    await page.getByText('Add extra cards · included', { exact: true }).click();
    assert.equal(await page.getByRole('textbox', { name: 'Extra cards to print' }).inputValue(), original.additionalCardText);
    assert.equal(await start(page).count(), 0);
    console.log('Baseline Chrome reproduced Prepare another batch retaining the previous import and paired extras with no fresh-list action.');
  } else {
    await page.getByRole('button', { name: 'Review print list' }).click();
    await page.getByRole('region', { name: 'Print list review' }).waitFor();
    await start(page).click();
    await confirm(page).getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('region', { name: 'Print list review' }).waitFor();
    assert.deepEqual(JSON.parse(await storage(page, draftKey)).printingOverrides, original.printingOverrides);

    await page.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
    await page.getByRole('region', { name: 'Recover print batch request' }).waitFor();
    assert.ok(await start(page).isDisabled());
    await page.reload();
    const retry = page.getByRole('button', { name: 'Retry same batch request' });
    await retry.waitFor();
    assert.ok(await start(page).isDisabled());
    const intent = JSON.parse(await storage(page, intentKey));
    assert.equal(intent.idempotencyKey, creates[0].idempotencyKey);
    await retry.click();
    const saved = page.getByRole('region', { name: 'Current print batch' });
    await saved.getByRole('heading', { name: original.listName }).waitFor();
    assert.deepEqual(creates, [intent, intent]);
    await page.goto(origin + '/#print-list?batch=' + id);
    await page.reload();
    await saved.getByRole('heading', { name: original.listName }).waitFor();
    await acceptReset(page);
    assert.equal(new URL(page.url()).hash, '#print-list');
    await checkEmpty(page);
    await page.reload();
    await checkEmpty(page);
    await page.getByRole('textbox', { name: 'Cards to print deck list', exact: true }).fill(newSource);
    await page.getByRole('button', { name: 'Review print list' }).click();
    await page.getByRole('region', { name: 'Print list review' }).waitFor();
    const next = plans.at(-1);
    assert.equal(next.cardText, newSource);
    assert.equal(next.additionalCardText || '', '');
    assert.deepEqual(next.printingOverrides || [], []);
    assert.deepEqual(next.excludedCards || [], []);
    assert.equal(next.comparison ?? null, null);
    assert.equal(next.printPreset, 'crowned-a4');
    await page.getByRole('button', { name: /^Batches/ }).click();
    await saved.getByRole('heading', { name: original.listName }).waitFor();
    assert.equal(creates.length, 2);
    console.log('Mobile Chrome cleared the source, paired extras and old selections after generation. Reload and a new preview were clean, the saved batch stayed accessible, and a lost create response kept its original retry key.');

    const { page: comparison } = await setup({ comparison: true });
    await comparison.getByRole('region', { name: 'Print compared lists' }).waitFor();
    await acceptReset(comparison);
    await checkEmpty(comparison);
    assert.equal(await comparison.evaluate(k => sessionStorage.getItem(k), handoffKey), null);
    await comparison.reload();
    await checkEmpty(comparison);
    console.log('Chrome cleared the previous draft and comparison handoff for only the current owner.');

    const { page: concurrent } = await setup();
    await start(concurrent).click();
    await confirm(concurrent).waitFor();
    const otherTab = await concurrent.context().newPage();
    await otherTab.route('**/other-tab', route => route.fulfill({ contentType: 'text/html', body: '<title>Second tab</title>' }));
    await otherTab.goto(origin + '/other-tab');
    await otherTab.evaluate(([key, saved]) => localStorage.setItem(key, JSON.stringify(saved)), [intentKey, intent]);
    await confirm(concurrent).getByRole('button', { name: 'Start new list' }).click();
    await concurrent.getByRole('alert').filter({ hasText: /batch request is pending/ }).waitFor();
    assert.equal(await concurrent.getByRole('textbox', { name: 'After list deck list' }).inputValue(), original.cardText);
    assert.deepEqual(JSON.parse(await storage(concurrent, intentKey)), intent);
    await otherTab.close();
    console.log('A batch request saved by another tab during confirmation protected both the request and the draft.');

    const { page: extras } = await setup();
    await uploadSource(extras);
    await extras.getByText('Add extra cards · included', { exact: true }).click();
    await extras.getByRole('button', { name: 'Clear extra cards' }).click();
    const cleared = JSON.parse(await storage(extras, draftKey));
    assert.equal(cleared.cardText.trim(), source);
    assert.equal(cleared.additionalCardText, '');
    assert.deepEqual(cleared.printingOverrides, []);
    await extras.getByRole('button', { name: 'Undo import' }).click();
    await extras.reload();
    assert.equal(await extras.getByRole('textbox', { name: 'After list deck list' }).inputValue(), original.cardText);
    const remaining = JSON.parse(await storage(extras, draftKey));
    assert.equal(remaining.additionalCardText, '');
    assert.deepEqual(remaining.printingOverrides, []);
    assert.deepEqual(remaining.comparison, original.comparison);
    assert.equal(remaining.listName, original.listName);
    assert.equal(remaining.includeSideboard, true);
    console.log('Clearing extras kept the imported source. Undo restored the comparison without reviving discarded extras or paired artwork, including after reload.');

    const { page: typing } = await setup();
    await uploadSource(typing);
    await typing.getByRole('button', { name: 'Undo import' }).waitFor();
    await typing.getByText('Add extra cards · included', { exact: true }).click();
    const input = typing.getByRole('textbox', { name: 'Extra cards to print' });
    await input.fill(original.additionalCardText + '\n1 Clue (TSET) [3]');
    await input.press('Tab');
    assert.equal(await typing.getByRole('button', { name: 'Undo import' }).count(), 0);
    await input.fill('');
    await typing.reload();
    assert.equal((await typing.getByRole('textbox', { name: 'Cards to print deck list' }).inputValue()).trim(), source);
    assert.deepEqual(JSON.parse(await storage(typing, draftKey)).printingOverrides, []);
    console.log('Adding a new extra invalidated the earlier import Undo. Deleting all extras manually removed their stale token pairing after reload.');

    const { page: keyboard } = await setup();
    await keyboard.getByText('Add extra cards · included', { exact: true }).click();
    const pairedInput = keyboard.getByRole('textbox', { name: 'Extra cards to print' });
    async function checkPairedExtra(present) {
      const saved = JSON.parse(await storage(keyboard, draftKey));
      const expected = present ? original.additionalCardText : '';
      assert.equal(await pairedInput.inputValue(), expected);
      assert.equal(saved.additionalCardText, expected);
      assert.deepEqual(saved.printingOverrides, present ? original.printingOverrides : []);
    }
    await pairedInput.focus();
    await pairedInput.press('ControlOrMeta+a');
    await pairedInput.press('Backspace');
    await checkPairedExtra(false);
    await pairedInput.press('ControlOrMeta+z');
    await checkPairedExtra(true);
    await pairedInput.press('ControlOrMeta+Shift+z');
    await checkPairedExtra(false);
    await pairedInput.press('ControlOrMeta+z');
    await pairedInput.press('Tab');
    assert.ok(await pairedInput.evaluate(el => document.activeElement !== el));
    await checkPairedExtra(true);
    await keyboard.reload();
    await keyboard.getByText('Add extra cards · included', { exact: true }).click();
    await checkPairedExtra(true);
    console.log('Native keyboard erase, Undo, Redo and Undo preserved both exact token printings and paired quantities through blur and reload.');

    const { page: importing } = await setup({ initialDraft: { ...original, comparison: null, cardText: '' } });
    // A reset to the same empty string still has to invalidate an in-flight import.
    const url = '**/api/archidekt/decks/12345/';
    const release = Promise.withResolvers();
    await importing.route(url, async route => {
      await release.promise;
      await route.fulfill({ json: { cards: [{ quantity: 1, card: { name: 'Late import' } }] } });
    });
    await importing.getByRole('button', { name: 'Import URL' }).click();
    await importing.getByRole('textbox', { name: 'Cards to print deck URL' }).fill('https://archidekt.com/decks/12345');
    await Promise.all([
      importing.waitForRequest(url),
      importing.getByRole('button', { name: 'Import', exact: true }).click(),
    ]);
    await acceptReset(importing);
    const finished = importing.waitForEvent('requestfinished', request => request.url().endsWith('/api/archidekt/decks/12345/'));
    release.resolve();
    await finished;
    await importing.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await checkEmpty(importing);
    assert.equal(await importing.getByRole('button', { name: 'Apply import' }).count(), 0);
    console.log('An import that finished after a reset could not reopen its preview or repopulate the blank source.');
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
