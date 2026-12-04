import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { preview } from 'vite';

const { chromium } = await import(process.env.CLC_PLAYWRIGHT_MODULE || 'playwright');
const baseline = process.argv.includes('--baseline');
const server = await preview({ configFile: false, build: { outDir: resolve(process.argv[2] || 'dist') },
  preview: { host: '127.0.0.1', port: 0 } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ serviceWorkers: 'block' });
page.setDefaultTimeout(5000);

try {
  await page.addInitScript(() => {
    localStorage.setItem('clc-auth-token', 'disposable-history-admin');
    // Deliver delayed reads even after abort to exercise the result identity guard.
    const fetch = window.fetch.bind(window);
    window.fetch = (url, options) => fetch(url, { ...options, signal: undefined });
  });
  let notificationFails = true;
  const failedPanels = new Set(['stats', 'settings', 'invites', 'shares']);
  let dashboardAuditFails = false;
  const holds = new Map();
  const failQueries = new Set(['missing', 'delete_user']);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    assert.equal(route.request().method(), 'GET');
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (url.pathname === '/api/auth/me') return send({ user: { id: 1, username: 'Fixture admin', isAdmin: true } });
    if (url.pathname === '/api/decks/notifications/history') {
      const index = url.searchParams.get('page');
      if (index === '2' && notificationFails) return send({ error: 'Alerts temporarily unavailable' }, 503);
      return send({ notifications: [{ id: index, subject: `Alert page ${index}`, notification_type: 'deck_change',
        channel: 'email', created_at: '2026-12-01 12:00:00' }], total: 21 });
    }
    const panel = url.pathname.split('/').at(-1);
    if (url.pathname.startsWith('/api/admin/') && failedPanels.has(panel)) return send({ error: `Unavailable ${panel}` }, 503);
    if (panel === 'stats') return send({ totalTrackedDecks: 42, nodeVersion: 'Fixture node' });
    if (panel === 'settings') return send({ settings: { registration_enabled: 'invite' } });
    if (panel === 'invites') return send({ invites: [{ id: 1, code: 'Fixture invite', creator_username: 'Fixture admin' }] });
    if (panel === 'shares') return send({ shares: [{ id: 'example', title: 'Fixture comparison' }] });
    if (panel === 'audit-log' && url.searchParams.get('limit') === '5') {
      return dashboardAuditFails ? send({ error: 'Unavailable dashboard activity' }, 503)
        : send({ entries: [{ id: 1, action: 'update_setting', details: 'Dashboard activity' }] });
    }
    const users = url.pathname === '/api/admin/users';
    if (users || url.pathname === '/api/admin/audit-log') {
      const key = url.searchParams.get(users ? 'search' : 'action') || 'initial';
      const hold = holds.get(key);
      if (hold) await hold.promise;
      if (failQueries.has(key)) return send({ error: 'Selected records temporarily unavailable' }, 503);
      return send(users ? { users: [{ id: 2, username: `Found ${key}` }], total: 1 }
        : { entries: [{ id: 1, admin_username: 'Fixture', action: 'update_setting', details: `Found ${key}` }], total: 1 });
    }
    if (url.pathname === '/api/decks') return send({ decks: [] });
    if (url.pathname === '/api/owners') return send({ owners: [] });
    return send({});
  });

  await page.goto(`${origin}/#library`);
  await page.getByRole('button', { name: 'Alert history' }).click();
  await page.getByText('Alert page 1', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Next' }).click();
  if (baseline) {
    await page.getByText('Page 2 of 2').waitFor();
    await page.getByText('Alert page 1', { exact: true }).waitFor();
  } else {
    const error = page.getByRole('alert').filter({ hasText: 'Alerts temporarily unavailable' });
    await error.waitFor();
    assert.equal(await page.getByText('Alert page 1', { exact: true }).count(), 0);
    notificationFails = false;
    await error.getByRole('button', { name: 'Retry' }).click();
    await page.getByText('Alert page 2', { exact: true }).waitFor();
  }

  for (const users of [true, false]) {
    const slow = users ? 'older' : 'reset_password', latest = users ? 'current' : 'update_setting';
    const failed = users ? 'missing' : 'delete_user';
    const apiPath = users ? '/api/admin/users' : '/api/admin/audit-log';
    const select = users ? value => page.getByRole('textbox', { name: 'Search users' }).fill(value)
      : value => page.getByRole('combobox', { name: 'Filter audit actions' }).selectOption(value);
    await page.goto(`${origin}/#admin/${users ? 'users' : 'audit'}`);
    await page.getByText('Found initial', { exact: true }).waitFor();
    const hold = Promise.withResolvers();
    holds.set(slow, hold);
    const started = page.waitForRequest(req => req.url().includes(apiPath) && req.url().includes(slow));
    await select(slow);
    await started;
    await select(latest);
    await page.getByText(`Found ${latest}`, { exact: true }).waitFor();
    const response = page.waitForResponse(res => res.url().includes(apiPath) && res.url().includes(slow));
    hold.resolve();
    await (await response).finished();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.getByText(`Found ${baseline ? slow : latest}`, { exact: true }).waitFor();
    if (baseline) continue;
    assert.equal(await page.getByText(`Found ${slow}`, { exact: true }).count(), 0);
    await select(failed);
    const error = page.getByRole('alert').filter({ hasText: 'Selected records temporarily unavailable' });
    await error.waitFor();
    assert.equal(await page.getByText(`Found ${latest}`, { exact: true }).count(), 0);
    failQueries.delete(failed);
    await error.getByRole('button', { name: 'Retry' }).click();
    await page.getByText(`Found ${failed}`, { exact: true }).waitFor();
  }
  for (const [panel, success, empty] of [
    ['invites', 'Fixture invite', 'No invite codes have been created.'],
    ['shares', 'Fixture comparison', 'No shared comparisons.'],
    ['settings', 'Users need a valid invite code to register.', 'Loading...'],
    ['stats', 'Fixture node', null],
  ]) {
    const section = panel === 'stats' ? 'dashboard' : panel;
    const response = page.waitForResponse(res => res.url().endsWith('/api/admin/' + panel));
    await page.goto(`${origin}/#admin/${section}`);
    await (await response).finished();
    if (baseline) {
      if (empty) await page.getByText(empty, { exact: true }).waitFor();
      else await page.getByText('Failed to load dashboard data').waitFor();
      continue;
    }
    const error = page.getByRole('alert').filter({ hasText: `Unavailable ${panel}` });
    await error.waitFor();
    if (empty) assert.equal(await page.getByText(empty, { exact: true }).count(), 0);
    if (panel === 'stats') await page.getByText('Dashboard activity', { exact: true }).waitFor();
    failedPanels.delete(panel);
    await error.getByRole('button', { name: 'Retry' }).click();
    await page.getByText(success, { exact: panel !== 'settings' }).waitFor();
    if (panel === 'stats') {
      dashboardAuditFails = true;
      await page.getByRole('button', { name: 'Refresh', exact: true }).click();
      const activity = page.getByRole('alert').filter({ hasText: 'Unavailable dashboard activity' });
      await activity.waitFor();
      await page.getByText('Fixture node', { exact: true }).waitFor();
      dashboardAuditFails = false;
      await activity.getByRole('button', { name: 'Retry' }).click();
      await page.getByText('Dashboard activity', { exact: true }).waitFor();
    }
  }
  console.log(baseline ? 'Reproduced stale history and failed initial admin reads.' : 'Verified history pagination, delayed searches and filters, initial admin read failures, independent dashboard reads and retries.');
} finally {
  await browser.close();
  await server.close();
}
