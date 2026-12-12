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
const token = (number, name = 'Goblin') => ({ name, type_line: `Token — ${name}`, layout: 'token', colors: ['R'], power: '1', toughness: '1',
  id: id(number), oracle_id: id(number + 100), set: 'tset', collector_number: String(number), lang: 'en', games: ['paper'], image_uris: artwork(number) });
const firstPage = [token(1), token(2)];
const secondPage = [token(3)];
const related = [token(1, 'Treasure'), token(2, 'Vampire')];
const clue = token(3, 'Clue');
const native = { ...token(4, 'Angel // Demon'), layout: 'double_faced_token', image_uris: undefined,
  card_faces: [{ name: 'Angel', image_uris: artwork(4) }, { name: 'Demon', image_uris: artwork(5) }] };
const creator = { id: id(10), oracle_id: id(11), name: creatorName, set: 'm15', collector_number: '145',
  image_uris: artwork(10), layout: 'normal', all_parts: firstPage.map(printing => ({ id: printing.id, component: 'token' })) };
const capabilities = { canQueue: true, stationConfigured: true, paperSizes: ['letter'], printPresets: [] };
const generator = { available: true, revision: 'token-fixture' };
const station = { online: true, loadedPaperSize: 'letter', supportedRecipeIds: ['household-letter-v6'], duplexVerified: true };
const planHash = 'a'.repeat(64);
const jobId = '11111111-4444-4444-8444-444444444444';
const selectToken = (dialog, number, name = 'Goblin') => dialog.getByRole('checkbox', { name: `Select ${name} (TSET #${number})`, exact: true });
const printingChoice = (number, name = 'Goblin') => ({ selectionKey: JSON.stringify([name.toLowerCase(), 'tset', String(number)]), scryfallId: id(number) });
const selectedPrinting = (number, tokenSides, name) => ({ ...printingChoice(number, name), tokenSides });

try {
  for (const tracked of [false, true]) {
    const scope = tracked ? '/api/decks/12/print-jobs' : '/api/print-lists/jobs';
    const planPath = tracked ? '/api/decks/12/print-plan' : '/api/print-lists/plan';
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: tracked ? { width: 1280, height: 900 } : { width: 375, height: 700 },
      isMobile: !tracked, hasTouch: !tracked });
    const planRequests = [];
    const createRequests = [];
    let job;
    let omitFrontOnlyQuantity = false;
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
        if (request.method() !== 'GET') {
          assert.equal(request.method(), 'POST');
          assert.ok([planPath, scope, '/api/scryfall/cards/collection'].includes(url.pathname),
            `Unexpected mutation to a snapshot, saved batch or receipt: ${url.pathname}`);
        }
        if (url.pathname === '/api/auth/me') return send({ user: { id: 41, username: 'Token fixture' } });
        if (url.pathname === '/api/decks/12') return send({ deck });
        if (url.pathname === '/api/decks/12/snapshots') return send({ snapshots: [snapshot, priorSnapshot] });
        if (url.pathname === '/api/decks/12/snapshots/99') return send({ snapshot });
        if (url.pathname === '/api/decks/12/snapshots/98') return send({ snapshot: priorSnapshot });
        if (url.pathname === '/api/scryfall/cards/search') {
          if (tracked) return send({ data: [clue], has_more: false });
          if (url.searchParams.get('q').includes('Angel')) return send({ data: [native], has_more: false });
          if (url.searchParams.get('q').includes('Treasure')) return send({ data: related, has_more: false });
          const first = url.searchParams.get('page') === '1';
          return send({ data: first ? firstPage : secondPage, has_more: first });
        }
        if (url.pathname === '/api/scryfall/cards/collection') {
          const { identifiers } = request.postDataJSON();
          const tokens = (tracked ? related : firstPage).filter(printing => identifiers.some(identifier => identifier.id === printing.id));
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
          if (omitFrontOnlyQuantity) {
            return send({ capabilities, generator, plan: { ...body,
              printingOverrides: body.printingOverrides.map(({ frontOnlyQuantity: _ignored, ...rest }) => rest) } });
          }
          if (tracked && body.mode === 'changes') {
            const card = { selectionKey: JSON.stringify([creatorName.toLowerCase(), 'm15', '145']), displayName: creatorName,
              setCode: 'm15', collectorNumber: '145', quantity: 1, baseQuantity: 1 };
            return send({ capabilities, generator, plan: { ...body, target: snapshot, source: priorSnapshot, planHash: 'b'.repeat(64),
              cards: [card], resolvedCards: [{ ...card, isDFC: false, errors: [], faces: [] }], totalCopies: 1, ordinaryCopies: 1,
              doubleFacedCopies: 0, readyToGenerate: true } });
          }
          const printings = tracked || body.cardText?.includes('Treasure') ? [...related, clue] : [...firstPage, native];
          const cards = body.printingOverrides.map((printing, index) => {
            const front = printings.find(item => item.id === printing.scryfallId);
            return { ...printing, displayName: front.name, setCode: front.set, collectorNumber: front.collector_number,
              quantity: !tracked && index === 0 && front.name === 'Goblin' ? 3 : 1, baseQuantity: 1 };
          });
          const totalCopies = cards.reduce((sum, card) => sum + card.quantity, 0);
          const resolvedCards = cards.map(card => {
            const back = printings.find(item => item.id === card.tokenBacks?.[0]?.scryfallId);
            const faces = [{ face: 'front', name: card.displayName, status: 'ready', identifier: card.scryfallId }];
            if (back) faces.push({ face: 'back', name: back.name, status: 'ready', identifier: back.id, sourceFace: 'front' });
            return { ...card, errors: [], isDFC: !!back, faces };
          });
          return send({ capabilities, generator, plan: { ...body, deckName: deck.deck_name, cards, resolvedCards, totalCopies, readyToGenerate: true,
            ordinaryCopies: resolvedCards.filter(card => !card.isDFC).reduce((total, card) => total + card.quantity, 0),
            doubleFacedCopies: resolvedCards.filter(card => card.isDFC).reduce((total, card) => total + card.quantity, 0), planHash,
            ...(tracked ? { target: { id: snapshot.id } } : {}) } });
        }
        if (url.pathname === scope && request.method() === 'POST') {
          const body = request.postDataJSON();
          createRequests.push(body);
          if (job) return send({ job, isExisting: true });
          job = { ...body, id: jobId, deckName: 'Tokens batch fixture', state: 'ready', totalCopies: 1, target: { id: snapshot.id },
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
        const remove = review.getByRole('button', { name: `Remove 1 suggested copy of ${creatorName}` });
        assert.ok(await remove.isDisabled());
        const sections = page.getByRole('navigation', { name: 'Deck sections' });
        await sections.getByRole('button', { name: 'Cards', exact: true }).click();
        await sections.getByRole('button', { name: 'Print', exact: true }).click();
        await page.getByRole('button', { name: 'Review print list', exact: true }).click();
        await remove.waitFor();
        assert.ok(await remove.isEnabled());
        assert.deepEqual(planRequests.at(-1).excludedCards, []);
        await remove.click();
        await review.getByRole('button', { name: 'Edit source list' }).click();
        await mode.selectOption('tokens');
        await page.getByRole('checkbox', { name: 'Find tokens from sideboard cards too' }).check();
        await page.getByRole('button', { name: 'Choose tokens', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Print tokens only' });
        assert.equal(await dialog.getByRole('checkbox', { name: 'Print tokens double-sided' }).isChecked(), true);
        await dialog.getByText(`From ${creatorName}`, { exact: true }).first().waitFor();
        await dialog.getByRole('button', { name: 'Select all shown' }).click();
        const treasureCopies = dialog.getByRole('spinbutton', { name: 'Copies of Treasure (TSET #1)' });
        const vampireCopies = dialog.getByRole('spinbutton', { name: 'Copies of Vampire (TSET #2)' });
        await treasureCopies.fill('250');
        await vampireCopies.fill('250');
        assert.equal(await dialog.getByRole('button', { name: 'Review 250 tokens', exact: true }).count(), 1);
        const duplex = dialog.getByRole('checkbox', { name: 'Print tokens double-sided' });
        await duplex.uncheck();
        assert.equal(await dialog.getByRole('button', { name: 'Review selected tokens' }).isDisabled(), true);
        await duplex.check();
        await treasureCopies.fill('1');
        await vampireCopies.fill('1');
        await dialog.getByRole('button', { name: 'Review 1 token', exact: true }).click();
        await review.getByRole('heading', { name: 'Review your tokens' }).waitFor();
        const guideToggle = review.getByText('How to print the numbered fronts and backs PDFs', { exact: true });
        await guideToggle.click();
        const guide = review.getByRole('list', { name: 'How to reload numbered sheets' });
        await guide.getByText(/using the refeed orientation for this layout/).waitFor();
        assert.equal(await guide.getByRole('listitem').count(), 3);
        await guideToggle.click();
        assert.equal(await review.getByText(creatorName, { exact: true }).count(), 0);
        const automatic = planRequests.at(-1);
        assert.equal(automatic.mode, 'tokens');
        assert.equal(automatic.targetSnapshotId, snapshot.id);
        assert.equal(automatic.baselineSnapshotId, undefined);
        assert.equal(automatic.includeSideboard, true);
        assert.equal(automatic.additionalCardText, '1 Treasure (tset) [1]');
        assert.deepEqual(automatic.printingOverrides, [{ ...selectedPrinting(1, 'front', 'Treasure'),
          tokenBacks: [{ ...printingChoice(2, 'Vampire'), quantity: 1 }] }]);
        await review.getByText('Back · Vampire', { exact: true }).waitFor();
        const findCards = review.getByRole('searchbox', { name: 'Find cards' });
        await findCards.fill('Vampire');
        await review.getByText('Back · Vampire', { exact: true }).waitFor();
        await findCards.clear();
        await review.getByRole('button', { name: 'Change tokens' }).click();
        assert.equal(await selectToken(dialog, 1, 'Treasure').isChecked(), true);
        assert.equal(await selectToken(dialog, 2, 'Vampire').isChecked(), true);
        assert.equal(await dialog.getByRole('checkbox', { name: 'Print tokens double-sided' }).isChecked(), true);
        await dialog.getByText('Customize fronts and backs', { exact: false }).click();
        await dialog.getByRole('button', { name: 'Swap sides of Treasure (TSET #1) and Vampire (TSET #2)' }).click();
        await dialog.getByRole('searchbox', { name: 'Search tokens' }).fill('Clue');
        await dialog.getByRole('button', { name: 'Search', exact: true }).click();
        await selectToken(dialog, 3, 'Clue').waitFor();
        await dialog.getByRole('combobox', { name: 'Back for Vampire (TSET #2)' }).selectOption(id(3));
        await dialog.getByRole('button', { name: 'Review 1 token', exact: true }).click();
        await review.getByText('Back · Clue', { exact: true }).waitFor();
        const reviewed = planRequests.at(-1);
        assert.equal(reviewed.additionalCardText, '1 Vampire (tset) [2]');
        assert.deepEqual(reviewed.printingOverrides, [{ ...selectedPrinting(2, 'front', 'Vampire'),
          tokenBacks: [{ ...printingChoice(3, 'Clue'), quantity: 1 }] }]);
        await review.getByRole('button', { name: 'Change tokens' }).click();
        await dialog.getByText('Customize fronts and backs', { exact: false }).click();
        assert.equal(await dialog.getByRole('combobox', { name: 'Back for Vampire (TSET #2)' }).inputValue(), id(3));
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
        await page.getByRole('button', { name: /^Batches/ }).click();
        await current.getByRole('heading', { name: 'Tokens batch fixture' }).waitFor();
        assert.equal(createRequests.length, 2);
        console.log('Tracked Chrome cleared the previous exclusion when reopening deck Print, paired Treasure and Vampire on one card, swapped sides, picked a Clue back after search, and retried that exact pair without a deck confirmation action.');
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
        await page.getByRole('button', { name: 'Edit source list' }).click();
        const source = page.getByRole('textbox', { name: 'Cards to print' });
        await source.fill('');
        await open.click();
        await dialog.getByRole('searchbox', { name: 'Search tokens' }).fill('Treasure');
        await dialog.getByRole('button', { name: 'Search', exact: true }).click();
        await dialog.getByRole('button', { name: 'Select all shown' }).click();
        await dialog.getByRole('button', { name: 'Add 1 token', exact: true }).click();
        await source.fill(`${await source.inputValue()}\n1 Sol Ring (C21) [263]`);
        await page.getByRole('button', { name: 'Review print list', exact: true }).click();
        await page.getByText('Back · Vampire', { exact: true }).waitFor();
        assert.equal(planRequests.at(-1).cardText, '1 Treasure (tset) [1]\n1 Sol Ring (C21) [263]');
        assert.deepEqual(planRequests.at(-1).printingOverrides, [{ ...selectedPrinting(1, 'front', 'Treasure'),
          tokenBacks: [{ ...printingChoice(2, 'Vampire'), quantity: 1 }] }]);
        console.log('Mobile Chrome preserved a paired back after editing unrelated standalone source text.');
        await page.getByRole('button', { name: 'Edit source list' }).click();
        const original = '2 Angel // Demon (tset) [4]';
        await source.fill(original);
        await open.click();
        await dialog.getByRole('searchbox', { name: 'Search tokens' }).fill('Angel');
        await dialog.getByRole('button', { name: 'Search', exact: true }).click();
        await selectToken(dialog, 4, native.name).check();
        await sides.uncheck();
        await dialog.getByRole('button', { name: 'Add 1 token', exact: true }).click();
        omitFrontOnlyQuantity = true;
        await page.getByRole('button', { name: 'Review print list', exact: true }).click();
        await page.getByText(/server did not confirm your selected token faces/).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Generate PDFs', exact: true }).count(), 0);
        omitFrontOnlyQuantity = false;
        await page.getByRole('button', { name: 'Review print list', exact: true }).click();
        await page.getByRole('region', { name: 'Print list review' }).waitFor();
        assert.equal(planRequests.at(-1).cardText, original);
        assert.equal(planRequests.at(-1).additionalCardText, '1 Angel // Demon (tset) [4]');
        assert.deepEqual(planRequests.at(-1).printingOverrides, [{ ...selectedPrinting(4, 'both', 'Angel'), frontOnlyQuantity: 1 }]);
      }
    } finally { await page.close(); }
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
