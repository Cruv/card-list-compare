import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const { chromium } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');
const dist = process.argv[2];
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const asset = pathname === '/' ? '/index.html' : pathname;
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[extname(asset)];
    if (type) response.setHeader('Content-Type', type);
    response.end(await readFile(join(dist, asset)));
  } catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });

const deck = { id: 12, deck_name: 'Already printed fixture', source_type: 'manual', commanders: '[]', tags: [], paper_snapshot_id: 98 };
const creatorName = 'Goblin Rabblemaster';
const snapshot = { id: 99, created_at: '2026-11-19T02:00:00Z', deck_text: `1 ${creatorName} (M15) [145]` };
const priorSnapshot = { ...snapshot, id: 98, created_at: '2026-11-18T02:00:00Z', deck_text: '1 Sol Ring (C21) [263]' };
const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const artwork = number => ({ normal: `https://cards.scryfall.io/token-fixture/${number}.jpg` });
const token = number => ({ name: 'Goblin', type_line: 'Token Creature — Goblin', layout: 'token', colors: ['R'], power: '1', toughness: '1',
  id: id(number), oracle_id: id(number + 100), set: 'tset', collector_number: String(number), lang: 'en', games: ['paper'], image_uris: artwork(number) });
const firstPage = [token(1), token(2)];
const secondPage = [token(3)];
const creator = { id: id(10), oracle_id: id(11), name: creatorName, set: 'm15', collector_number: '145',
  image_uris: artwork(10), layout: 'normal', all_parts: firstPage.map(printing => ({ id: printing.id, component: 'token' })) };
const capabilities = { canQueue: true, stationConfigured: true, paperSizes: ['letter'], printPresets: [] };
const generator = { available: true, revision: 'token-fixture' };
const station = { online: true, loadedPaperSize: 'letter', supportedRecipeIds: ['household-letter-v6'], duplexVerified: true };
const planHash = 'a'.repeat(64);
const jobId = '11111111-4444-4444-8444-444444444444';
const selectToken = (dialog, number) => dialog.getByRole('checkbox', { name: `Select Goblin (TSET #${number})`, exact: true });
const selectedPrinting = (number, tokenSides) => ({ selectionKey: JSON.stringify(['goblin', 'tset', String(number)]), scryfallId: id(number), tokenSides });

try {
  for (const tracked of [false, true]) {
    const scope = tracked ? '/api/decks/12/print-jobs' : '/api/print-lists/jobs';
    const planPath = tracked ? '/api/decks/12/print-plan' : '/api/print-lists/plan';
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: tracked ? { width: 1280, height: 900 } : { width: 375, height: 700 },
      isMobile: !tracked, hasTouch: !tracked });
    const planRequests = [];
    const createRequests = [];
    let job;
    await page.addInitScript(() => localStorage.setItem('clc-auth-token', 'disposable-token-fixture'));
    try {
      await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname === 'cards.scryfall.io') return route.fulfill({ contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="170" height="240"><rect width="170" height="240" fill="#8f6651"/></svg>' });
        if (url.origin !== origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const send = (json, status = 200) => route.fulfill({ status, json });
        if (url.pathname === '/api/auth/me') return send({ user: { id: 41, username: 'Token fixture' } });
        if (url.pathname === '/api/decks/12') return send({ deck });
        if (url.pathname === '/api/decks/12/snapshots') return send({ snapshots: [snapshot, priorSnapshot] });
        if (url.pathname === '/api/decks/12/snapshots/99') return send({ snapshot });
        if (url.pathname === '/api/decks/12/snapshots/98') return send({ snapshot: priorSnapshot });
        if (url.pathname === '/api/scryfall/cards/search') {
          const first = url.searchParams.get('page') === '1';
          return send({ data: first ? firstPage : secondPage, has_more: first });
        }
        if (url.pathname === '/api/scryfall/cards/collection') {
          const { identifiers } = request.postDataJSON();
          const tokens = firstPage.filter(printing => identifiers.some(identifier => identifier.id === printing.id));
          const includesCreator = identifiers.some(identifier => identifier.id === creator.id || identifier.name === creatorName
            || (identifier.set?.toLowerCase() === 'm15' && identifier.collector_number === '145'));
          return send({ data: [...(includesCreator ? [creator] : []), ...tokens], not_found: [] });
        }
        if (url.pathname === '/api/manasync/print-queue') return send({ items: [] });
        if (url.pathname === `${scope}/activity`) return send({ activeCount: job ? 1 : 0, jobs: job ? [job] : [], watchedJobs: job ? [job] : [],
          watching: false, capabilities, generator, station });
        if (url.pathname === scope && request.method() === 'GET') return send({ jobs: job ? [job] : [], capabilities, generator });
        if (url.pathname === `${scope}/${jobId}`) return send({ job });
        if (url.pathname === planPath) {
          const body = request.postDataJSON();
          planRequests.push(body);
          if (tracked && body.mode === 'changes') {
            const card = { selectionKey: JSON.stringify([creatorName.toLowerCase(), 'm15', '145']), displayName: creatorName,
              setCode: 'm15', collectorNumber: '145', quantity: 1, baseQuantity: 1 };
            return send({ capabilities, generator, plan: { ...body, target: snapshot, source: priorSnapshot, planHash: 'b'.repeat(64),
              cards: [card], resolvedCards: [{ ...card, isDFC: false, errors: [], faces: [] }], totalCopies: 1, ordinaryCopies: 1,
              doubleFacedCopies: 0, readyToGenerate: true } });
          }
          const cards = body.printingOverrides.map((printing, index) => ({ ...printing, displayName: 'Goblin', setCode: 'tset',
            collectorNumber: String(index + 1), quantity: !tracked && index === 0 ? 3 : 1, baseQuantity: 1 }));
          const totalCopies = cards.reduce((sum, card) => sum + card.quantity, 0);
          const resolvedCards = cards.map(card => ({ ...card, errors: [], isDFC: card.tokenSides === 'both',
            faces: (card.tokenSides === 'both' ? ['front', 'back'] : ['front']).map(face => ({ face, name: 'Goblin', status: 'ready', identifier: card.scryfallId })) }));
          return send({ capabilities, generator, plan: { ...body, deckName: deck.deck_name, cards, resolvedCards, totalCopies, readyToGenerate: true,
            ordinaryCopies: tracked ? 0 : totalCopies, doubleFacedCopies: tracked ? totalCopies : 0, planHash,
            ...(tracked ? { target: { id: snapshot.id } } : {}) } });
        }
        if (url.pathname === scope && request.method() === 'POST') {
          const body = request.postDataJSON();
          createRequests.push(body);
          job = { ...body, id: jobId, deckName: 'Tokens batch fixture', state: 'ready', totalCopies: 2, target: { id: snapshot.id },
            manifestSha256: 'b'.repeat(64), createdAt: '2026-11-19T03:00:00Z', updatedAt: '2026-11-19T03:00:00Z', artifacts: [] };
          if (tracked && createRequests.length === 1) return route.abort('failed');
          return send({ job }, 201);
        }
        assert.equal(request.method(), 'GET', `Unexpected write to ${url.pathname}`);
        return send({});
      });

      await page.goto(origin + (tracked ? '/#library/12' : '/#print-list'));
      if (tracked) {
        await page.getByRole('button', { name: 'Print', exact: true }).click();
        const mode = page.getByRole('combobox', { name: 'What to print' });
        assert.equal(await mode.inputValue(), 'changes');
        const review = page.getByRole('region', { name: 'Print list review' });
        await page.getByRole('button', { name: 'Review print list', exact: true }).click();
        await review.getByRole('button', { name: `Remove 1 suggested copy of ${creatorName}` }).click();
        await review.getByRole('button', { name: 'Edit source list' }).click();
        await mode.selectOption('tokens');
        await page.getByRole('checkbox', { name: 'Find tokens from sideboard cards too' }).check();
        await page.getByRole('button', { name: 'Choose tokens', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Print tokens only' });
        assert.equal(await dialog.getByRole('checkbox', { name: 'Print tokens double-sided' }).isChecked(), true);
        await dialog.getByText(`From ${creatorName}`, { exact: true }).first().waitFor();
        await dialog.getByRole('button', { name: 'Select all shown' }).click();
        await dialog.getByRole('button', { name: 'Review 2 tokens' }).click();
        await review.getByRole('heading', { name: 'Review your tokens' }).waitFor();
        assert.equal(await review.getByText(creatorName, { exact: true }).count(), 0);
        const reviewed = planRequests.at(-1);
        assert.equal(reviewed.mode, 'tokens');
        assert.equal(reviewed.targetSnapshotId, snapshot.id);
        assert.equal(reviewed.baselineSnapshotId, undefined);
        assert.equal(reviewed.includeSideboard, true);
        assert.equal(reviewed.additionalCardText, '1 Goblin (tset) [1]\n1 Goblin (tset) [2]');
        assert.deepEqual(reviewed.printingOverrides, [selectedPrinting(1, 'both'), selectedPrinting(2, 'both')]);
        await review.getByRole('button', { name: 'Change tokens' }).click();
        assert.equal(await selectToken(dialog, 1).isChecked(), true);
        assert.equal(await selectToken(dialog, 2).isChecked(), true);
        assert.equal(await dialog.getByRole('checkbox', { name: 'Print tokens double-sided' }).isChecked(), true);
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await review.getByRole('button', { name: 'Edit source list' }).click();
        await mode.selectOption('changes');
        assert.equal(await page.getByRole('checkbox', { name: 'Include sideboard', exact: true }).isChecked(), false);
        await page.getByRole('button', { name: 'Back to review', exact: true }).click();
        await review.getByRole('button', { name: `Remove 1 suggested copy of ${creatorName}` }).waitFor();
        assert.equal(await review.getByRole('button', { name: `Remove 1 suggested copy of ${creatorName}` }).isDisabled(), true);
        await review.getByRole('button', { name: 'Edit source list' }).click();
        await mode.selectOption('tokens');
        await page.getByRole('button', { name: 'Back to review', exact: true }).click();
        await review.getByRole('checkbox', { name: 'Include Cameo registration marks' }).uncheck();
        await review.getByRole('button', { name: 'Generate PDFs', exact: true }).click();
        await page.getByRole('alert').getByText(/Network error/).waitFor();
        await page.reload();
        await page.getByRole('button', { name: 'Print', exact: true }).click();
        const retry = page.getByRole('region', { name: 'Recover print batch request' });
        await retry.getByText(/Tokens only · Snapshot #99/).waitFor();
        await retry.getByRole('button', { name: 'Retry same batch request' }).click();
        const current = page.getByRole('region', { name: 'Current print batch' });
        await current.getByRole('heading', { name: 'Tokens batch fixture' }).waitFor();
        assert.equal(await current.getByRole('button', { name: 'Confirm usable copies' }).count(), 0);
        assert.equal(createRequests.length, 2);
        assert.deepEqual(createRequests[0], createRequests[1]);
        assert.equal(createRequests[0].mode, 'tokens');
        assert.equal(createRequests[0].expectedPlanHash, planHash);
        assert.equal(createRequests[0].queueOnReady, false);
        assert.equal(createRequests[0].registrationMarks, false);
        assert.equal(createRequests[0].additionalCardText, reviewed.additionalCardText);
        assert.deepEqual(createRequests[0].printingOverrides, reviewed.printingOverrides);
        await page.getByRole('button', { name: 'Prepare', exact: true }).click();
        await mode.selectOption('changes');
        assert.equal(await page.getByRole('checkbox', { name: 'Exclude basic lands' }).isChecked(), true);
        await page.getByRole('button', { name: 'Review print list', exact: true }).click();
        assert.equal(await review.getByRole('checkbox', { name: 'Include Cameo registration marks' }).isChecked(), true);
        console.log('Tracked Chrome reviewed only the latest saved deck’s selected tokens, preserved the checked sides and exact variants, and generated PDFs without a deck confirmation action.');
      } else {
        const open = page.getByRole('button', { name: 'Add tokens', exact: true });
        await open.click();
        const dialog = page.getByRole('dialog', { name: 'Add tokens' });
        const sides = dialog.getByRole('checkbox', { name: 'Print tokens double-sided' });
        assert.equal(await sides.isChecked(), true);
        await dialog.getByRole('searchbox', { name: 'Search tokens' }).fill('Goblin');
        await dialog.getByRole('button', { name: 'Search', exact: true }).click();
        await selectToken(dialog, 1).focus();
        await page.keyboard.press('Space');
        const copies = dialog.getByRole('spinbutton', { name: 'Copies of Goblin (TSET #1)' });
        assert.equal(await copies.inputValue(), '1');
        await copies.fill('3');
        await dialog.getByRole('button', { name: 'Select all shown' }).click();
        await dialog.getByRole('button', { name: 'Next page' }).click();
        await selectToken(dialog, 3).waitFor();
        await dialog.getByRole('button', { name: 'Select all shown' }).click();
        assert.equal(await dialog.getByRole('button', { name: 'Add 5 tokens' }).isEnabled(), true);
        await dialog.getByRole('button', { name: 'Clear shown' }).click();
        assert.equal(await selectToken(dialog, 3).isChecked(), false);
        assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
        await sides.uncheck();
        await dialog.getByRole('button', { name: 'Add 4 tokens' }).click();
        assert.equal(await page.getByRole('textbox', { name: 'Cards to print' }).inputValue(), '3 Goblin (tset) [1]\n1 Goblin (tset) [2]');
        await page.getByRole('button', { name: 'Review print list', exact: true }).click();
        await page.getByRole('region', { name: 'Print list review' }).waitFor();
        assert.deepEqual(planRequests[0].printingOverrides, [selectedPrinting(1, 'front'), selectedPrinting(2, 'front')]);
        console.log('Mobile Chrome preserved different token printings, optional copies and off-page selections when clearing results, and sent the unchecked front-only option in the review.');
      }
    } finally { await page.close(); }
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
