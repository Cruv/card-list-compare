// White text on individual cards: the call-out for thin text, the toggle, saving with the deck and the request.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
const { chromium } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');

const dist = process.argv[2];
const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, 'http://localhost');
    const file = pathname === '/' ? '/index.html' : pathname;
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[extname(file)];
    if (type) response.setHeader('Content-Type', type);
    response.end(await readFile(join(dist, file)));
  } catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

/** A dark card with six lines of white H shapes. */
function picture(stroke) {
  const width = 488, height = 680, rows = Buffer.alloc((width + 1) * height, 30);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  const fill = (left, top, w, h) => { for (let y = top; y < top + h; y++) rows.fill(255, y * (width + 1) + 1 + left, y * (width + 1) + 1 + left + w); };
  for (let line = 0; line < 6; line++) for (let letter = 0; letter < 30; letter++) {
    const x = 40 + letter * 13, y = 430 + line * 22;
    fill(x, y, stroke, 11); fill(x + 5 + stroke, y, stroke, 11); fill(x, y + 5, 5 + stroke, stroke);
  }
  const chunk = (type, content) => {
    const bytes = Buffer.alloc(12 + content.length);
    bytes.writeUInt32BE(content.length); bytes.write(type, 4); content.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0]);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const pictures = { thin: picture(1), regular: picture(3) };

const ids = Object.fromEntries(['Kratos, Stoic Father', 'Aloy, Savior', 'Sol Ring', 'Custom Card', 'Treasure'].map((name, index) => [name, `${index + 1}`.repeat(8) + '-0000-4000-8000-000000000000']));
const [kratos, aloy, solRing, custom, treasure] = Object.keys(ids);
const clue = 'cccccccc-0000-4000-8000-000000000000';
const face = name => name === custom ? { face: 'front', status: 'ready', source: 'saved-mpc', identifier: 'custom' }
  : { face: 'front', status: 'ready', source: 'scryfall', identifier: ids[name], thumbnailUrl: `https://cards.scryfall.io/${name === solRing || name === treasure ? 'regular' : 'thin'}/${ids[name]}.png` };
const cards = Object.keys(ids).map((displayName, index) => ({ selectionKey: `card-${index}`, displayName, quantity: 1, baseQuantity: 1, setCode: 'sld', collectorNumber: `${index}` }));
const resolvedCards = cards.map(card => ({ ...card, scryfallId: ids[card.displayName], isDFC: false, errors: [],
  // This Treasure has another token on its back.
  faces: [face(card.displayName), ...(card.displayName === treasure ? [{ ...face(solRing), face: 'back', sourceFace: 'front', name: 'Clue', identifier: clue }] : [])] }));
const snapshot = { id: 99, created_at: '2026-12-24T02:00:00Z', deck_text: cards.map(card => `1 ${card.displayName}`).join('\n') };
const generator = { available: true, revision: 'fixture' };
const planHash = 'a'.repeat(64), jobId = '22222222-4444-4444-8444-444444444444';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const [width, printPreset, supported] of [[1280, 'dahle-a4-punch', true], [320, 'dahle-letter-punch', true], [1280, 'dahle-a4-punch', false], [1280, 'crowned-a4', true]]) {
    const capabilities = { canQueue: false, paperSizes: ['letter'], printPresets: ['crowned-a4', 'dahle-a4-punch', 'dahle-letter-punch'],
      foilProfiles: [], textProfiles: ['light-v1', 'medium-v1'], ...(supported ? { textChoices: true } : {}) };
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width, height: 844 } });
    page.setDefaultTimeout(8000);
    const saves = [], creates = [], saved = new Map();
    let job, failSaves = false, planRequests = 0, holdSave;
    const pictureReads = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(preset => {
      localStorage.setItem('clc-auth-token', 'card-text-fixture');
      localStorage.setItem('clc-print-paper-default:41', preset);
    }, printPreset);
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      const send = (json, status = 200) => route.fulfill({ status, json });
      if (url.hostname === 'cards.scryfall.io') {
        if (request.headers().origin) pictureReads.push(path);
        return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: pictures[path.split('/')[1]] });
      }
      if (url.origin !== origin) return route.abort();
      if (!path.startsWith('/api/')) return route.continue();
      if (path === '/api/auth/me') return send({ user: { id: 41, username: 'Fixture' } });
      if (path === '/api/decks/12') return send({ deck: { id: 12, deck_name: 'Fixture deck', source_type: 'manual', commanders: '[]', tags: [] } });
      if (path === '/api/decks/12/snapshots') return send({ snapshots: [snapshot] });
      if (path === '/api/decks/12/snapshots/99') return send({ snapshot });
      if (path === '/api/scryfall/cards/collection') return send({ data: [], not_found: [] });
      if (path === '/api/manasync/print-queue') return send({ items: [] });
      const textChoices = [...saved].map(([scryfallId, textProfile]) => ({ scryfallId, textProfile }));
      if (path === '/api/decks/12/print-text') {
        const { choices } = request.postDataJSON();
        saves.push(choices);
        await holdSave?.promise;
        if (failSaves) return send({ error: 'Synthetic failure' }, 500);
        for (const choice of choices) saved.set(choice.scryfallId, choice.textProfile);
        return send({ textChoices: [...saved].map(([scryfallId, textProfile]) => ({ scryfallId, textProfile })) });
      }
      if (path === '/api/decks/12/print-plan') {
        planRequests++;
        return send({ plan: { ...request.postDataJSON(), deckName: 'Fixture deck', cards, resolvedCards, ordinaryCopies: 4, doubleFacedCopies: 1,
          totalCopies: 5, readyToGenerate: true, planHash, target: { id: 99 } }, ...(supported ? { textChoices } : {}), capabilities, generator });
      }
      if (path === '/api/decks/12/print-jobs' && request.method() === 'POST') {
        const body = request.postDataJSON();
        creates.push(body);
        job = { ...body, id: jobId, state: 'ready', mode: 'full', deckName: 'Fixture batch', totalCopies: 5, artifacts: [], manifestSha256: planHash,
          createdAt: '2026-12-24T03:00:00Z', updatedAt: '2026-12-24T03:01:00Z' };
        return send({ job }, 202);
      }
      if (path === '/api/decks/12/print-jobs/activity') return send({ activeCount: 0, jobs: job ? [job] : [], watchedJobs: [], watching: false, capabilities, generator, station: null });
      if (path === '/api/decks/12/print-jobs') return send({ jobs: job ? [job] : [], capabilities, generator });
      if (path === `/api/decks/12/print-jobs/${jobId}`) return send({ job });
      assert.equal(request.method(), 'GET', `Unexpected write to ${path}`);
      return send({});
    });
    const review = page.getByRole('region', { name: 'Print list review' });
    const toggle = name => review.getByRole('checkbox', { name: `Thicken white text on ${name}`, exact: true });
    const notice = review.getByText(/may be hard to read in print/);
    const open = async () => {
      await page.goto(`${origin}/#library/12`); await page.reload();
      await page.getByRole('button', { name: 'Print', exact: true }).click();
      await page.getByRole('button', { name: 'Review print list', exact: true }).click();
      await review.getByText('Custom Card').first().waitFor();
    };
    await open();
    if (!supported || printPreset === 'crowned-a4') {
      await page.waitForTimeout(400);
      assert.equal(await review.getByRole('checkbox', { name: /Thicken white text/ }).count(), 0);
      assert.equal(await notice.count(), 0);
      assert.deepEqual(pictureReads, []);
      await review.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
      await page.getByRole('region', { name: 'Current print batch' }).waitFor();
      assert.equal(Object.hasOwn(creates[0], 'textChoices'), false);
      await page.close();
      continue;
    }

    // Only cards with thin text are named. Saved MPC art has no toggle.
    await page.waitForFunction(() => document.querySelectorAll('.print-thin-text-badge').length === 2);
    assert.match(await notice.innerText(), /on Kratos, Stoic Father; Aloy, Savior\.$/);
    assert.equal(await toggle(solRing).count(), 1);
    assert.equal(await toggle(custom).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);

    await toggle(kratos).check();
    assert.match(await notice.innerText(), /on Aloy, Savior\.$/);
    await review.getByRole('combobox', { name: `White text strength for ${kratos}` }).selectOption('medium-v1');
    await review.getByRole('button', { name: 'Leave as is' }).click();
    await notice.waitFor({ state: 'detached' });
    failSaves = true;
    await toggle(solRing).check();
    await review.getByText(/could not be saved with this deck/).waitFor();
    assert.equal(await toggle(solRing).isChecked(), true);
    failSaves = false;
    await review.getByRole('combobox', { name: `White text strength for ${solRing}` }).selectOption('medium-v1');
    await review.getByText(/could not be saved with this deck/).waitFor({ state: 'detached' });
    assert.deepEqual(saves, [[kratos, 'light-v1'], [kratos, 'medium-v1'], [aloy, 'standard'], [solRing, 'light-v1'], [solRing, 'medium-v1']]
      .map(([name, textProfile]) => [{ scryfallId: ids[name], textProfile }]));
    const overflow = await review.locator('.print-review-card').evaluateAll(rows => rows.flatMap(row => [...row.querySelectorAll('.print-card-text *')]
      .filter(item => item.getBoundingClientRect().right > row.getBoundingClientRect().right)).length);
    assert.equal(overflow, 0, 'the toggle stays inside its card');

    // Each side of a paired token keeps its own choice.
    await toggle(`${treasure} (front)`).waitFor();
    await toggle('Clue (back)').check();
    assert.equal(await toggle(`${treasure} (front)`).isChecked(), false);

    // A review waits for the last choice to be saved, so its answer cannot bring back the old one.
    holdSave = Promise.withResolvers();
    await toggle('Clue (back)').uncheck();
    await review.getByRole('checkbox', { name: /Include strip cut lines/ }).uncheck();
    const planned = planRequests;
    await review.getByRole('button', { name: 'Review updated list' }).click();
    await page.waitForTimeout(300);
    assert.equal(planRequests, planned);
    holdSave.resolve(); holdSave = null;
    await review.getByRole('button', { name: 'Generate PDFs', exact: true }).waitFor();
    assert.equal(planRequests, planned + 1);
    assert.equal(await toggle('Clue (back)').isChecked(), false);
    assert.deepEqual(saves.slice(-2), ['light-v1', 'standard'].map(textProfile => [{ scryfallId: clue, textProfile }]));

    // The next visit starts from the saved choices and does not ask again.
    await open();
    await page.waitForFunction(() => document.querySelectorAll('.print-thin-text-badge').length === 2);
    assert.deepEqual([await toggle(kratos).isChecked(), await toggle(aloy).isChecked(), await toggle(solRing).isChecked()], [true, false, true]);
    assert.equal(await notice.count(), 0);
    await toggle(solRing).uncheck();
    await review.getByText(/White text thickened on 1 card/).waitFor();
    await review.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
    await page.getByRole('region', { name: 'Current print batch' }).getByText(/White text thickened on 1 card/).waitFor();
    assert.equal(creates.length, 1);
    assert.equal(creates[0].expectedPlanHash, planHash);
    assert.deepEqual(creates[0].textChoices, [{ scryfallId: ids[kratos], textProfile: 'medium-v1' }]);
    assert.equal(creates[0].textProfile, undefined);

    // One setting for every card replaces the individual ones for that batch.
    await open();
    await review.getByRole('combobox', { name: 'Small white text', exact: true }).selectOption('light-v1');
    assert.equal(await toggle(kratos).count(), 0);
    await review.getByRole('button', { name: 'Review updated list' }).click();
    await review.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('[aria-label="Print list review"]'));
    assert.equal(creates[1].textProfile, 'light-v1');
    assert.equal(Object.hasOwn(creates[1], 'textChoices'), false);
    assert.deepEqual(errors, []);
    await page.close();
  }
  // A pasted list keeps its choices when a recovered request is rejected.
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  const capabilities = { canQueue: false, paperSizes: ['letter'], printPresets: ['dahle-a4-punch'], foilProfiles: [], textProfiles: ['light-v1', 'medium-v1'], textChoices: true };
  const creates = [];
  await page.addInitScript(() => {
    localStorage.setItem('clc-auth-token', 'card-text-fixture');
    localStorage.setItem('clc-print-paper-default:41', 'dahle-a4-punch');
  });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    const send = (json, status = 200) => route.fulfill({ status, json });
    if (url.hostname === 'cards.scryfall.io') return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: pictures[path.split('/')[1]] });
    if (url.origin !== origin) return route.abort();
    if (!path.startsWith('/api/')) return route.continue();
    if (path === '/api/auth/me') return send({ user: { id: 41, username: 'Fixture' } });
    if (path === '/api/print-lists/plan') return send({ plan: { ...request.postDataJSON(), cards, resolvedCards, ordinaryCopies: 4, doubleFacedCopies: 1, totalCopies: 5, readyToGenerate: true, planHash }, capabilities, generator });
    if (path === '/api/print-lists/jobs' && request.method() === 'POST') {
      creates.push(request.postDataJSON());
      return creates.length === 1 ? route.abort('failed') : send({ error: 'The reviewed list changed' }, 409);
    }
    if (path.startsWith('/api/print-lists/jobs')) return send({ activeCount: 0, jobs: [], watchedJobs: [], watching: false, capabilities, generator, station: null });
    assert.equal(request.method(), 'GET', `Unexpected write to ${path}`);
    return send({ items: [] });
  });
  const review = page.getByRole('region', { name: 'Print list review' }), toggle = review.getByRole('checkbox', { name: `Thicken white text on ${kratos}`, exact: true });
  await page.goto(`${origin}/#print-list`);
  await page.getByRole('textbox', { name: 'Cards to print' }).fill(snapshot.deck_text);
  await page.getByRole('button', { name: 'Review print list', exact: true }).click();
  await toggle.check();
  await review.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
  await page.getByRole('region', { name: 'Recover print batch request' }).waitFor();
  await page.reload();
  await page.getByRole('region', { name: 'Recover print batch request' }).getByRole('button', { name: 'Retry same batch request' }).click();
  await page.getByText('The reviewed list changed').first().waitFor();
  assert.deepEqual(creates[1], creates[0]);
  await page.getByRole('button', { name: /^Review (print|updated) list$/ }).first().click();
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), true);

  await page.close();

  // A comparison opened from a deck uses and updates the choices saved with that deck. A replaced list does not.
  for (const width of [1280, 320]) {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width, height: 900 } });
    page.setDefaultTimeout(8000);
    const saved = new Map([[ids[kratos], 'medium-v1']]), saves = [], creates = [], errors = [];
    let failReads = false, failSaves = false, reads = 0, job;
    const section = cardsIn => ({ cardsIn, cardsOut: [], quantityChanges: [], printingChanges: [], unchangedCount: 1, totalUniqueCards: 5 });
    const versions = [snapshot, { ...snapshot, id: 98, created_at: '2026-12-23T02:00:00Z', deck_text: '1 Kratos, Stoic Father' }];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem('clc-auth-token', 'card-text-fixture');
      localStorage.setItem('clc-print-paper-default:41', 'dahle-a4-punch');
    });
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      const send = (json, status = 200) => route.fulfill({ status, json });
      if (url.hostname === 'cards.scryfall.io') return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: pictures[path.split('/')[1]] });
      if (url.origin !== origin) return route.abort();
      if (!path.startsWith('/api/')) return route.continue();
      if (path === '/api/auth/me') return send({ user: { id: 41, username: 'Fixture' } });
      if (path === '/api/decks/12') return send({ deck: { id: 12, deck_name: 'Fixture deck', source_type: 'manual', commanders: '[]', tags: [] } });
      if (path === '/api/decks/12/snapshots') return send({ snapshots: versions });
      if (path === '/api/decks/12/changelog') return send({ before: versions[1], after: versions[0], diff: { mainboard: section([{ name: solRing, quantity: 1, setCode: 'sld', collectorNumber: '2' }]), sideboard: section([]), hasSideboard: false, commanders: [] } });
      if (path === '/api/scryfall/cards/collection') return send({ data: [], not_found: [] });
      const textChoices = () => [...saved].map(([scryfallId, textProfile]) => ({ scryfallId, textProfile }));
      if (path === '/api/decks/12/print-text') {
        if (request.method() === 'GET') { reads++; return failReads ? send({ error: 'Synthetic failure' }, 500) : send({ textChoices: textChoices() }); }
        const { choices } = request.postDataJSON();
        saves.push(choices);
        if (failSaves) return send({ error: 'Synthetic failure' }, 500);
        for (const choice of choices) saved.set(choice.scryfallId, choice.textProfile);
        return send({ textChoices: textChoices() });
      }
      if (path === '/api/print-lists/plan') return send({ plan: { ...request.postDataJSON(), cards, resolvedCards, ordinaryCopies: 4, doubleFacedCopies: 1, totalCopies: 5, readyToGenerate: true, planHash }, capabilities, generator });
      if (path === '/api/print-lists/jobs' && request.method() === 'POST') {
        creates.push(request.postDataJSON());
        job = { ...creates.at(-1), id: jobId, state: 'ready', deckName: 'Fixture batch', totalCopies: 5, artifacts: [], manifestSha256: planHash, createdAt: '2026-12-24T03:00:00Z', updatedAt: '2026-12-24T03:01:00Z' };
        return send({ job }, 202);
      }
      if (path === `/api/print-lists/jobs/${jobId}`) return send({ job });
      if (path.startsWith('/api/print-lists/jobs')) return send({ activeCount: 0, jobs: job ? [job] : [], watchedJobs: [], watching: false, capabilities, generator, station: null });
      assert.equal(request.method(), 'GET', `Unexpected write to ${path}`);
      return send({ items: [], snapshots: versions });
    });
    const review = page.getByRole('region', { name: 'Print list review' });
    const toggle = name => review.getByRole('checkbox', { name: `Thicken white text on ${name}`, exact: true });
    const reviewList = async () => {
      await page.getByRole('button', { name: 'Review print list', exact: true }).click();
      await toggle(kratos).waitFor();
    };
    const openComparison = async () => {
      await page.goto(`${origin}/#library/12`);
      await page.getByRole('button', { name: 'Changes', exact: true }).click();
      await page.getByRole('combobox', { name: 'Select older version' }).selectOption('98');
      await page.getByRole('combobox', { name: 'Select newer version' }).selectOption('99');
      await page.getByRole('button', { name: 'Compare versions', exact: true }).click();
      await page.locator('.deck-page-inline-diff').getByRole('button', { name: 'Print cards', exact: true }).click();
      await page.getByText('From Compare', { exact: true }).waitFor();
    };
    const strength = name => review.getByRole('combobox', { name: `White text strength for ${name}` });

    await openComparison();
    await reviewList();
    assert.equal(await strength(kratos).inputValue(), 'medium-v1');
    assert.equal(await toggle(aloy).isChecked(), false);
    await toggle(aloy).check();
    await toggle(aloy).uncheck();
    await toggle(solRing).check();
    await strength(solRing).selectOption('medium-v1');
    await review.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
    await page.getByRole('region', { name: 'Current print batch' }).waitFor();
    assert.deepEqual(saves, [[aloy, 'light-v1'], [aloy, 'standard'], [solRing, 'light-v1'], [solRing, 'medium-v1']]
      .map(([name, textProfile]) => [{ scryfallId: ids[name], textProfile }]));
    assert.deepEqual(creates[0].textChoices, [kratos, solRing].map(name => ({ scryfallId: ids[name], textProfile: 'medium-v1' })));
    assert.equal(Object.hasOwn(creates[0], 'deckId'), false);

    // The next comparison remembers them. If they cannot be read, the review says so and still works.
    failReads = true;
    await openComparison();
    await reviewList();
    await review.getByText(/saved with this deck could not be loaded/).waitFor();
    assert.equal(await toggle(solRing).isChecked(), false);
    failReads = false;
    await review.getByRole('checkbox', { name: /Include strip cut lines/ }).uncheck();
    await review.getByRole('button', { name: 'Review updated list' }).click();
    await review.getByText(/saved with this deck could not be loaded/).waitFor({ state: 'detached' });
    assert.equal(await strength(solRing).inputValue(), 'medium-v1');

    // Editing the source list ends the link, so later choices stay with the batch. Another comparison starts from the deck again.
    failSaves = true;
    await toggle(solRing).uncheck();
    await review.getByText(/could not be saved with this deck/).waitFor();
    failSaves = false;
    // Another review keeps the unsaved choice and says it is still unsaved.
    await review.getByRole('checkbox', { name: /Include strip cut lines/ }).check();
    await review.getByRole('button', { name: 'Review updated list' }).click();
    await review.getByRole('button', { name: 'Generate PDFs', exact: true }).waitFor();
    await review.getByText(/could not be saved with this deck/).waitFor();
    assert.equal(await toggle(solRing).isChecked(), false);
    const before = saves.length, readsBefore = reads;
    await review.getByRole('button', { name: 'Edit source list', exact: true }).click();
    await page.getByRole('textbox', { name: 'After list' }).fill('1 Sol Ring');
    await reviewList();
    assert.equal(await review.getByText(/could not be saved with this deck/).count(), 0);
    await toggle(kratos).uncheck();
    assert.deepEqual([saves.length, reads], [before, readsBefore]);
    await openComparison();
    await reviewList();
    assert.deepEqual([await strength(kratos).inputValue(), await strength(solRing).inputValue()], ['medium-v1', 'medium-v1']);
    assert.deepEqual(errors, []);
    await page.close();
  }

  console.log('Individual white text choices passed on desktop, 320 px, an older server, another layout and deck comparisons.');
} finally {
  await browser.close();
  server.close();
}
