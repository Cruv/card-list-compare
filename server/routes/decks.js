import { Router } from 'express';
import crypto from 'crypto';
import { all, get, run, runTransaction, transaction } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { existsSync, createReadStream } from 'fs';
import { archidektLimiter } from '../middleware/rateLimit.js';
import { requireIntParam, requireMaxLength } from '../middleware/validate.js';
import { parse } from '../../src/lib/parser.js';
import { refreshArchidektDeck, sourceSyncSummary, SourceSyncError } from '../lib/sourceSync.js';
import { fetchCardMetadata } from '../lib/scryfall.js';
import { computeDeckPrices } from '../lib/priceCalculator.js';
import { submitJob, getJobStatus } from '../lib/downloadQueue.js';
import { trackArchidektDeck } from '../lib/deckTracking.js';
import { latestSnapshot } from '../lib/structuredSnapshots.js';
import deckImports from './deckImports.js';

const router = Router();

router.use(requireAuth);
router.use('/import', deckImports);

const deckSummary = `
  SELECT d.*,
    (SELECT MAX(s.created_at) FROM deck_snapshots s WHERE s.tracked_deck_id = d.id) as latest_snapshot_at,
    (SELECT COUNT(*) FROM deck_snapshots s WHERE s.tracked_deck_id = d.id) as snapshot_count,
    CASE WHEN d.source_type = 'manual' THEN 'Manual decks' WHEN o.source_type = 'linked' THEN 'Linked sources' ELSE o.archidekt_username END AS archidekt_username,
    sdv.id as share_id
  FROM tracked_decks d
  JOIN tracked_owners o ON d.tracked_owner_id = o.id
  LEFT JOIN shared_deck_views sdv ON sdv.tracked_deck_id = d.id
`;

router.get('/', (req, res) => {
  const decks = all(`${deckSummary}
    WHERE d.user_id = ?
    ORDER BY d.pinned DESC, d.deck_name ASC
  `, [req.user.userId]);

  // Batch-load all tags (avoids N+1 query per deck)
  const deckIds = decks.map(d => d.id);
  if (deckIds.length > 0) {
    const placeholders = deckIds.map(() => '?').join(',');
    const tagRows = all(
      `SELECT tracked_deck_id, tag FROM deck_tags WHERE tracked_deck_id IN (${placeholders}) ORDER BY tag ASC`,
      deckIds
    );
    const tagMap = new Map();
    for (const row of tagRows) {
      if (!tagMap.has(row.tracked_deck_id)) tagMap.set(row.tracked_deck_id, []);
      tagMap.get(row.tracked_deck_id).push(row.tag);
    }
    for (const deck of decks) {
      deck.tags = tagMap.get(deck.id) || [];
    }
  } else {
    for (const deck of decks) deck.tags = [];
  }

  for (const deck of decks) deck.source_sync = sourceSyncSummary(deck);
  res.json({ decks });
});

router.post('/', archidektLimiter, async (req, res) => {
  const { trackedOwnerId, archidektDeckId, deckName, deckUrl } = req.body;

  if (!trackedOwnerId || !archidektDeckId || !deckName) {
    return res.status(400).json({ error: 'trackedOwnerId, archidektDeckId, and deckName are required' });
  }
  if (typeof archidektDeckId !== 'number' || !Number.isSafeInteger(archidektDeckId) || archidektDeckId <= 0) {
    return res.status(400).json({ error: 'archidektDeckId must be a positive integer' });
  }
  if (!requireMaxLength(res, deckName, 200, 'Deck name')) return;
  if (deckUrl && !requireMaxLength(res, deckUrl, 500, 'Deck URL')) return;

  const owner = get('SELECT * FROM tracked_owners WHERE id = ? AND user_id = ?', [trackedOwnerId, req.user.userId]);
  if (!owner) {
    return res.status(404).json({ error: 'Tracked owner not found' });
  }
  if (owner.source_type === 'manual') return res.status(400).json({ error: 'Choose an Archidekt owner for an upstream deck' });

  try {
    const { deckId, reused } = trackArchidektDeck(req.user.userId, { trackedOwnerId, archidektDeckId, deckName });

    // Fetch initial snapshot and extract commanders
    try {
      await refreshArchidektDeck(req.user.userId, deckId);
    } catch (fetchErr) {
      console.error('Initial snapshot fetch failed:', fetchErr);
    }

    const deck = get('SELECT * FROM tracked_decks WHERE id = ?', [deckId]);
    deck.source_sync = sourceSyncSummary(deck);
    res.status(reused ? 200 : 201).json({ deck, linkedExisting: reused });
  } catch (err) {
    if (err instanceof SourceSyncError) return res.status(err.status).json({ error: err.code, message: err.message });
    console.error('Track deck error:', err);
    res.status(500).json({ error: 'Failed to track deck' });
  }
});

router.post('/refresh-all', archidektLimiter, async (req, res) => {
  const decks = all(
    "SELECT * FROM tracked_decks WHERE user_id = ? AND source_type IN ('archidekt','moxfield','deckcheck')",
    [req.user.userId]
  );

  if (decks.length === 0) {
    return res.json({ results: [], summary: { total: 0, changed: 0, failed: 0, pendingReview: 0 } });
  }

  const results = [];

  for (const deck of decks) {
    try {
      const { changed, coverChanged, pendingReview, message, sourceSync } = await refreshArchidektDeck(req.user.userId, deck.id, { preferSourcePrintings: true });
      results.push({ deckId: deck.id, deckName: deck.deck_name, changed, coverChanged, pendingReview, message, sourceSync });
    } catch (err) {
      console.error(`Refresh failed for deck ${deck.id}:`, err.message);
      results.push({ deckId: deck.id, deckName: deck.deck_name, error: err.message });
    }
  }

  const summary = {
    total: results.length,
    changed: results.filter(r => r.changed).length,
    failed: results.filter(r => r.error).length,
    pendingReview: results.filter(r => r.pendingReview).length,
  };

  res.json({ results, summary });
});

router.delete('/:id', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }

  run('DELETE FROM tracked_decks WHERE id = ?', [id]);
  res.json({ success: true });
});

// Update deck metadata (commanders, notes, pinned, tags, etc.)
router.patch('/:id', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Deck updates must be a JSON object' });
  }
  const { commanders, notifyOnChange, notes, pinned, tags, discordWebhookUrl, priceAlertThreshold, priceAlertMode, autoRefreshHours, ...unknown } = req.body;
  if (Object.keys(unknown).length > 0) {
    return res.status(400).json({ error: 'Unsupported deck update field' });
  }
  if (notifyOnChange !== undefined && typeof notifyOnChange !== 'boolean') {
    return res.status(400).json({ error: 'Notify on change must be a boolean' });
  }
  if (pinned !== undefined && typeof pinned !== 'boolean') {
    return res.status(400).json({ error: 'Pinned must be a boolean' });
  }
  if (deck.source_type === 'manual' && (autoRefreshHours != null || notifyOnChange === true)) {
    return res.status(409).json({ error: 'manual_deck_has_no_upstream', message: 'Manual decks do not refresh from Archidekt.' });
  }

  const statements = [];
  const update = (fields, ...values) => {
    statements.push({ sql: `UPDATE tracked_decks SET ${fields} WHERE id = ?`, params: [...values, id] });
  };
  if (commanders !== undefined) {
    if (!Array.isArray(commanders) || !commanders.every(c => typeof c === 'string')) {
      return res.status(400).json({ error: 'Commanders must be an array of strings' });
    }
    if (commanders.length > 5) {
      return res.status(400).json({ error: 'Too many commanders' });
    }
    const cleaned = commanders.map(c => c.trim()).filter(Boolean);
    update('commanders = ?', JSON.stringify(cleaned));
  }
  if (notifyOnChange !== undefined) {
    update('notify_on_change = ?', Number(notifyOnChange));
  }
  if (notes !== undefined) {
    if (notes !== null && typeof notes !== 'string') {
      return res.status(400).json({ error: 'Notes must be a string or null' });
    }
    if (notes && notes.length > 2000) {
      return res.status(400).json({ error: 'Notes must be under 2000 characters' });
    }
    update('notes = ?', notes?.trim() || null);
  }
  if (pinned !== undefined) {
    update('pinned = ?', Number(pinned));
  }
  if (tags !== undefined) {
    if (!Array.isArray(tags) || !tags.every(t => typeof t === 'string')) {
      return res.status(400).json({ error: 'Tags must be an array of strings' });
    }
    if (tags.length > 10) {
      return res.status(400).json({ error: 'Too many tags (max 10)' });
    }
    const cleaned = [...new Set(tags.map(t => t.trim().toLowerCase()).filter(Boolean))];
    if (cleaned.some(tag => tag.length > 30)) {
      return res.status(400).json({ error: 'Each tag must be under 30 characters' });
    }
    statements.push({ sql: 'DELETE FROM deck_tags WHERE tracked_deck_id = ?', params: [id] });
    for (const tag of cleaned) {
      statements.push({ sql: 'INSERT INTO deck_tags (tracked_deck_id, tag) VALUES (?, ?)', params: [id, tag] });
    }
  }
  if (discordWebhookUrl !== undefined) {
    if (discordWebhookUrl !== null && typeof discordWebhookUrl !== 'string') {
      return res.status(400).json({ error: 'Discord webhook URL must be a string or null' });
    }
    if (discordWebhookUrl && !/^https:\/\/discord(app)?\.com\/api\/webhooks\//.test(discordWebhookUrl)) {
      return res.status(400).json({ error: 'Invalid Discord webhook URL' });
    }
    update('discord_webhook_url = ?', discordWebhookUrl?.trim() || null);
  }
  if (priceAlertThreshold !== undefined) {
    if (priceAlertThreshold !== null && (!Number.isFinite(priceAlertThreshold) || priceAlertThreshold < 0)) {
      return res.status(400).json({ error: 'Price alert threshold must be a positive number or null' });
    }
    // Reset the alert baselines so the next scheduler run re-establishes them
    // from the current price under the new threshold (audit: price-alert baseline).
    update('price_alert_threshold = ?, price_alert_baseline = NULL, price_alert_baseline_budget = NULL', priceAlertThreshold);
  }
  if (priceAlertMode !== undefined) {
    if (priceAlertMode !== null && !['specific', 'cheapest'].includes(priceAlertMode)) {
      return res.status(400).json({ error: 'Price alert mode must be "specific" or "cheapest"' });
    }
    update('price_alert_mode = ?, price_alert_baseline = NULL, price_alert_baseline_budget = NULL', priceAlertMode || 'specific');
  }
  if (autoRefreshHours !== undefined) {
    if (autoRefreshHours !== null && (typeof autoRefreshHours !== 'number' || ![6, 12, 24, 48, 168].includes(autoRefreshHours))) {
      return res.status(400).json({ error: 'Auto-refresh must be 6, 12, 24, 48, or 168 hours (or null to disable)' });
    }
    update('auto_refresh_hours = ?', autoRefreshHours);
  }

  if (statements.length > 0) runTransaction(statements);
  const updated = get('SELECT * FROM tracked_decks WHERE id = ?', [id]);
  // Attach tags
  const updatedTags = all('SELECT tag FROM deck_tags WHERE tracked_deck_id = ? ORDER BY tag ASC', [id]);
  updated.tags = updatedTags.map(t => t.tag);
  res.json({ deck: updated });
});

router.post('/:id/refresh', archidektLimiter, async (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }
  if (deck.source_type === 'manual') {
    return res.status(409).json({ error: 'manual_deck_has_no_upstream', message: 'Manual decks have no upstream source to refresh.' });
  }

  try {
    const { changed, coverChanged, pendingReview, message, sourceSync } = await refreshArchidektDeck(req.user.userId, id, { preferSourcePrintings: true });
    res.json({ changed, coverChanged, pendingReview, message, sourceSync });
  } catch (err) {
    if (err instanceof SourceSyncError) return res.status(err.status).json({ error: err.code, message: err.message });
    console.error('Refresh error:', err);
    res.status(502).json({ error: `Failed to refresh from Archidekt: ${err.message}` });
  }
});

// Batch export (for bulk operations)
router.post('/export-batch', (req, res) => {
  const { deckIds } = req.body;
  if (!Array.isArray(deckIds) || deckIds.length === 0) {
    return res.status(400).json({ error: 'deckIds must be a non-empty array' });
  }
  if (deckIds.length > 100) {
    return res.status(400).json({ error: 'Too many decks (max 100)' });
  }

  const results = [];
  for (const deckId of deckIds) {
    const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [deckId, req.user.userId]);
    if (!deck) continue;

    const snap = get(
      'SELECT deck_text FROM deck_snapshots WHERE tracked_deck_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
      [deck.id]
    );

    let cmds = '';
    try { cmds = JSON.parse(deck.commanders || '[]').join(' / '); } catch { /* ignore */ }

    results.push({
      id: deck.id,
      name: deck.deck_name,
      commanders: cmds,
      text: snap?.deck_text || '',
    });
  }

  res.json({ decks: results });
});

// Share a deck (create shared view)
router.post('/:id/share', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }

  // Check if already shared
  const existing = get('SELECT id FROM shared_deck_views WHERE tracked_deck_id = ?', [id]);
  if (existing) {
    return res.json({ shareId: existing.id });
  }

  // Generate unique 8-char ID
  const shareId = crypto.randomBytes(6).toString('base64url');

  run(
    'INSERT INTO shared_deck_views (id, tracked_deck_id, user_id) VALUES (?, ?, ?)',
    [shareId, id, req.user.userId]
  );

  res.status(201).json({ shareId });
});

// Unshare a deck (remove shared view)
router.delete('/:id/share', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }

  run('DELETE FROM shared_deck_views WHERE tracked_deck_id = ? AND user_id = ?', [id, req.user.userId]);
  res.json({ success: true });
});

// Price check — fetch current prices from Scryfall for a deck
router.get('/:id/prices', async (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }

  const snap = latestSnapshot(deck.id);
  if (!snap) {
    return res.json({ snapshotId: null, totalPrice: 0, budgetPrice: 0, cards: [], previousPrice: deck.last_known_price });
  }

  try {
    const result = await computeDeckPrices(deck.id, snap);
    if (!result) {
      return res.status(503).json({ error: 'Complete prices are unavailable. Any saved totals have been preserved.' });
    }
    if (!result.isCurrent) {
      return res.status(409).json({ error: 'The saved deck changed while prices were loading. Check prices again for the current version.' });
    }

    res.json({
      snapshotId: result.snapshotId,
      totalPrice: result.totalPrice,
      budgetPrice: result.budgetPrice,
      previousPrice: deck.last_known_price,
      previousBudgetPrice: deck.last_known_budget_price,
      threshold: deck.price_alert_threshold,
      alertMode: deck.price_alert_mode || 'specific',
      cards: result.cards,
    });
  } catch (err) {
    console.error('Price check error:', err);
    res.status(500).json({ error: 'Failed to fetch prices' });
  }
});

// Price history — return snapshots with recorded prices for chart rendering
router.get('/:id/price-history', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }

  const snapshots = all(
    `SELECT id, nickname, created_at, snapshot_price, snapshot_budget_price
     FROM deck_snapshots
     WHERE tracked_deck_id = ? AND snapshot_price IS NOT NULL
     ORDER BY created_at ASC, id ASC`,
    [deck.id]
  );

  const dataPoints = snapshots.map(s => ({
    snapshotId: s.id,
    price: s.snapshot_price,
    budgetPrice: s.snapshot_budget_price,
    date: s.created_at,
    nickname: s.nickname || null,
  }));

  res.json({
    deckName: deck.deck_name,
    currentPrice: deck.last_known_price,
    currentBudgetPrice: deck.last_known_budget_price,
    dataPoints,
  });
});

// Overlap analysis — find cards shared across tracked decks
router.get('/overlap', (req, res) => {
  const decks = all(
    'SELECT d.id, d.deck_name, d.commanders FROM tracked_decks d WHERE d.user_id = ?',
    [req.user.userId]
  );

  if (decks.length < 2) {
    return res.json({ decks: [], cardIndex: {}, matrix: [] });
  }

  // Batch-fetch one latest snapshot per deck. Timestamps have second precision,
  // so use the insertion ID to break ties, as in the snapshot and export routes.
  const overlapDeckIds = decks.map(d => d.id);
  const overlapPlaceholders = overlapDeckIds.map(() => '?').join(',');
  const latestSnaps = all(`
    SELECT ds.tracked_deck_id, ds.deck_text
    FROM deck_snapshots ds
    WHERE ds.tracked_deck_id IN (${overlapPlaceholders})
      AND ds.id = (
        SELECT id FROM deck_snapshots
        WHERE tracked_deck_id = ds.tracked_deck_id
        ORDER BY created_at DESC, id DESC LIMIT 1
      )
  `, overlapDeckIds);

  const snapMap = new Map();
  for (const row of latestSnaps) {
    snapMap.set(row.tracked_deck_id, row.deck_text);
  }

  // Gather card names per deck from latest snapshot
  const deckCards = []; // Array of { id, name, commanders, cards: Set<lowerName>, totalCards: number }
  for (const deck of decks) {
    const deckText = snapMap.get(deck.id);
    if (!deckText) continue;

    try {
      const parsed = parse(deckText);
      const cardNames = new Set();
      let totalCards = 0;
      for (const [, entry] of parsed.mainboard) {
        cardNames.add(entry.displayName.toLowerCase());
        totalCards += entry.quantity || 1;
      }
      for (const name of parsed.commanders) {
        const cmdLower = name.toLowerCase();
        // Only count commander toward totalCards if not already in mainboard
        // (Archidekt includes commanders in mainboard, so they'd be double-counted)
        if (!cardNames.has(cmdLower)) {
          totalCards += 1;
        }
        cardNames.add(cmdLower);
      }
      let cmds = [];
      try { cmds = JSON.parse(deck.commanders || '[]'); } catch { /* ignore */ }
      deckCards.push({
        id: deck.id,
        name: deck.deck_name,
        commanders: cmds.join(' / '),
        cards: cardNames,
        totalCards,
      });
    } catch { /* skip unparseable */ }
  }

  if (deckCards.length < 2) {
    return res.json({ decks: [], cardIndex: {}, matrix: [] });
  }

  // Build card → deck membership index
  const cardIndex = {}; // lowerName → [deckIndex, ...]
  for (let i = 0; i < deckCards.length; i++) {
    for (const card of deckCards[i].cards) {
      if (!cardIndex[card]) cardIndex[card] = [];
      cardIndex[card].push(i);
    }
  }

  // Filter to only cards that appear in 2+ decks
  const sharedCards = {};
  for (const [card, deckIdxs] of Object.entries(cardIndex)) {
    if (deckIdxs.length >= 2) {
      sharedCards[card] = deckIdxs;
    }
  }

  // Build overlap matrix (how many shared cards between each pair)
  const n = deckCards.length;
  const matrix = Array.from({ length: n }, () => Array(n).fill(0));
  for (const deckIdxs of Object.values(sharedCards)) {
    for (let i = 0; i < deckIdxs.length; i++) {
      for (let j = i + 1; j < deckIdxs.length; j++) {
        matrix[deckIdxs[i]][deckIdxs[j]]++;
        matrix[deckIdxs[j]][deckIdxs[i]]++;
      }
    }
  }

  // Diagonal = total card count in that deck (sum of quantities)
  for (let i = 0; i < n; i++) {
    matrix[i][i] = deckCards[i].totalCards;
  }

  res.json({
    decks: deckCards.map(d => ({ id: d.id, name: d.name, commanders: d.commanders, totalCards: d.totalCards })),
    sharedCards,
    matrix,
  });
});

// Recommendations — suggest staple cards based on color identity and deck gaps
router.get('/:id/recommendations', async (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }

  const snap = get(
    'SELECT deck_text FROM deck_snapshots WHERE tracked_deck_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    [deck.id]
  );
  if (!snap?.deck_text) {
    return res.json({ recommendations: [], analysis: null });
  }

  try {
    const parsed = parse(snap.deck_text);
    let commanders = [];
    try { commanders = JSON.parse(deck.commanders || '[]'); } catch { /* ignore */ }

    // Collect all card names (deck + commanders) for Scryfall lookup
    const cardNames = new Set();
    for (const [, entry] of parsed.mainboard) cardNames.add(entry.displayName);
    for (const name of parsed.commanders) cardNames.add(name);
    for (const c of commanders) cardNames.add(c);

    // Fetch card metadata from Scryfall (type, color identity, prices)
    const scryfallData = await fetchCardMetadata([...cardNames]);

    res.json({ deckName: deck.deck_name, commanders, cardData: Object.fromEntries(scryfallData) });
  } catch (err) {
    console.error('Recommendations error:', err);
    res.status(500).json({ error: 'Failed to generate recommendations' });
  }
});

// Notification history for the current user
router.get('/notifications/history', (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
  const offset = (page - 1) * limit;

  const countRow = get(
    'SELECT COUNT(*) as total FROM notification_log WHERE user_id = ?',
    [req.user.userId]
  );
  const total = countRow?.total || 0;

  const notifications = all(
    `SELECT nl.id, nl.tracked_deck_id, nl.notification_type, nl.channel, nl.subject, nl.details, nl.created_at,
            d.deck_name
     FROM notification_log nl
     LEFT JOIN tracked_decks d ON nl.tracked_deck_id = d.id
     WHERE nl.user_id = ?
     ORDER BY nl.created_at DESC
     LIMIT ? OFFSET ?`,
    [req.user.userId, limit, offset]
  );

  res.json({ notifications, total, page, limit });
});

/**
 * POST /api/decks/:id/download-images — Submit a background image download job.
 * Returns job ID for polling. Reuses existing completed/in-progress jobs.
 * Body: { snapshotId? } — defaults to latest snapshot.
 */
router.post('/:id/download-images', async (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?',
    [id, req.user.userId]);
  if (!deck) {
    return res.status(404).json({ error: 'Tracked deck not found' });
  }

  const { snapshotId } = req.body || {};

  // Verify snapshot exists before queueing
  let snap;
  if (snapshotId) {
    snap = get('SELECT id FROM deck_snapshots WHERE id = ? AND tracked_deck_id = ?',
      [snapshotId, deck.id]);
  } else {
    snap = get('SELECT id FROM deck_snapshots WHERE tracked_deck_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
      [deck.id]);
  }
  if (!snap) {
    return res.status(404).json({ error: 'No snapshot found. Refresh the deck first.' });
  }

  try {
    const { job, isExisting } = submitJob(req.user.userId, deck.id, snap.id);
    res.status(isExisting ? 200 : 202).json(formatJobResponse(job, deck.id));
  } catch (err) {
    if (err.message.includes('pending downloads') || err.message.includes('queue is full')) {
      return res.status(429).json({ error: err.message });
    }
    console.error('Download job submission error:', err);
    res.status(500).json({ error: 'Failed to start download' });
  }
});

/**
 * GET /api/decks/:id/download-jobs/:jobId — Poll download job status.
 */
router.get('/:id/download-jobs/:jobId', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const { jobId } = req.params;
  if (!jobId || typeof jobId !== 'string' || jobId.length > 32) {
    return res.status(400).json({ error: 'Invalid job ID' });
  }

  const job = getJobStatus(jobId);
  if (!job || job.user_id !== req.user.userId || job.tracked_deck_id !== id) {
    return res.status(404).json({ error: 'Download job not found' });
  }

  res.json(formatJobResponse(job, id));
});

/**
 * GET /api/decks/:id/download-jobs/:jobId/file — Download completed ZIP.
 */
router.get('/:id/download-jobs/:jobId/file', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const { jobId } = req.params;
  const job = getJobStatus(jobId);
  if (!job || job.user_id !== req.user.userId || job.tracked_deck_id !== id) {
    return res.status(404).json({ error: 'Download not found' });
  }

  if (job.status !== 'completed' || !job.file_path) {
    return res.status(400).json({ error: 'Download is not ready yet' });
  }

  if (job.expired) {
    return res.status(410).json({ error: 'Download has expired. Submit a new request.' });
  }

  if (!existsSync(job.file_path)) {
    return res.status(410).json({ error: 'Download file has been cleaned up. Submit a new request.' });
  }

  const deck = get('SELECT deck_name FROM tracked_decks WHERE id = ?', [job.tracked_deck_id]);
  const safeName = (deck?.deck_name || 'deck').replace(/[^a-zA-Z0-9 _-]/g, '').replace(/\s+/g, '_');

  res.set({
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${safeName}_card_images.zip"`,
    'Content-Length': job.file_size,
  });

  createReadStream(job.file_path).pipe(res);
});

function formatJobResponse(job, _deckId) {
  const response = {
    jobId: job.id,
    status: job.status,
    totalImages: job.total_images || 0,
    downloadedImages: job.downloaded_images || 0,
    cachedImages: job.cached_images || 0,
    createdAt: job.created_at,
  };

  if (job.status === 'completed') {
    response.downloadUrl = `/api/decks/${job.tracked_deck_id}/download-jobs/${job.id}/file`;
    response.fileSize = job.file_size;
    response.expiresAt = job.expires_at;
    response.completedAt = job.completed_at;
  }

  if (job.status === 'failed') {
    response.error = job.error;
  }

  return response;
}

// ── MPC Art Overrides ──────────────────────────────────────

function isMpcArtEntry(entry) {
  return Array.isArray(entry) && entry.length === 2
    && typeof entry[0] === 'string' && entry[0].trim().length > 0
    && entry[1] !== null && typeof entry[1] === 'object' && !Array.isArray(entry[1]);
}

function mpcArtSnapshot(deck) {
  let overrides = [];
  if (deck.mpc_art_overrides) {
    try {
      const stored = JSON.parse(deck.mpc_art_overrides);
      if (Array.isArray(stored)) overrides = stored.filter(isMpcArtEntry);
    } catch { /* Corrupted legacy choices must not break the artwork picker. */ }
  }
  return { overrides, configured: deck.mpc_art_overrides != null, revision: deck.mpc_art_revision };
}

/**
 * GET /api/decks/:id/mpc-overrides — Load saved MPC art choices for a deck.
 * Returns: { overrides: [[cardName, {identifier, thumbnailUrl, dpi, sourceName, extension}], ...], configured, revision }
 * configured distinguishes a deliberate Reset Art from never-configured local migration.
 */
router.get('/:id/mpc-overrides', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;
  const deck = get('SELECT mpc_art_overrides, mpc_art_revision FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) return res.status(404).json({ error: 'Deck not found' });
  res.json(mpcArtSnapshot(deck));
});

/**
 * PUT /api/decks/:id/mpc-overrides — Save MPC art choices for a deck.
 * Body: { overrides: [[cardName, {identifier, thumbnailUrl, dpi, sourceName, extension}], ...], baseRevision }
 */
router.put('/:id/mpc-overrides', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;
  const deck = get('SELECT mpc_art_overrides, mpc_art_revision FROM tracked_decks WHERE id = ? AND user_id = ?', [id, req.user.userId]);
  if (!deck) return res.status(404).json({ error: 'Deck not found' });

  const { overrides, baseRevision } = req.body || {};
  if (baseRevision === undefined) {
    return res.status(428).json({
      error: 'Reload CLC before saving artwork. This client does not support conflict-safe saves.',
      code: 'ARTWORK_REVISION_REQUIRED',
    });
  }
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) {
    return res.status(400).json({ error: 'baseRevision must be a nonnegative safe integer' });
  }
  if (!Array.isArray(overrides)) return res.status(400).json({ error: 'overrides must be an array' });

  // Validate and cap size (max 612 cards × ~200 bytes each ≈ 120KB)
  if (overrides.length > 612) return res.status(400).json({ error: 'Too many overrides' });
  if (!overrides.every(isMpcArtEntry)) {
    return res.status(400).json({ error: 'overrides must contain card-name and artwork-object pairs' });
  }
  if (baseRevision !== deck.mpc_art_revision) {
    return res.status(409).json({
      error: 'Artwork changed in another tab or device. Review the saved choices before saving again.',
      code: 'ARTWORK_CONFLICT',
      ...mpcArtSnapshot(deck),
    });
  }
  if (baseRevision === Number.MAX_SAFE_INTEGER) {
    return res.status(409).json({ error: 'Artwork revision limit reached. Contact an administrator.', code: 'ARTWORK_REVISION_EXHAUSTED' });
  }

  // Keep [] as an explicit reset. NULL is reserved for a deck that has never
  // saved choices, so another device cannot restore stale local art after reset.
  const json = JSON.stringify(overrides);
  const revision = transaction(() => {
    const { changes } = run(`UPDATE tracked_decks SET mpc_art_overrides = ?, mpc_art_revision = mpc_art_revision + 1
      WHERE id = ? AND user_id = ? AND mpc_art_revision = ?`, [json, id, req.user.userId, baseRevision]);
    // Route execution and the transaction are synchronous. A failed conditional
    // update is an invariant failure, never permission to write without a guard.
    if (changes !== 1) throw new Error('Artwork changed while saving');
    return baseRevision + 1;
  });
  res.json({ saved: true, count: overrides.length, revision });
});

// Register after static library routes so names such as /overlap keep their routes.
router.get('/:id', (req, res) => {
  const id = requireIntParam(req, res, 'id');
  if (id === null) return;

  const deck = get(`${deckSummary} WHERE d.user_id = ? AND d.id = ?`, [req.user.userId, id]);
  if (!deck) return res.status(404).json({ error: 'Tracked deck not found' });

  deck.tags = all('SELECT tag FROM deck_tags WHERE tracked_deck_id = ? ORDER BY tag ASC', [id]).map(row => row.tag);
  deck.source_sync = sourceSyncSummary(deck);
  res.json({ deck });
});

export default router;
