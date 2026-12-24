import initSqlJs from 'sql.js';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  openSync,
  fsyncSync,
  closeSync,
  renameSync,
  unlinkSync,
} from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH || join(__dirname, 'data', 'cardlistcompare.db');
const TMP_PATH = `${DB_PATH}.tmp`;
const BAK_PATH = `${DB_PATH}.bak`;

mkdirSync(dirname(DB_PATH), { recursive: true });

let db;
let transactionActive = false;

/**
 * Load the database, trying the live file first and falling back to the backup
 * or a leftover temp file if the live file is missing or malformed. Returns a
 * fresh empty database only when nothing loadable exists. This is the recovery
 * half of the atomic-write scheme in persist(): a torn/absent file never wipes
 * the instance as long as one good copy survives.
 */
const SQLITE_MAGIC = 'SQLite format 3\0';

/**
 * Load one candidate file, or throw if it is not a usable database.
 * sql.js happily accepts an EMPTY buffer and returns a valid, blank database —
 * so a zero-byte live file (a truncating write that never got any bytes) would
 * otherwise look "loadable" and then be persisted over the good backup, silently
 * destroying everything. Check the header and read the schema to be sure.
 */
function openCandidate(SQL, path) {
  const buf = readFileSync(path);
  if (buf.length === 0) throw new Error('file is empty');
  if (buf.length < 512 || buf.subarray(0, 16).toString('latin1') !== SQLITE_MAGIC) {
    throw new Error('not a SQLite database (bad header)');
  }
  const database = new SQL.Database(buf);
  // Actually read the schema — a valid header can still front a truncated file.
  database.exec('SELECT count(*) FROM sqlite_master');
  return database;
}

function loadDatabase(SQL) {
  for (const path of [DB_PATH, BAK_PATH, TMP_PATH]) {
    if (!existsSync(path)) continue;
    try {
      const database = openCandidate(SQL, path);
      if (path !== DB_PATH) {
        console.warn(`Recovered database from ${path} (live file was missing or unreadable)`);
      }
      return database;
    } catch (err) {
      console.error(`Could not load database from ${path}: ${err.message}`);
    }
  }
  if (existsSync(DB_PATH)) {
    // A file exists but nothing loadable did — do NOT overwrite it with an empty
    // DB on the next persist(); surface it so an operator can recover manually.
    throw new Error(
      `Database file ${DB_PATH} exists but could not be loaded, and no usable backup was found. ` +
        'Refusing to start to avoid overwriting it. Inspect the file / restore a backup.'
    );
  }
  return new SQL.Database();
}

export async function initDb() {
  const SQL = await initSqlJs();

  db = loadDatabase(SQL);

  db.run('PRAGMA foreign_keys = ON');

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      email TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Migration: add email column to existing databases
  // Note: SQLite ALTER TABLE ADD COLUMN does not support UNIQUE constraint,
  // so we add the column plain and enforce uniqueness via a separate index.
  try {
    db.run('ALTER TABLE users ADD COLUMN email TEXT');
  } catch {
    // Column already exists — ignore
  }
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)');

  // Migration: add is_admin column to existing databases
  try {
    db.run('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists — ignore
  }

  // Auto-promote user id=1 to admin (idempotent)
  db.run('UPDATE users SET is_admin = 1 WHERE id = 1');

  db.run(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS tracked_owners (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      archidekt_username TEXT NOT NULL,
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, archidekt_username)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS tracked_decks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tracked_owner_id INTEGER NOT NULL REFERENCES tracked_owners(id) ON DELETE CASCADE,
      archidekt_deck_id INTEGER NOT NULL,
      deck_name TEXT NOT NULL,
      deck_url TEXT,
      last_refreshed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, archidekt_deck_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS deck_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tracked_deck_id INTEGER NOT NULL REFERENCES tracked_decks(id) ON DELETE CASCADE,
      deck_text TEXT NOT NULL,
      nickname TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS shared_comparisons (
      id TEXT PRIMARY KEY,
      before_text TEXT NOT NULL,
      after_text TEXT NOT NULL,
      title TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      expires_at_ms INTEGER
    )
  `);
  // Existing anonymous shares keep their URLs and have no expiry or owner.
  const shareColumns = all('PRAGMA table_info(shared_comparisons)');
  if (!shareColumns.some(column => column.name === 'owner_user_id')) {
    db.run('ALTER TABLE shared_comparisons ADD COLUMN owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
  }
  if (!shareColumns.some(column => column.name === 'expires_at_ms')) {
    db.run('ALTER TABLE shared_comparisons ADD COLUMN expires_at_ms INTEGER');
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_shared_comparisons_owner ON shared_comparisons(owner_user_id, created_at DESC, id DESC)');

  db.run(`
    CREATE TABLE IF NOT EXISTS server_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Seed default settings
  db.run(`INSERT OR IGNORE INTO server_settings (key, value) VALUES ('registration_enabled', 'true')`);

  // Migration: add commanders column to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN commanders TEXT');
  } catch {
    // Column already exists — ignore
  }

  if (!all('PRAGMA table_info(tracked_decks)').some(column => column.name === 'source_cover_url')) {
    db.run('ALTER TABLE tracked_decks ADD COLUMN source_cover_url TEXT');
  }

  // Backfill commanders from latest snapshots for existing decks
  const decksNeedingCommanders = all(
    'SELECT d.id FROM tracked_decks d WHERE d.commanders IS NULL'
  );
  if (decksNeedingCommanders.length > 0) {
    const { parse: parseDeck } = await import('../src/lib/parser.js');
    for (const deck of decksNeedingCommanders) {
      const snap = get(
        'SELECT deck_text FROM deck_snapshots WHERE tracked_deck_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
        [deck.id]
      );
      if (snap?.deck_text) {
        try {
          const parsed = parseDeck(snap.deck_text);
          const cmds = parsed.commanders || [];
          run('UPDATE tracked_decks SET commanders = ? WHERE id = ?',
            [JSON.stringify(cmds), deck.id]);
        } catch {
          run('UPDATE tracked_decks SET commanders = ? WHERE id = ?',
            [JSON.stringify([]), deck.id]);
        }
      } else {
        run('UPDATE tracked_decks SET commanders = ? WHERE id = ?',
          [JSON.stringify([]), deck.id]);
      }
    }
  }

  // Migration: add last_login_at column to users
  try {
    db.run('ALTER TABLE users ADD COLUMN last_login_at TEXT');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add suspended column to users
  try {
    db.run('ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists — ignore
  }

  // Admin audit log table
  db.run(`
    CREATE TABLE IF NOT EXISTS admin_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_user_id INTEGER NOT NULL,
      admin_username TEXT NOT NULL,
      action TEXT NOT NULL,
      target_user_id INTEGER,
      target_username TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Migration: add password_changed_at column to users (Phase 2 session management)
  try {
    db.run('ALTER TABLE users ADD COLUMN password_changed_at TEXT');
  } catch {
    // Column already exists — ignore
  }

  if (!all('PRAGMA table_info(users)').some(column => column.name === 'session_version')) {
    db.run('ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0');
  }

  // Migration: add email_verified column to users (Phase 2 email verification)
  try {
    db.run('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists — ignore
  }

  // Email verification tokens table
  db.run(`
    CREATE TABLE IF NOT EXISTS email_verification_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Migration: add brute-force protection columns (Phase 3)
  try {
    db.run('ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists — ignore
  }
  try {
    db.run('ALTER TABLE users ADD COLUMN locked_until TEXT');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add locked column to deck_snapshots (snapshot pruning)
  try {
    db.run('ALTER TABLE deck_snapshots ADD COLUMN locked INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists — ignore
  }

  // Seed snapshot pruning settings
  db.run(`INSERT OR IGNORE INTO server_settings (key, value) VALUES ('max_snapshots_per_deck', '25')`);
  db.run(`INSERT OR IGNORE INTO server_settings (key, value) VALUES ('max_locked_per_deck', '5')`);

  // Seed price display setting
  db.run(`INSERT OR IGNORE INTO server_settings (key, value) VALUES ('price_display_enabled', 'true')`);

  // Migration: convert registration_enabled from boolean to tri-state
  const regSetting = get("SELECT value FROM server_settings WHERE key = 'registration_enabled'");
  if (regSetting) {
    if (regSetting.value === 'true') {
      run("UPDATE server_settings SET value = 'open' WHERE key = 'registration_enabled'");
    } else if (regSetting.value === 'false') {
      run("UPDATE server_settings SET value = 'closed' WHERE key = 'registration_enabled'");
    }
  }

  // Invite codes table
  db.run(`
    CREATE TABLE IF NOT EXISTS invite_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      max_uses INTEGER NOT NULL DEFAULT 1,
      use_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Invite redemptions audit trail
  db.run(`
    CREATE TABLE IF NOT EXISTS invite_redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invite_code_id INTEGER NOT NULL REFERENCES invite_codes(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      redeemed_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Migration: add can_invite column to users
  try {
    db.run('ALTER TABLE users ADD COLUMN can_invite INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists — ignore
  }

  // Shared deck views table (public read-only links to tracked decks)
  db.run(`
    CREATE TABLE IF NOT EXISTS shared_deck_views (
      id TEXT PRIMARY KEY,
      tracked_deck_id INTEGER NOT NULL REFERENCES tracked_decks(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_shared_deck_views_deck ON shared_deck_views(tracked_deck_id)');

  // Migration: add notify_on_change column to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN notify_on_change INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add last_notified_at column to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN last_notified_at TEXT');
  } catch {
    // Column already exists — ignore
  }

  // Seed notification settings
  db.run(`INSERT OR IGNORE INTO server_settings (key, value) VALUES ('notifications_enabled', 'true')`);
  db.run(`INSERT OR IGNORE INTO server_settings (key, value) VALUES ('notification_check_interval_hours', '6')`);

  // Migration: add discord_webhook_url column to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN discord_webhook_url TEXT');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add notes column to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN notes TEXT');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add pinned column to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists — ignore
  }

  // Deck tags table (many-to-many via separate rows)
  db.run(`
    CREATE TABLE IF NOT EXISTS deck_tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tracked_deck_id INTEGER NOT NULL REFERENCES tracked_decks(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      UNIQUE(tracked_deck_id, tag)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_deck_tags_deck ON deck_tags(tracked_deck_id)');

  // Collection cards table
  db.run(`
    CREATE TABLE IF NOT EXISTS collection_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      card_name TEXT NOT NULL,
      set_code TEXT,
      collector_number TEXT,
      quantity INTEGER NOT NULL DEFAULT 1,
      is_foil INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, card_name, set_code, collector_number, is_foil)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_collection_user ON collection_cards(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_collection_name ON collection_cards(user_id, card_name)');

  // Manual decks use an explicit source and negative local IDs in the legacy
  // non-null Archidekt column. They must never be sent to an upstream fetch.
  for (const table of ['tracked_owners', 'tracked_decks']) {
    try {
      db.run(`ALTER TABLE ${table} ADD COLUMN source_type TEXT NOT NULL DEFAULT 'archidekt'`);
    } catch {
      // Column already exists — ignore
    }
  }

  db.run(`CREATE TABLE IF NOT EXISTS deck_source_sync (
    deck_id INTEGER PRIMARY KEY REFERENCES tracked_decks(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 0,
    base_raw_text TEXT, base_text TEXT, source_raw_text TEXT, source_text TEXT,
    pending INTEGER NOT NULL DEFAULT 0, checked_at TEXT
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS deck_source_reviews (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    operation_id TEXT NOT NULL,
    deck_id INTEGER NOT NULL REFERENCES tracked_decks(id) ON DELETE CASCADE,
    payload_hash TEXT NOT NULL, receipt TEXT NOT NULL,
    PRIMARY KEY(user_id, operation_id)
  )`);

  // Migration: add auto_refresh_hours column to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN auto_refresh_hours INTEGER');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add price_alert_threshold and last_known_price columns to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN price_alert_threshold REAL');
  } catch {
    // Column already exists — ignore
  }
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN last_known_price REAL');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add paper_snapshot_id column to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN paper_snapshot_id INTEGER');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add budget price tracking and price alert mode to tracked_decks
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN last_known_budget_price REAL');
  } catch {
    // Column already exists — ignore
  }
  try {
    db.run("ALTER TABLE tracked_decks ADD COLUMN price_alert_mode TEXT DEFAULT 'specific'");
  } catch {
    // Column already exists — ignore
  }

  // Migration: dedicated price-alert baselines (audit). Separate from
  // last_known_price, which is reset by every price view; these only advance when
  // an alert fires, so gradual changes can accumulate to the threshold.
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN price_alert_baseline REAL');
  } catch {
    // Column already exists — ignore
  }
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN price_alert_baseline_budget REAL');
  } catch {
    // Column already exists — ignore
  }

  // Migration: add price columns to deck_snapshots for price history tracking
  try {
    db.run('ALTER TABLE deck_snapshots ADD COLUMN snapshot_price REAL');
  } catch {
    // Column already exists — ignore
  }
  try {
    db.run('ALTER TABLE deck_snapshots ADD COLUMN snapshot_budget_price REAL');
  } catch {
    // Column already exists — ignore
  }

  // Playgroups tables removed — future TapTogether integration planned

  // Notification log table — tracks all notifications sent (deck change, price alert)
  db.run(`
    CREATE TABLE IF NOT EXISTS notification_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tracked_deck_id INTEGER REFERENCES tracked_decks(id) ON DELETE SET NULL,
      notification_type TEXT NOT NULL,
      channel TEXT NOT NULL,
      subject TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_notification_log_user ON notification_log(user_id, created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_notification_log_deck ON notification_log(tracked_deck_id, created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_notification_log_user_channel ON notification_log(user_id, channel, created_at)');

  // Indexes
  db.run('CREATE INDEX IF NOT EXISTS idx_invite_codes_code ON invite_codes(code)');
  db.run('CREATE INDEX IF NOT EXISTS idx_invite_codes_creator ON invite_codes(created_by_user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_invite_redemptions_code ON invite_redemptions(invite_code_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_audit_log_created ON admin_audit_log(created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_audit_log_action ON admin_audit_log(action)');
  db.run('CREATE INDEX IF NOT EXISTS idx_audit_log_admin ON admin_audit_log(admin_user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tracked_owners_user ON tracked_owners(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tracked_decks_user ON tracked_decks(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tracked_decks_owner ON tracked_decks(tracked_owner_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_deck_snapshots_deck ON deck_snapshots(tracked_deck_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_deck_snapshots_created ON deck_snapshots(tracked_deck_id, created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_reset_tokens_token ON password_reset_tokens(token)');
  db.run('CREATE INDEX IF NOT EXISTS idx_reset_tokens_user ON password_reset_tokens(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_email_verify_token ON email_verification_tokens(token)');
  db.run('CREATE INDEX IF NOT EXISTS idx_email_verify_user ON email_verification_tokens(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tracked_decks_user_pinned ON tracked_decks(user_id, pinned, deck_name)');

  // Image download jobs (background queue for Scryfall image downloads)
  db.run(`
    CREATE TABLE IF NOT EXISTS image_download_jobs (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      tracked_deck_id INTEGER NOT NULL,
      snapshot_id INTEGER,
      status TEXT NOT NULL DEFAULT 'queued',
      total_images INTEGER DEFAULT 0,
      downloaded_images INTEGER DEFAULT 0,
      cached_images INTEGER DEFAULT 0,
      file_path TEXT,
      file_size INTEGER,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      expires_at TEXT
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_download_jobs_user ON image_download_jobs(user_id, status)');
  db.run('CREATE INDEX IF NOT EXISTS idx_download_jobs_expires ON image_download_jobs(expires_at)');
  db.run(`INSERT OR IGNORE INTO server_settings (key, value) VALUES ('max_image_cache_mb', '500')`);

  // Print jobs retain their own immutable snapshot texts/art selections. No
  // snapshot/deck foreign keys: pruning or untracking must not mutate a print.
  db.run(`CREATE TABLE IF NOT EXISTS print_jobs (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, tracked_deck_id INTEGER,
    request_key TEXT NOT NULL, request_hash TEXT NOT NULL, plan_json TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'preparing', queue_requested INTEGER NOT NULL DEFAULT 0,
    manifest_json TEXT, manifest_sha256 TEXT, steps_json TEXT NOT NULL DEFAULT '[]',
    progress_json TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    queued_at TEXT, completed_at TEXT, expires_at TEXT, station_id TEXT,
    claim_nonce TEXT, lease_expires_at TEXT, UNIQUE(user_id, request_key)
  )`);
  // Standalone lists have no tracked deck. Rebuild only the old NOT NULL schema,
  // keeping every extension column, index, trigger and immutable job byte intact.
  // Nothing references this table through foreign keys; job history deliberately
  // survives untracking. Commit atomically and persist once with the other setup.
  if (all('PRAGMA table_info(print_jobs)').find(column => column.name === 'tracked_deck_id')?.notnull) {
    const original = get("SELECT sql FROM sqlite_master WHERE type='table' AND name='print_jobs'").sql;
    const nullable = original.replace(/tracked_deck_id\s+INTEGER\s+NOT\s+NULL/i, 'tracked_deck_id INTEGER')
      .replace(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`]?print_jobs["`]?/i, 'CREATE TABLE print_jobs_nullable');
    if (nullable === original || /tracked_deck_id\s+INTEGER\s+NOT\s+NULL/i.test(nullable)) throw new Error('Could not migrate standalone print-job storage');
    const definitions = all("SELECT sql FROM sqlite_master WHERE tbl_name='print_jobs' AND type IN ('index','trigger') AND sql IS NOT NULL");
    db.run('BEGIN IMMEDIATE');
    try {
      db.run(nullable);
      db.run('INSERT INTO print_jobs_nullable SELECT * FROM print_jobs');
      db.run('DROP TABLE print_jobs');
      db.run('ALTER TABLE print_jobs_nullable RENAME TO print_jobs');
      for (const definition of definitions) db.run(definition.sql);
      db.run('COMMIT');
    } catch (error) {
      db.run('ROLLBACK');
      throw error;
    }
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_print_jobs_user_deck ON print_jobs(user_id, tracked_deck_id, created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_print_jobs_state ON print_jobs(state, queued_at, created_at)');
  // Optional scheduling metadata upgrades without rewriting old PDF manifests,
  // pass order, claim identities or spooler receipts.
  for (const column of ['workflow', 'back_request_json', 'cancel_requested', 'cancel_request_id', 'source_job_id']) {
    if (!all('PRAGMA table_info(print_jobs)').some(item => item.name === column)) db.run(`ALTER TABLE print_jobs ADD COLUMN ${column} TEXT`);
  }
  // Files can be unlinked only after the account and its receipts are durably
  // deleted. Keep the exact directories to retry if the process stops there.
  db.run(`CREATE TABLE IF NOT EXISTS print_file_purges (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, job_ids_json TEXT NOT NULL
  )`);
  // A rolled-back server may resume preparation with a worker that ignores foil color.
  db.run(`CREATE TRIGGER IF NOT EXISTS print_jobs_confirm_foil_profile
    BEFORE UPDATE OF manifest_json ON print_jobs
    WHEN json_extract(OLD.plan_json, '$.foilProfile') IS NOT NULL
      AND json_extract(NEW.manifest_json, '$.foilProfile') IS NOT json_extract(OLD.plan_json, '$.foilProfile')
    BEGIN
      SELECT RAISE(ABORT, 'The PDF generator did not confirm the requested foil color profile');
    END`);
  // The same guard for the small white text setting; either choice can be used alone.
  db.run(`CREATE TRIGGER IF NOT EXISTS print_jobs_confirm_text_profile
    BEFORE UPDATE OF manifest_json ON print_jobs
    WHEN json_extract(OLD.plan_json, '$.textProfile') IS NOT NULL
      AND json_extract(NEW.manifest_json, '$.textProfile') IS NOT json_extract(OLD.plan_json, '$.textProfile')
    BEGIN
      SELECT RAISE(ABORT, 'The PDF generator did not confirm the requested small white text setting');
    END`);
  // Choices for individual cards need the same confirmation.
  db.run(`CREATE TRIGGER IF NOT EXISTS print_jobs_confirm_text_choices
    BEFORE UPDATE OF manifest_json ON print_jobs
    WHEN json_extract(OLD.plan_json, '$.textChoices') IS NOT NULL
      AND json_extract(NEW.manifest_json, '$.textChoices') IS NOT json_extract(OLD.plan_json, '$.textChoices')
    BEGIN
      SELECT RAISE(ABORT, 'The PDF generator did not confirm the requested small white text setting');
    END`);
  db.run(`CREATE TABLE IF NOT EXISTS print_job_events (
    job_id TEXT NOT NULL, event_id TEXT NOT NULL, request_hash TEXT NOT NULL,
    event_json TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(job_id, event_id)
  )`);
  // New queue transitions only; there is intentionally no history backfill.
  // Account purges already delete print_jobs, cascading these frozen labels.
  db.run(`CREATE TABLE IF NOT EXISTS print_queue_notifications (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE REFERENCES print_jobs(id) ON DELETE CASCADE,
    station_id TEXT NOT NULL, deck_name TEXT NOT NULL, requester_name TEXT NOT NULL,
    total_copies INTEGER NOT NULL, queued_at TEXT NOT NULL,
    delivered_at TEXT, acknowledged_at TEXT, status TEXT
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_print_queue_notifications_pending ON print_queue_notifications(station_id, status, queued_at)');

  // Station telemetry stays in memory; commands and acknowledgements survive
  // server restarts. Retain command identities to prevent accidental replay.
  db.run(`CREATE TABLE IF NOT EXISTS print_station_commands (
    id TEXT PRIMARY KEY, station_id TEXT NOT NULL, requester_id INTEGER NOT NULL,
    request_key TEXT NOT NULL, request_hash TEXT NOT NULL, payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
    delivered_at TEXT, acknowledged_at TEXT, message TEXT, receipt_hash TEXT,
    UNIQUE(requester_id, request_key)
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_print_station_commands_pending ON print_station_commands(station_id, status, created_at)');
  db.run(`CREATE TABLE IF NOT EXISTS print_station_events (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL,
    event_hash TEXT NOT NULL, received_at TEXT NOT NULL
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS print_station_controls (
    station_id TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0
  )`);
  db.run("INSERT OR IGNORE INTO print_station_controls (station_id, paused) VALUES ('household', 0)");

  // Migration: store MPC art overrides per deck (JSON blob)
  try {
    db.run('ALTER TABLE tracked_decks ADD COLUMN mpc_art_overrides TEXT');
  } catch {
    // Column already exists — ignore
  }
  // Revisions distinguish intervening saves/resets even when artwork returns to
  // the same bytes. Preserve legacy choices and start their revision at zero.
  if (!all('PRAGMA table_info(tracked_decks)').some(column => column.name === 'mpc_art_revision')) {
    db.run('ALTER TABLE tracked_decks ADD COLUMN mpc_art_revision INTEGER NOT NULL DEFAULT 0');
  }
  // White text choices for individual printings (JSON list).
  if (!all('PRAGMA table_info(tracked_decks)').some(column => column.name === 'print_text_choices')) {
    db.run('ALTER TABLE tracked_decks ADD COLUMN print_text_choices TEXT');
  }

  // One-shot cleanup: email/reset tokens are stored as SHA-256 hashes now, so any
  // rows written before that cutover hold plaintext values that can never match a
  // hashed lookup. They are dead weight (and the plaintext we stopped keeping) —
  // drop them once. Affected users simply request a fresh link.
  const tokenCutover = get("SELECT value FROM server_settings WHERE key = 'token_hash_cutover_done'");
  if (!tokenCutover) {
    db.run('DELETE FROM password_reset_tokens');
    db.run('DELETE FROM email_verification_tokens');
    db.run("INSERT OR REPLACE INTO server_settings (key, value) VALUES ('token_hash_cutover_done', '1')");
  }

  // Data repair: collection imports before v2.40.1 used a buggy regex that
  // captured the last word of a set-less multi-word card name as the
  // collector number ("4 Lightning Bolt" → name "Lightning", cn "Bolt").
  // Real collector numbers always contain a digit, so a digit-free collector
  // number on a row without a set code is that bug. Glue the word back onto
  // the name and merge with any existing correct row. Idempotent: repaired
  // rows no longer match the criterion.
  const buggedCollectionRows = all(`
    SELECT id, user_id, card_name, collector_number, quantity, is_foil
    FROM collection_cards
    WHERE COALESCE(set_code, '') = ''
      AND COALESCE(collector_number, '') != ''
      AND collector_number NOT GLOB '*[0-9]*'
  `);
  for (const row of buggedCollectionRows) {
    const fixedName = `${row.card_name} ${row.collector_number}`;
    const existing = get(
      'SELECT id FROM collection_cards WHERE user_id = ? AND card_name = ? AND COALESCE(set_code, "") = "" AND COALESCE(collector_number, "") = "" AND is_foil = ? AND id != ?',
      [row.user_id, fixedName, row.is_foil, row.id]
    );
    // Direct db.run (not the persisting run() helper): initDb persists once at
    // the end, and per-row whole-file rewrites would be pure write
    // amplification here. Safe because this repair is idempotent.
    if (existing) {
      db.run('UPDATE collection_cards SET quantity = quantity + ? WHERE id = ?', [row.quantity, existing.id]);
      db.run('DELETE FROM collection_cards WHERE id = ?', [row.id]);
    } else {
      db.run('UPDATE collection_cards SET card_name = ?, collector_number = NULL WHERE id = ?', [fixedName, row.id]);
    }
  }
  if (buggedCollectionRows.length > 0) {
    console.log(`Repaired ${buggedCollectionRows.length} collection rows damaged by the pre-v2.40.1 import parser`);
  }

  persist();
  // Snapshot a known-good backup once at boot, from the state we just loaded and
  // migrated. Cheap (one copy per start) and guarantees a recent .bak exists.
  backupDb();
  return db;
}

/**
 * Durably write the whole database. sql.js has no incremental write, so every
 * call serializes the full file — but it does so atomically: write to a temp
 * file, fsync it, then rename over the live path. rename(2) is atomic on a POSIX
 * filesystem, so a crash (SIGKILL, OOM, power loss) at any instant leaves the
 * live file either fully old or fully new — never truncated. See audit C3.
 */
export function persist() {
  if (!db) return;
  const data = exportDatabase();
  const fd = openSync(TMP_PATH, 'w');
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(TMP_PATH, DB_PATH);
}

// sql.js export closes/reopens the SQLite connection, resetting connection
// pragmas. Restore foreign keys immediately or later account/deck deletions
// silently leave credentials, outboxes, and other dependent rows behind.
export function exportDatabase() {
  if (transactionActive) throw new Error('Cannot export the database during a transaction');
  try {
    return Buffer.from(db.export());
  } finally {
    db.run('PRAGMA foreign_keys = ON');
  }
}

/**
 * Copy the live file to the backup path. Best-effort — a failed backup must
 * never take down a running server. Called at boot and on graceful shutdown.
 */
export function backupDb() {
  // Back up the VALIDATED in-memory image, never the bytes on disk. Copying the
  // live file could promote a corrupt/torn file over a known-good backup — the
  // one copy that recovery depends on.
  if (!db) return;
  try {
    const fd = openSync(`${BAK_PATH}.tmp`, 'w');
    try {
      writeFileSync(fd, exportDatabase());
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(`${BAK_PATH}.tmp`, BAK_PATH);
  } catch (err) {
    console.error('Backup failed (non-fatal):', err.message);
    try {
      if (existsSync(`${BAK_PATH}.tmp`)) unlinkSync(`${BAK_PATH}.tmp`);
    } catch {
      // ignore cleanup failure
    }
  }
}

// Helper to run a query and return all rows as objects
export function all(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

// Helper to get a single row
export function get(sql, params = []) {
  const rows = all(sql, params);
  return rows[0] || null;
}

// Helper to run an INSERT/UPDATE/DELETE and return info
export function run(sql, params = []) {
  db.run(sql, params);
  const lastId = db.exec('SELECT last_insert_rowid() as id')[0]?.values[0]?.[0];
  const changes = db.getRowsModified();
  if (!transactionActive) persist();
  return { lastInsertRowid: lastId, changes };
}

// Keep related writes in a single SQLite commit and a single durable file
// replacement, restoring memory if either phase fails. Callbacks must stay
// synchronous: no network calls while locked.
export function transaction(callback) {
  if (transactionActive) throw new Error('Nested transactions are not supported');
  // Export before BEGIN: sql.js export reopens the connection, so exporting an
  // active transaction would discard its writes. Restore connection pragmas too.
  const previous = exportDatabase();
  try {
    db.run('BEGIN IMMEDIATE');
    transactionActive = true;
    const result = callback();
    if (result?.then) throw new Error('Transaction callbacks must be synchronous');
    db.run('COMMIT');
    transactionActive = false;
    persist();
    return result;
  } catch (error) {
    // COMMIT may already have succeeded when the atomic file write fails. A
    // SQL rollback alone cannot undo that state or its idempotency receipts.
    const Database = db.constructor;
    db.close();
    db = new Database(previous);
    db.run('PRAGMA foreign_keys = ON');
    throw error;
  } finally {
    transactionActive = false;
  }
}

export function getDb() {
  return db;
}

/** Commit related statements and persist once; restore memory if disk persistence fails. */
export function runTransaction(statements) {
  return transaction(() => {
    for (const { sql, params = [] } of statements) db.run(sql, params);
  });
}
