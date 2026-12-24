import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { preview } from 'vite';

// Safari's engine sizes a select by its longest option, so this check needs WebKit. Chrome never showed the problem.
const { webkit } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');
const server = await preview({ configFile: false, build: { outDir: resolve(process.argv[2] || 'dist') },
  preview: { host: '127.0.0.1', port: 0 } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await webkit.launch();

try {
  const text = ['1 Island\n1 Forest', '1 Island'];
  const snapshots = [2, 1].map((id, index) => ({ id, nickname: 'Reviewed ManaSync proposal', locked: false, cardCount: 2,
    created_at: `2026-12-2${id} 22:14:05`, deck_text: text[index] }));
  const none = { cardsIn: [], cardsOut: [], quantityChanges: [], printingChanges: [], totalUniqueCards: 2, unchangedCount: 1 };
  const diff = { mainboard: { ...none, cardsIn: [{ name: 'Forest', quantity: 1 }] }, sideboard: none, hasSideboard: false, commanders: [] };
  for (const width of [320, 390]) {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(5000);
    await page.addInitScript(() => localStorage.setItem('clc-auth-token', 'disposable-version-user'));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const send = json => route.fulfill({ json });
      if (url.pathname === '/api/auth/me') return send({ user: { id: 1, username: 'Fixture user' } });
      if (url.pathname === '/api/decks/12') {
        return send({ deck: { id: 12, deck_name: 'Fixture deck', notes: '', source_type: 'manual', commanders: '[]', tags: [], paper_snapshot_id: 1 } });
      }
      if (url.pathname === '/api/decks/12/snapshots') return send({ snapshots });
      if (url.pathname.endsWith('/changelog')) return send({ diff, before: snapshots[1], after: snapshots[0] });
      if (url.pathname === '/api/shared-deck/example') {
        return send({ deckName: 'Fixture deck', commanders: [], ownerUsername: 'Fixture user', sharedAt: '2026-12-01 00:00:00', snapshots });
      }
      const id = url.pathname.match(/snapshots?\/(\d+)$/)?.[1];
      return send(id ? { snapshot: snapshots.find(snapshot => snapshot.id === Number(id)) } : {});
    });
    for (const hash of ['#library/12', '#deck/example']) {
      await page.goto(`${origin}/${hash}`);
      await page.getByRole('button', { name: 'Changes', exact: true }).click();
      await page.getByLabel('Select older version').waitFor();
      const [content, visible] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.equal(content, visible, `${hash} scrolls sideways at ${width} px`);
    }
    await page.close();
  }
  console.log('version compare width: ok');
} finally {
  await browser.close();
  await server.close();
}
