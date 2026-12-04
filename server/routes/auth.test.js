import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import bcrypt from 'bcryptjs';
import express from 'express';
import jwt from 'jsonwebtoken';
import { hashToken } from '../lib/tokens.js';

const password = 'OldPassword1';
const future = () => new Date(Date.now() + 60_000).toISOString();
const past = () => new Date(Date.now() - 1000).toISOString();
const asSqlite = iso => iso.slice(0, 19).replace('T', ' ');
let dir, db, server, baseUrl;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'clc-auth-'));
  vi.stubEnv('DB_PATH', join(dir, 'test.db'));
  vi.stubEnv('JWT_SECRET', 'disposable-test-jwt-secret');
  vi.resetModules();
  db = await import('../db.js');
  await db.initDb();
  db.run('INSERT INTO users (username, password_hash, email) VALUES (?, ?, ?)', ['fixture', await bcrypt.hash(password, 4), 'fixture@example.test']);
  const app = express();
  app.use(express.json());
  app.use('/auth', (await import('./auth.js')).default);
  app.use('/admin', (await import('./admin.js')).default);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/auth`;
});

afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function request(path, { body, token, method = 'POST' } = {}) {
  const url = path.startsWith('/admin/') ? new URL(path, baseUrl) : baseUrl + path;
  return fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const login = value => request('/login', { body: { username: 'fixture', password: value } });
const user = () => db.get('SELECT * FROM users WHERE id = 1');

function addToken(table, token, expiresAt) {
  db.run(`INSERT INTO ${table} (user_id, token, expires_at) VALUES (1, ?, ?)`, [hashToken(token), expiresAt]);
}

describe('account lockout', () => {
  it('counts simultaneous bad passwords and locks out even a correct password', async () => {
    const allComparing = Promise.withResolvers();
    let comparisons = 0;
    const compare = bcrypt.compare.bind(bcrypt);
    vi.spyOn(bcrypt, 'compare').mockImplementation(async (...args) => {
      if (++comparisons === 5) allComparing.resolve();
      await allComparing.promise;
      return compare(...args);
    });
    const responses = await Promise.all(Array.from({ length: 5 }, () => login('WrongPassword1')));
    expect(responses.map(response => response.status).sort()).toEqual([401, 401, 401, 401, 429]);
    expect(user().failed_login_attempts).toBe(5);
    expect(new Date(user().locked_until).getTime()).toBeGreaterThan(Date.now());
    expect((await login(password)).status).toBe(429);
  });

  it.each([value => value, asSqlite])('honors a saved lock and restarts the count after expiry', async format => {
    db.run('UPDATE users SET failed_login_attempts = 5, locked_until = ?', [format(future())]);
    expect((await login(password)).status).toBe(429);
    db.run('UPDATE users SET locked_until = ?', [format(past())]);
    expect((await login('WrongPassword1')).status).toBe(401);
    expect(user()).toMatchObject({ failed_login_attempts: 1, locked_until: null });
    expect((await login(password)).status).toBe(200);
    expect(user()).toMatchObject({ failed_login_attempts: 0, locked_until: null });
  });
});

describe('account tokens', () => {
  it('verifies a legacy live link once and refuses a same-day expired ISO link', async () => {
    addToken('email_verification_tokens', 'expired-email', past());
    addToken('email_verification_tokens', 'live-email', asSqlite(future()));
    const verify = token => request('/verify-email', { body: { token } });
    expect((await verify('expired-email')).status).toBe(400);
    expect(user().email_verified).toBe(0);
    const responses = await Promise.all([verify('live-email'), verify('live-email')]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 400]);
    expect(user().email_verified).toBe(1);
  });

  it('rejects an expired reset', async () => {
    addToken('password_reset_tokens', 'expired-reset', past());
    const response = await request('/reset-password', { body: { token: 'expired-reset', newPassword: 'ExpiredPassword1' } });
    expect(response.status).toBe(400);
    expect(await bcrypt.compare(password, user().password_hash)).toBe(true);
  });

  it('applies exactly one of two concurrent resets', async () => {
    addToken('password_reset_tokens', 'live-reset', asSqlite(future()));
    const reset = (token, newPassword) => request('/reset-password', { body: { token, newPassword } });
    const passwords = ['FirstPassword1', 'SecondPassword1'];
    const responses = await Promise.all(passwords.map(value => reset('live-reset', value)));
    expect(responses.map(response => response.status).sort()).toEqual([200, 400]);
    const winner = responses.findIndex(response => response.status === 200);
    expect(await bcrypt.compare(passwords[winner], user().password_hash)).toBe(true);
    expect((await reset('live-reset', 'ReplayPassword1')).status).toBe(400);
  });

  it('rolls back a password write when the token cannot be marked used', async () => {
    addToken('password_reset_tokens', 'live-reset', future());
    db.run("CREATE TRIGGER stop_consumption BEFORE UPDATE ON password_reset_tokens BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reset = () => request('/reset-password', { body: { token: 'live-reset', newPassword: 'SecondPassword1' } });
    expect((await reset()).status).toBe(500);
    expect(await bcrypt.compare(password, user().password_hash)).toBe(true);
    expect(db.get('SELECT used FROM password_reset_tokens').used).toBe(0);
    db.run('DROP TRIGGER stop_consumption');
    expect((await reset()).status).toBe(200);
  });

  it('invalidates a verification link when the email is cleared', async () => {
    addToken('email_verification_tokens', 'old-address', future());
    const { token } = await (await login(password)).json();
    expect((await request('/email', { method: 'PUT', body: { email: null }, token })).status).toBe(200);
    expect((await request('/verify-email', { body: { token: 'old-address' } })).status).toBe(400);
    expect(user()).toMatchObject({ email: null, email_verified: 0 });
  });

  it('gives new sessions distinct credentials and distinguishes password failures from an invalid bearer', async () => {
    const { token } = await (await login(password)).json();
    const nextSession = await (await login(password)).json();
    expect(nextSession.token).not.toBe(token);
    const incorrect = await request('/change-password', { token, body: { currentPassword: 'WrongPassword1', newPassword: 'NewPassword1' } });
    expect(incorrect.status).toBe(401);
    expect(await incorrect.json()).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    const invalid = await request('/me', { token: 'invalid-jwt', method: 'GET' });
    expect(invalid.status).toBe(401);
    expect(await invalid.json()).toMatchObject({ code: 'SESSION_INVALID' });
  });
});

describe('registration consistency', () => {
  const signUp = name => request('/register', { body: { username: name, password, inviteCode: 'fixture-invite' } });
  function invite(expires = null) {
    db.run("INSERT OR REPLACE INTO server_settings (key, value) VALUES ('registration_enabled', 'invite')");
    db.run('INSERT INTO invite_codes (code, created_by_user_id, max_uses, expires_at) VALUES (?, 1, 1, ?)', ['fixture-invite', expires]);
  }

  it('keeps the user, redemption and use count in the same transaction', async () => {
    invite(future());
    db.run("CREATE TRIGGER stop_redemption BEFORE INSERT ON invite_redemptions BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await signUp('fixture_two')).status).toBe(500);
    expect(db.get("SELECT id FROM users WHERE username = 'fixture_two'")).toBeNull();
    expect(db.get('SELECT use_count FROM invite_codes').use_count).toBe(0);
    db.run('DROP TRIGGER stop_redemption');
    expect((await signUp('fixture_two')).status).toBe(201);
    expect(db.get('SELECT count(*) AS n FROM invite_redemptions').n).toBe(1);
  });

  it('validates expiry in both UTC formats', async () => {
    invite(past());
    expect((await signUp('fixture_two')).status).toBe(400);
    db.run('UPDATE invite_codes SET expires_at = ?', [asSqlite(future())]);
    expect((await signUp('fixture_two')).status).toBe(201);
  });

  it('rechecks policy and availability after password preparation', async () => {
    invite();
    const hash = bcrypt.hash.bind(bcrypt);
    const closeRegistration = vi.spyOn(bcrypt, 'hash').mockImplementationOnce(async (...args) => {
      db.run("UPDATE server_settings SET value = 'closed' WHERE key = 'registration_enabled'");
      return hash(...args);
    });
    expect((await signUp('fixture_two')).status).toBe(403);
    closeRegistration.mockRestore();
    db.run("UPDATE server_settings SET value = 'invite' WHERE key = 'registration_enabled'");
    const [first, second] = await Promise.all([signUp('fixture_two'), signUp('fixture_three')]);
    expect([first.status, second.status].sort()).toEqual([201, 400]);
    expect(db.get('SELECT count(*) AS n FROM invite_redemptions').n).toBe(1);
  });
});

describe('credential revisions', () => {
  const me = token => request('/me', { token, method: 'GET' });
  async function admin() {
    db.run("INSERT INTO users (username, password_hash, is_admin) VALUES ('fixture_admin', 'unused', 1)");
    return (await import('../middleware/auth.js')).createToken({ id: 2, username: 'fixture_admin', is_admin: 1 });
  }

  it('keeps only the replacement session even across two rotations within one JWT second', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const { token } = await (await login(password)).json();
    const change = async (bearer, currentPassword, newPassword) => {
      const result = await request('/change-password', { token: bearer, body: { currentPassword, newPassword } });
      expect(result.status).toBe(200);
      return (await result.json()).token;
    };
    const next = await change(token, password, 'NextPassword1');
    const last = await change(next, 'NextPassword1', 'FinalPassword1');
    expect(jwt.decode(token).iat).toBe(jwt.decode(last).iat);
    expect((await me(token)).status).toBe(401);
    expect((await me(next)).status).toBe(401);
    expect((await me(last)).status).toBe(200);
  });

  it('retains valid older tokens until the next explicit sign-out of all sessions', async () => {
    const adminToken = await admin();
    const now = Math.floor(Date.now() / 1000);
    db.run('UPDATE users SET password_changed_at = ? WHERE id = 1', [asSqlite(new Date((now - 4) * 1000).toISOString())]);
    const legacy = iat => jwt.sign({ userId: 1, username: 'fixture', iat }, process.env.JWT_SECRET, { expiresIn: '7d' });
    expect((await me(legacy(now - 5))).status).toBe(401);
    expect((await me(legacy(now - 4))).status).toBe(401);
    expect((await me(legacy(now))).status).toBe(200);
    expect((await request('/admin/users/1/force-logout', { token: adminToken, method: 'PATCH' })).status).toBe(200);
    expect((await me(legacy(now))).status).toBe(401);
    expect((await me((await (await login(password)).json()).token)).status).toBe(200);
  });

  it('revokes open sessions and outstanding recovery links on an administrator password reset', async () => {
    const adminToken = await admin();
    const { token } = await (await login(password)).json();
    addToken('password_reset_tokens', 'previous-reset', future());
    expect((await request('/admin/users/1/reset-password', { token: adminToken, body: { newPassword: 'NewPassword1' } })).status).toBe(200);
    expect((await me(token)).status).toBe(401);
    expect(db.get('SELECT used FROM password_reset_tokens').used).toBe(1);
    expect((await login('NewPassword1')).status).toBe(200);
  });

  it('suspension, unsuspension and account deletion retire cached sessions immediately', async () => {
    const adminToken = await admin();
    const { token } = await (await login(password)).json();
    const action = path => request('/admin/users/' + path, { method: 'PATCH', token: adminToken });
    expect((await action('1wrong/suspend')).status).toBe(400);
    expect((await action('1/suspend')).status).toBe(200);
    expect((await me(token)).status).toBe(403);
    expect((await action('1/unsuspend')).status).toBe(200);
    expect((await me(token)).status).toBe(401);
    const next = (await (await login(password)).json()).token;
    expect((await me(next)).status).toBe(200);
    expect((await request('/account', { method: 'DELETE', token: next, body: { confirmUsername: 'fixture' } })).status).toBe(200);
    const result = await me(next);
    expect(result.status).toBe(401);
    expect((await result.json()).code).toBe('SESSION_INVALID');
  });

  it.each(['L1ng' + 'é'.repeat(34), 'Long1' + 'é'.repeat(40)])('uses the complete UTF-8 password at and above the bcrypt boundary', async long => {
    const { token } = await (await login(password)).json();
    expect((await request('/change-password', { token, body: { currentPassword: password, newPassword: long } })).status).toBe(200);
    expect((await login(long)).status).toBe(200);
    expect((await login(long + 'B')).status).toBe(401);
  });
});

describe('account deletion with saved print history', () => {
  it.each(['owner', 'administrator'])('preserves files and receipts when a %s deletion fails, and removes them together on retry', async actor => {
    const { mkdirSync, writeFileSync, readFileSync, existsSync } = await import('node:fs');
    const { randomUUID } = await import('node:crypto');
    const id = randomUUID();
    const at = new Date().toISOString();
    db.run(`INSERT INTO print_jobs
      (id,user_id,request_key,request_hash,plan_json,state,created_at,updated_at) VALUES (?,1,?,?,'{}','completed',?,?)`,
    [id, id, 'fixture', at, at]);
    db.run("INSERT INTO print_job_events VALUES (?, ?, 'fixture', ?, ?)", [id, randomUUID(), JSON.stringify({ spoolerId: 'fake-1' }), at]);
    const directory = join(dir, 'print-jobs', id), file = join(directory, 'fronts.pdf');
    const retained = join(dir, 'manasync-artwork', '1'), art = join(retained, 'fixture.png');
    mkdirSync(directory, { recursive: true });
    mkdirSync(retained, { recursive: true });
    writeFileSync(file, '%PDF-fixture');
    writeFileSync(art, 'synthetic art');
    const rows = () => ({ job: db.get('SELECT * FROM print_jobs WHERE id=?', [id]),
      receipt: db.get('SELECT * FROM print_job_events WHERE job_id=?', [id]) });
    const original = rows();
    const { createToken } = await import('../middleware/auth.js');
    let path = '/account', token = createToken(user());
    if (actor === 'administrator') {
      db.run("INSERT INTO users(username,password_hash,is_admin) VALUES ('admin', 'unused', 1)");
      token = createToken(db.get("SELECT * FROM users WHERE username='admin'"));
      path = '/admin/users/1';
    }
    const remove = () => request(path, { token, method: 'DELETE', body: { confirmUsername: 'fixture' } });
    db.run("CREATE TRIGGER refuse_delete BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'simulated failure'); END");
    expect((await remove()).status).toBe(500);
    expect(user()?.id).toBe(1);
    expect(rows()).toEqual(original);
    expect(readFileSync(file, 'utf8')).toBe('%PDF-fixture');
    expect(readFileSync(art, 'utf8')).toBe('synthetic art');
    db.run('DROP TRIGGER refuse_delete');
    expect((await remove()).status).toBe(200);
    expect(user()).toBeNull();
    expect(rows()).toEqual({ job: null, receipt: null });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(art)).toBe(false);
  });
});
