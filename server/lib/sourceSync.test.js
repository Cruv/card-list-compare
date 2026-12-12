import { printingAnnotation } from '../../src/lib/cardIdentity.js';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

vi.mock('./archidekt.js', () => ({ fetchDeck: vi.fn() }));
vi.mock('./priceCalculator.js', () => ({ computeDeckPrices: vi.fn(async () => null) }));
vi.mock('../middleware/rateLimit.js', () => ({ archidektLimiter: (_req, _res, next) => next() }));

let directory, db, source, snapshots, proposals, fetchDeck, session, sourceRouter, deckRouter;
const baseText = '1 Sol Ring (CMM) [396]';
const localText = `${baseText}\n1 Island (DMU) [265]`;
const changedText = `2 Sol Ring (CMM) [396]`;
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'clc-source-sync-'));
  process.env.DB_PATH = join(directory, 'test.db');
  process.env.JWT_SECRET = 'test-only-source-sync-secret';
  vi.resetModules();
  db = await import('../db.js'); await db.initDb();
  (await import('./integrationSchema.js')).initIntegrationSchema();
  source = await import('./sourceSync.js');
  snapshots = await import('./structuredSnapshots.js');
  proposals = await import('./deckProposals.js');
  fetchDeck = (await import('./archidekt.js')).fetchDeck; fetchDeck.mockReset();
  for (const id of [1, 2]) {
    db.run('INSERT INTO users (id,username,password_hash) VALUES (?,?,?)', [id, `user${id}`, 'test']);
    db.run('INSERT INTO tracked_owners (id,user_id,archidekt_username) VALUES (?,?,?)', [id, id, `owner${id}`]);
    db.run('INSERT INTO tracked_decks (id,user_id,tracked_owner_id,archidekt_deck_id,deck_name) VALUES (?,?,?,?,?)', [id, id, id, id, `Deck ${id}`]);
  }
  const auth = await import('../middleware/auth.js');
  session = [null, ...[1, 2].map(id => auth.createToken({ id, username: `user${id}` }))];
  sourceRouter = (await import('../routes/sourceSync.js')).default;
  deckRouter = (await import('../routes/decks.js')).default;
});
afterEach(() => {
  delete process.env.DB_PATH; delete process.env.JWT_SECRET;
  rmSync(directory, { recursive: true, force: true });
});
const observe = (text = baseText, overrides = {}) => source.observeSource(1, 1, { rawText: text, text, name: 'Archidekt deck', ...overrides });
const state = () => source.sourceSyncState(1, 1);
const count = () => db.get('SELECT COUNT(*) AS count FROM deck_snapshots WHERE tracked_deck_id = 1').count;
function addSnapshot(text) {
  return String(db.run('INSERT INTO deck_snapshots (tracked_deck_id,deck_text) VALUES (1,?)', [text]).lastInsertRowid);
}
function useReviewedProvider() {
  db.run("UPDATE tracked_decks SET source_type = 'deckcheck' WHERE id = 1");
}
function stageLegacyArchidektCandidate(text = changedText) {
  db.run(`INSERT INTO deck_source_sync (deck_id, revision, source_raw_text, source_text, pending)
    VALUES (1, 1, ?, ?, 1) ON CONFLICT(deck_id) DO UPDATE SET revision = revision + 1,
      source_raw_text = excluded.source_raw_text, source_text = excluded.source_text, pending = 1`, [text, text]);
}
function acceptProposal(text = localText) {
  const current = snapshots.latestSnapshot(1);
  const { receipt } = proposals.submitProposal(1, '1', { operationId: randomUUID(), baseSnapshotId: String(current.id),
    baseText: current.deck_text, baseTextHash: snapshots.textHash(current.deck_text), proposedText: text });
  return proposals.reviewProposal(1, '1', receipt.proposalId, { operationId: randomUUID(), action: 'accept',
    expectedProposalRevision: receipt.proposalRevision, expectedLatestSnapshotId: receipt.currentLatestSnapshotId,
    expectedLatestTextHash: receipt.currentLatestTextHash });
}
function review(action = 'keep', extra = {}) {
  const current = state();
  return { operationId: randomUUID(), expectedRevision: current.revision, expectedCurrentSnapshotId: current.currentSnapshotId,
    expectedCurrentTextHash: current.currentTextHash, action, ...extra };
}
function upstream(quantity = 1, overrides = {}) {
  return { name: 'Archidekt deck', cards: [{ quantity, card: { oracleCard: { name: 'Sol Ring' },
    edition: { editioncode: 'CMM' }, collectorNumber: '396' }, categories: [], ...overrides }] };
}
function request(router, method, url, token, body) {
  return new Promise((resolve, reject) => {
    const req = { method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, body };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
      json(value) { resolve({ status: this.statusCode, body: value }); return this; } };
    router.handle(req, res, error => error ? reject(error) : resolve({ status: 404 }));
  });
}

it('updates the featured cover separately from snapshots and ignores untrusted image origins', async () => {
  const custom = 'https://card-images.archidekt.com/art/front/a/b/custom.webp?12345';
  const featured = 'https://cards.scryfall.io/art_crop/front/c/d/default.jpg';
  const cover = () => db.get('SELECT source_cover_url FROM tracked_decks WHERE id = 1').source_cover_url;
  const refresh = async fields => {
    fetchDeck.mockResolvedValue({ ...upstream(), ...fields });
    return source.refreshArchidektDeck(1, 1);
  };
  await refresh({ customFeatured: custom, featured });
  expect(cover()).toBe(custom);
  await refresh({});
  expect(cover()).toBe(custom);
  expect(await refresh({ customFeatured: 'https://card-images.archidekt.com.invalid/a', featured })).toMatchObject({
    changed: false, coverChanged: true,
  });
  expect(cover()).toBe(featured);
  await refresh({ customFeatured: null, featured: null });
  expect(cover()).toBeNull();
  expect(count()).toBe(1);
});

it('preserves an accepted ManaSync edit when Archidekt is unchanged, then saves the changed source alongside it', () => {
  expect(observe()).toMatchObject({ changed: true, pendingReview: false, sourceSync: { status: 'synced', revision: 1 } });
  const paperId = state().currentSnapshotId;
  db.run('UPDATE tracked_decks SET paper_snapshot_id = ? WHERE id = 1', [paperId]);
  const accepted = acceptProposal();
  expect(observe()).toMatchObject({ changed: false, pendingReview: false, sourceSync: { status: 'local_changes', currentSnapshotId: accepted.resultSnapshotId } });
  expect(observe(changedText)).toMatchObject({ changed: true, pendingReview: false, previousText: localText, sourceSync: {
    status: 'synced', baseText: changedText, sourceText: changedText, currentText: changedText } });
  expect(count()).toBe(3);
  expect(db.get('SELECT deck_text FROM deck_snapshots WHERE id = ?', [accepted.resultSnapshotId]).deck_text).toBe(localText);
  expect(db.get('SELECT paper_snapshot_id FROM tracked_decks WHERE id = 1').paper_snapshot_id).toBe(Number(paperId));
  expect(db.get('SELECT COUNT(*) AS count FROM collection_cards').count).toBe(0);
});

it('saves the first different Archidekt observation on a legacy deck and keeps the previous version', () => {
  expect(state()).toMatchObject({ status: 'unknown', revision: 0, currentText: null });
  const previous = addSnapshot(localText);
  expect(observe()).toMatchObject({ changed: true, pendingReview: false, sourceSync: { baseText, currentText: baseText } });
  expect(db.get('SELECT deck_text FROM deck_snapshots WHERE id = ?', [previous]).deck_text).toBe(localText);
  expect(observe(changedText)).toMatchObject({ changed: true, sourceSync: { status: 'synced', currentText: changedText } });
});

it('establishes a legacy baseline without replacing saved printings or formatting when the lineup matches', () => {
  const savedText = '1 Sol Ring (lcc) 313 *F*\r\n';
  addSnapshot(savedText);
  expect(observe()).toMatchObject({ changed: false, pendingReview: false,
    sourceSync: { status: 'synced', baseText: savedText, currentText: savedText, sourceText: baseText } });
  expect(count()).toBe(1);
});

it('keep acknowledges once, leaves the digital head intact and only asks again for another source change', () => {
  useReviewedProvider();
  observe(); acceptProposal(); observe(changedText);
  const operation = review();
  const kept = source.reviewSource(1, 1, operation);
  expect(kept).toMatchObject({ status: 'local_changes', baseText: changedText, sourceText: changedText, currentText: localText, pending: false, resultSnapshotId: null });
  expect(observe(changedText)).toMatchObject({ changed: false, pendingReview: false });
  expect(source.reviewSource(1, 1, operation)).toEqual({ ...kept, replayed: true });
  expect(() => source.reviewSource(1, 1, { ...operation, action: 'source' })).toThrow('operation_conflict');
  expect(count()).toBe(2);
  expect(observe('3 Sol Ring (CMM) [396]')).toMatchObject({ changed: false, pendingReview: true });
});

it.each(['source', 'merge'])('atomically applies %s once and replays the original receipt after restart and later edits', async action => {
  useReviewedProvider();
  observe(); acceptProposal(); observe(changedText);
  const exact = 'Mainboard\r\n2 Sol Ring (CMM) 396\r\n1 Island (DMU) 265\r\n// exact note  \r\n';
  const operation = review(action, action === 'merge' ? { reviewedText: exact } : {});
  const applied = source.reviewSource(1, 1, operation);
  expect(applied.currentText).toBe(action === 'merge' ? exact : changedText);
  expect(applied.status).toBe(action === 'merge' ? 'local_changes' : 'synced');
  expect(applied.currentSnapshotId).toBe(applied.resultSnapshotId);
  expect(snapshots.latestSnapshot(1).nickname).toBe(action === 'source' ? 'Reviewed DeckCheck source' : 'Reviewed source merge');
  expect(count()).toBe(3);
  addSnapshot('1 Newer Manual Card');
  vi.resetModules(); db = await import('../db.js'); await db.initDb(); source = await import('./sourceSync.js');
  expect(source.reviewSource(1, 1, operation)).toEqual({ ...applied, replayed: true });
  expect(state().currentText).toBe('1 Newer Manual Card');
  expect(count()).toBe(4);
});

it.each(['source', 'merge'])('preserves a manually assigned commander when reviewing untagged %s text', action => {
  useReviewedProvider();
  observe(); acceptProposal(); observe(changedText);
  db.run('UPDATE tracked_decks SET commanders = ? WHERE id = 1', [JSON.stringify(['Chosen commander'])]);
  const operation = review(action, action === 'merge' ? { reviewedText: `${changedText}\n1 Mountain` } : {});
  const result = source.reviewSource(1, 1, operation);
  expect(result.resultSnapshotId).not.toBeNull();
  expect(db.get('SELECT commanders FROM tracked_decks WHERE id = 1').commanders).toBe('["Chosen commander"]');
  expect(source.reviewSource(1, 1, operation).replayed).toBe(true);
  expect(count()).toBe(3);
});

it.each([
  ['source', 'replace', 'Commander\n1 New Leader\n\n2 Sol Ring', ['New Leader']],
  ['merge', 'replace', 'Commander\n1 New Leader\n\n2 Sol Ring', ['New Leader']],
  ['source', 'clear explicitly', 'Commander\n\nMainboard\n2 Sol Ring', []],
  ['merge', 'clear explicitly', 'Commander\n\nMainboard\n2 Sol Ring', []],
  ['source', 'remove previous tagged', changedText, []],
  ['merge', 'remove previous tagged', changedText, []],
])('lets %s review %s commander metadata', (action, _change, text, expected) => {
  useReviewedProvider();
  observe();
  addSnapshot(`Commander\n1 Old Leader\n\n${localText}`);
  db.run('UPDATE tracked_decks SET commanders = ? WHERE id = 1', [JSON.stringify(['Old Leader'])]);
  observe(text);
  source.reviewSource(1, 1, review(action, action === 'merge' ? { reviewedText: text } : {}));
  expect(JSON.parse(db.get('SELECT commanders FROM tracked_decks WHERE id = 1').commanders)).toEqual(expected);
});

it('rejects changed source revisions, changed current snapshot pins, foreign accounts and invalid merge requests', () => {
  useReviewedProvider();
  observe(); acceptProposal(); observe(changedText);
  const stale = review('source');
  observe('3 Sol Ring (CMM) [396]');
  expect(() => source.reviewSource(1, 1, stale)).toThrow('source_changed');
  const currentStale = review('source'); addSnapshot(localText);
  expect(() => source.reviewSource(1, 1, currentStale)).toThrow('latest_changed');
  expect(() => source.reviewSource(1, 1, { ...review('source'), expectedCurrentTextHash: '0'.repeat(64) })).toThrow('latest_changed');
  expect(() => source.reviewSource(2, 1, review())).toThrow('deck_not_found');
  expect(() => source.sourceSyncState(2, 1)).toThrow('deck_not_found');
  for (const reviewedText of ['', '  ', 'x'.repeat(500001)]) {
    expect(() => source.reviewSource(1, 1, review('merge', { reviewedText }))).toThrow('invalid_source_review');
  }
  expect(() => source.reviewSource(1, 1, review('keep', { reviewedText: '1 Sol Ring' }))).toThrow('invalid_source_review');
});

it('rolls back the source decision and digital snapshot if durable receipt storage fails', () => {
  useReviewedProvider();
  observe(); acceptProposal(); observe(changedText);
  const before = state();
  db.run("CREATE TRIGGER fail_source_receipt BEFORE INSERT ON deck_source_reviews BEGIN SELECT RAISE(ABORT, 'receipt failure'); END");
  expect(() => source.reviewSource(1, 1, review('source'))).toThrow('receipt failure');
  expect(state()).toEqual(before);
  expect(count()).toBe(2);
});

it('retains exact acknowledged and pending source texts after snapshot pruning and database restart', async () => {
  useReviewedProvider();
  observe();
  const initial = state().currentSnapshotId;
  db.run("UPDATE server_settings SET value = '1' WHERE key = 'max_snapshots_per_deck'");
  acceptProposal(); observe(changedText);
  expect(db.get('SELECT id FROM deck_snapshots WHERE id = ?', [initial])).toBeNull();
  const before = state();
  vi.resetModules(); db = await import('../db.js'); await db.initDb(); source = await import('./sourceSync.js');
  expect(state()).toEqual(before);
  expect(state()).toMatchObject({ baseText, sourceText: changedText, currentText: localText, pending: true });
});

it('treats formatting as equivalent but keeps effective boards, commander, quantities, editions and finish distinct', () => {
  const key = source.sourceTextKey;
  const id = '977c51ab-fbc3-4b90-abbd-9e5e648b345b';
  expect(key(`${baseText}${printingAnnotation(id)}`)).toBe(key(`${baseText} [scryfall:${id}]`));
  expect(key(`${baseText}${printingAnnotation(id)}`)).not.toBe(key(baseText));
  expect(key('1 Sol Ring (CMM) [396]\n1 Island (DMU) 265')).toBe(key('1 Island (dmu) [265]\r\n1 Sol Ring (cmm) 396\r\n'));
  expect(key(localText)).not.toBe(key(`${baseText}\n\n1 Island (DMU) [265]`));
  expect(key('1 Sol Ring (CMM) 396\n\n1 Sol Ring (LCC) 313'))
    .not.toBe(key('1 Sol Ring (LCC) 313\n\n1 Sol Ring (CMM) 396'));
  expect(key('Commander\n1 Partner\nMainboard\n1 Sol Ring\nSideboard\n1 Dispel'))
    .toBe(key('# Commander\n1 Partner\n// Mainboard\n1 Sol Ring\n# Sideboard\n1 Dispel'));
  expect(key(baseText)).not.toBe(key(`Commander\n${baseText}`));
  expect(key(baseText)).not.toBe(key(`${baseText} *F*`));
  expect(key(baseText)).not.toBe(key('1 Sol Ring (LCC) [396]'));
  expect(key(baseText)).not.toBe(key(changedText));
  useReviewedProvider();
  observe(localText); acceptProposal(`${baseText}\n\n1 Island (DMU) [265]`);
  expect(observe(changedText)).toMatchObject({ changed: false, pendingReview: true });
});

it('preserves old observations and local edits when the next source response lacks an exact printing', async () => {
  observe(baseText, { rawText: '1 Sol Ring' });
  expect(observe('1 Sol Ring (LCC) [313]', { rawText: '1 Sol Ring' })).toMatchObject({ changed: false });
  acceptProposal();
  const before = state();
  const paper = before.currentSnapshotId;
  db.run('UPDATE tracked_decks SET paper_snapshot_id=? WHERE id=1', [paper]);
  for (const set of ['CMM', 'LEA', '']) {
    fetchDeck.mockResolvedValue(upstream(1, { card: { name: 'Sol Ring', edition: { editioncode: set } } }));
    for (const preferSourcePrintings of [true, false]) {
      await expect(source.refreshArchidektDeck(1, 1, { preferSourcePrintings })).rejects.toMatchObject({
        code: 'incomplete_source_printing', message: expect.stringContaining('Sol Ring'),
      });
      expect(state()).toEqual(before);
    }
  }
  expect(count()).toBe(2);
  expect(db.get('SELECT paper_snapshot_id FROM tracked_decks WHERE id=1').paper_snapshot_id).toBe(Number(paper));
});

it('updates main-deck artwork even with etched or incomplete cards on the excluded boards', async () => {
  observe();
  const incoming = upstream(1, { card: { name: 'Sol Ring', edition: { editioncode: 'CMM' }, collectorNumber: '410' } });
  incoming.cards.push(
    { ...upstream().cards[0], modifier: 'Etched', categories: ['Sideboard', { name: 'Maybeboard' }] },
    { categories: ['Commander', 'Considering'] },
  );
  fetchDeck.mockResolvedValue(incoming);
  expect(await source.refreshArchidektDeck(1, 1, { preferSourcePrintings: true })).toMatchObject({
    changed: true, deckText: '1 Sol Ring (CMM) [410]',
  });
  incoming.cards[1].categories = ['Sideboard'];
  await expect(source.refreshArchidektDeck(1, 1)).rejects.toMatchObject({ code: 'unsupported_finish' });
  expect(state().currentText).toBe('1 Sol Ring (CMM) [410]');
  expect(count()).toBe(2);
});

it('preserves exact UUIDs when a later source omits them and still supports legacy copies', async () => {
  const id = '977c51ab-fbc3-4b90-abbd-9e5e648b345b';
  const other = '82d6daa2-5cfd-44a7-b09e-d9d83c7ad9cd';
  const entry = upstream().cards[0];
  const pinned = uid => ({ ...entry, card: { ...entry.card, uid } });
  fetchDeck.mockResolvedValue({ cards: [entry, pinned(id)] });
  const first = await source.refreshArchidektDeck(1, 1);
  expect(first.deckText).toContain(id);
  fetchDeck.mockResolvedValue({ cards: [pinned(id), entry] });
  expect((await source.refreshArchidektDeck(1, 1)).changed).toBe(false);
  fetchDeck.mockResolvedValue({ cards: [entry, entry] });
  await expect(source.refreshArchidektDeck(1, 1, { preferSourcePrintings: true })).rejects.toMatchObject({
    code: 'incomplete_source_printing', message: expect.stringContaining('Sol Ring'),
  });
  expect(state().currentText).toBe(first.deckText);
  fetchDeck.mockResolvedValue({ cards: [entry, pinned(other)] });
  expect((await source.refreshArchidektDeck(1, 1)).deckText).toContain(other);
  fetchDeck.mockResolvedValue({ cards: [{ ...entry, card: { ...entry.card, lang: 'ja' } }] });
  await expect(source.refreshArchidektDeck(1, 1)).rejects.toMatchObject({ code: 'incomplete_source_printing' });
  fetchDeck.mockResolvedValue({ cards: [{ ...entry, language: { code: 'en' } }] });
  expect((await source.refreshArchidektDeck(1, 1)).deckText).toBe(baseText);
});

it('protects the first tracked snapshot when its known printing loses its ID', async () => {
  const id = '977c51ab-fbc3-4b90-abbd-9e5e648b345b';
  const original = `${baseText}${printingAnnotation(id)}`;
  addSnapshot(original);
  fetchDeck.mockResolvedValue(upstream());
  await expect(source.refreshArchidektDeck(1, 1, { preferSourcePrintings: true })).rejects.toMatchObject({
    code: 'incomplete_source_printing', message: expect.stringContaining('Sol Ring'),
  });
  expect(state()).toMatchObject({ currentText: original, baseText: null });
  expect(count()).toBe(1);
});

it('checks the source language against the exact UUID even for an otherwise complete row', async () => {
  const id = '977c51ab-fbc3-4b90-abbd-9e5e648b345b';
  observe();
  const incoming = upstream();
  incoming.cards[0].card.oracleCard.lang = 'ja';
  fetchDeck.mockResolvedValue(incoming);
  await expect(source.refreshArchidektDeck(1, 1)).rejects.toMatchObject({ code: 'incomplete_source_printing' });
  incoming.cards[0].card.uid = id;
  const printing = { id, name: 'Sol Ring', set: 'cmm', collector_number: '396' };
  const lookup = vi.spyOn(globalThis, 'fetch');
  try {
    lookup.mockResolvedValueOnce(Response.json({ data: [{ ...printing, lang: 'en' }] }));
    await expect(source.refreshArchidektDeck(1, 1)).rejects.toMatchObject({ code: 'incomplete_source_printing' });
    expect(count()).toBe(1);
    lookup.mockResolvedValueOnce(Response.json({ data: [{ ...printing, lang: 'ja' }] }));
    expect((await source.refreshArchidektDeck(1, 1)).deckText).toBe(`${baseText}${printingAnnotation(id)}`);
  } finally { lookup.mockRestore(); }
});

it('recovers incomplete source rows only by their exact printing IDs and checks the returned card', async () => {
  observe();
  const id = '977c51ab-fbc3-4b90-abbd-9e5e648b345b';
  const incoming = upstream(1, { card: { name: 'Sol Ring', uid: id, edition: { editioncode: 'CMM' } } });
  const resolved = { id, name: 'Sol Ring', set: 'cmm', collector_number: '410' };
  const lookup = vi.spyOn(globalThis, 'fetch');
  fetchDeck.mockResolvedValue(incoming);
  try {
    for (const mismatch of [{ id: randomUUID() }, { name: 'Island' }, { set: 'c21' }, { collector_number: null }]) {
      lookup.mockResolvedValueOnce(Response.json({ data: [{ ...resolved, ...mismatch }] }));
      await expect(source.refreshArchidektDeck(1, 1, { preferSourcePrintings: true })).rejects.toMatchObject({
        code: 'incomplete_source_printing', message: expect.stringContaining('Sol Ring'),
      });
      expect(state().currentText).toBe(baseText);
      expect(count()).toBe(1);
    }
    incoming.cards.push({ ...incoming.cards[0] });
    lookup.mockResolvedValueOnce(Response.json({ data: [resolved] }));
    const refresh = await source.refreshArchidektDeck(1, 1, { preferSourcePrintings: true });
    expect(refresh.changed).toBe(true);
    expect(snapshots.structuredCards(refresh.deckText).cards).toEqual([
      expect.objectContaining({ name: 'Sol Ring', quantity: 2, setCode: 'CMM', collectorNumber: '410', scryfallId: id }),
    ]);
    const [url, options] = lookup.mock.lastCall;
    expect(url).toBe('https://api.scryfall.com/cards/collection');
    expect(JSON.parse(options.body)).toEqual({ identifiers: [{ id }] });
  } finally { lookup.mockRestore(); }
});

it.each(['/1/refresh', '/refresh-all'])('repairs previously ignored artwork on explicit %s while keeping local deck text and the paper version', async url => {
  const provider = '1 Sol Ring (LCC) [313] *F*';
  const saved = '1x Sol Ring (CMM) [396] [Ramp] #Mana\r\n// keep me\r\n1 Island\r\nMaybeboard\r\n1 Sol Ring (CMM) [396]\r\n';
  observe();
  // The previous release already advanced the raw baseline and left the digital printing stale.
  db.run('UPDATE deck_source_sync SET base_raw_text=?, source_raw_text=?, source_text=? WHERE deck_id=1', [provider, provider, provider]);
  const oldId = addSnapshot(saved);
  db.run('UPDATE tracked_decks SET paper_snapshot_id=? WHERE id=1', [oldId]);
  fetchDeck.mockResolvedValue(upstream(1, { modifier: 'Foil', card: { name: 'Sol Ring', edition: { editioncode: 'LCC' }, collectorNumber: '313' } }));
  expect((await source.refreshArchidektDeck(1, 1)).changed).toBe(false);
  expect((await request(deckRouter, 'POST', url, session[1])).status).toBe(200);
  expect(state()).toMatchObject({ currentText: saved.replace('1x Sol Ring (CMM) [396]', '1x Sol Ring (LCC) [313] *F*'), status: 'local_changes' });
  expect(db.get('SELECT paper_snapshot_id FROM tracked_decks WHERE id=1').paper_snapshot_id).toBe(Number(oldId));
  expect(db.get('SELECT deck_text FROM deck_snapshots WHERE id=?', [oldId]).deck_text).toBe(saved);
  await request(deckRouter, 'POST', url, session[1]);
  expect(count()).toBe(3);
});

it('updates the changed provider copies in a split CSV row without restoring local cuts or moving the commander', () => {
  const upstream = '2 Sol Ring (CMM) [396]\n1 Island (DMU) [265]';
  observe(upstream);
  const header = 'Count,Name,Set,CN,Board,Notes';
  const row = '3,Sol Ring,CMM,396,Commander,"a, ""quoted"" note"';
  const local = [header, row, '1,Negate,M20,69,Main,keep', '1,Island,DMU,265,Maybeboard,maybe', ''].join('\r\n');
  addSnapshot(local);
  db.run("UPDATE tracked_decks SET commanders=? WHERE id=1", [JSON.stringify(['Sol Ring'])]);
  const changed = upstream.replace('2 Sol Ring (CMM) [396]', '1 Sol Ring (CMM) [396]\n1 Sol Ring (LCC) [313] *F*');
  expect(observe(changed)).toMatchObject({ changed: true, deckText: [
    header + ',finish', row.replace('3,', '2,'), row.replace('3,', '1,').replace('CMM,396', 'LCC,313') + ',foil',
    '1,Negate,M20,69,Main,keep', '1,Island,DMU,265,Maybeboard,maybe', '',
  ].join('\r\n'), sourceSync: { status: 'local_changes' } });
  expect(JSON.parse(db.get('SELECT commanders FROM tracked_decks WHERE id=1').commanders)).toEqual(['Sol Ring']);
  expect(observe(changed).changed).toBe(false);
});

it('preserves a local printing on background checks until the corresponding upstream copy changes finish or artwork', () => {
  const base = baseText + '\n1 Sol Ring (LTC) [284]';
  observe(base);
  addSnapshot(base.replace('(LTC) [284]', '(LCC) [313] *F*'));
  const first = base.replace('(CMM) [396]', '(CMM) [396] *F*');
  expect(observe(first)).toMatchObject({ changed: true, deckText: first.replace('(LTC) [284]', '(LCC) [313] *F*') });
  const second = first.replace('(LTC) [284]', '(C21) [263]');
  expect(observe(second)).toMatchObject({ changed: true, deckText: second });
  expect(observe(second).changed).toBe(false);
});

it('acknowledges the new source lineup when the owner had already added the same card', () => {
  observe();
  addSnapshot(localText);
  expect(observe(localText)).toMatchObject({ changed: false, sourceSync: { status: 'synced', baseText: localText } });
  expect(count()).toBe(2);
});

it('applies a printing swap between boards with equal quantities even when the digital roster has extra cards', () => {
  const base = baseText + '\nSideboard\n1 Sol Ring (LTC) [284]';
  observe(base);
  const local = base.replace('Sideboard', '1 Island\nSideboard');
  addSnapshot(local);
  const swapped = '1 Sol Ring (LTC) [284]\nSideboard\n' + baseText;
  const expected = swapped.replace('Sideboard', '1 Island\nSideboard');
  expect(observe(swapped)).toMatchObject({ changed: true, deckText: expected });
  addSnapshot(local);
  expect(observe(swapped, { preferSourcePrintings: true })).toMatchObject({ changed: true, deckText: expected });
  expect(observe(swapped, { preferSourcePrintings: true }).changed).toBe(false);
});

it.each([false, true])('updates a surviving local row when the provider removed its printing and the owner cut the other one (explicit %s)', preferSourcePrintings => {
  const retained = '1 Sol Ring (LTC) [284]';
  observe(baseText + '\n' + retained);
  addSnapshot(baseText + ' #Mana');
  expect(observe(retained, { preferSourcePrintings })).toMatchObject({
    changed: true, deckText: retained + ' #Mana', sourceSync: { status: 'synced' },
  });
  expect(observe(retained, { preferSourcePrintings }).changed).toBe(false);
});

it('keeps each surviving printing on its provider board and preserves the local rows when both rosters are already the same size', () => {
  const second = '1 Sol Ring (LCC) [313]';
  const other = '1 Sol Ring (C21) [263]';
  const source = `${baseText}\nSideboard\n${second}`;
  observe(`${baseText}\n${other}\nSideboard\n${second}`);
  addSnapshot(`${second} #Main\r\nSideboard\r\n${baseText} #Side\r\n`);
  expect(observe(source, { preferSourcePrintings: true }).deckText)
    .toBe(`${baseText} #Main\r\nSideboard\r\n${second} #Side\r\n`);
});

it('takes the provider printing for a newly added copy when the local owner already added a different printing', () => {
  observe(baseText);
  addSnapshot(baseText + '\n1 Sol Ring (C21) [263] #extra');
  const added = '1 Sol Ring (LTC) [284]';
  expect(observe(baseText + '\n' + added).deckText).toBe(baseText + '\n' + added + ' #extra');
});

it('preserves local cuts on an artwork-only check even if the cut printing changed upstream', () => {
  const second = '1 Sol Ring (LTC) [284]';
  observe(baseText + '\n' + second);
  addSnapshot(baseText + ' #keep');
  for (const preferSourcePrintings of [false, true]) {
    expect(observe(baseText + '\n1 Sol Ring (LCC) [313]', { preferSourcePrintings }))
      .toMatchObject({ changed: false, deckText: baseText + ' #keep' });
  }
});

it('honors a newly selected printing in the same observation as a roster change', () => {
  observe(baseText);
  addSnapshot('1 Sol Ring (LTC) [284]');
  const next = '1 Sol Ring (C21) [263] *F*\n1 Island (DMU) [265]';
  expect(observe(next)).toMatchObject({ changed: true, deckText: next });
});

it('follows Archidekt quantities and boards while keeping saved printings for retained copies', async () => {
  observe(`${baseText}\n1 Island (DMU) [265]\n\nSideboard\n1 Negate (DMU) [58]`);
  const editedText = '1 Sol Ring (LCC) [313] *F*\n1 Island (DMU) [265]\n\nSideboard\n1 Negate (M20) [69] *F*';
  const previous = addSnapshot(editedText);
  const incoming = upstream();
  incoming.cards.unshift({ quantity: 1, card: { name: 'Sol Ring', edition: { editioncode: 'LTC' }, collectorNumber: '284' } });
  incoming.cards.push(
    { quantity: 1, card: { name: 'Negate', edition: { editioncode: 'DMU' }, collectorNumber: '58' } },
    { quantity: 1, card: { name: 'Baneslayer Angel', edition: { editioncode: 'M21' }, collectorNumber: '6' }, modifier: 'Foil', categories: ['Sideboard'] },
  );
  fetchDeck.mockResolvedValue(incoming);
  const refreshed = await source.refreshArchidektDeck(1, 1);
  expect(refreshed).toMatchObject({ changed: true, pendingReview: false, previousText: editedText,
    sourceSync: { status: 'synced', sourceText: '1 Sol Ring (LTC) [284]\n1 Sol Ring (CMM) [396]\n1 Negate (DMU) [58]\n\nSideboard\n1 Baneslayer Angel (M21) [6] *F*' } });
  expect(refreshed.sourceSync.baseText).toBe(refreshed.deckText);
  const cards = snapshots.structuredCards(refreshed.deckText).cards;
  expect(cards).toEqual(expect.arrayContaining([
    { name: 'Sol Ring', section: 'mainboard', quantity: 1, setCode: 'LCC', collectorNumber: '313', finish: 'foil' },
    { name: 'Sol Ring', section: 'mainboard', quantity: 1, setCode: 'LTC', collectorNumber: '284', finish: 'nonfoil' },
    { name: 'Negate', section: 'mainboard', quantity: 1, setCode: 'M20', collectorNumber: '69', finish: 'foil' },
    { name: 'Baneslayer Angel', section: 'sideboard', quantity: 1, setCode: 'M21', collectorNumber: '6', finish: 'foil' },
  ].map(card => expect.objectContaining(card))));
  expect(cards).toHaveLength(4);
  expect(db.get('SELECT deck_text FROM deck_snapshots WHERE id = ?', [previous]).deck_text).toBe(editedText);
  expect(await source.refreshArchidektDeck(1, 1)).toMatchObject({ changed: false, pendingReview: false, deckText: refreshed.deckText });
  expect(count()).toBe(3);
});

it('moves the saved printing with a retained copy when Archidekt adds another copy in its former board', async () => {
  observe();
  addSnapshot('1 Sol Ring (LCC) [313] *F*');
  const incoming = upstream(1, { categories: ['Sideboard'] });
  incoming.cards.unshift({ quantity: 1, card: { name: 'Sol Ring', edition: { editioncode: 'LTC' }, collectorNumber: '284' } });
  fetchDeck.mockResolvedValue(incoming);

  expect(await source.refreshArchidektDeck(1, 1)).toMatchObject({
    changed: true,
    deckText: '1 Sol Ring (LTC) [284]\n\nSideboard\n1 Sol Ring (LCC) [313] *F*',
    sourceSync: { sourceText: `1 Sol Ring (LTC) [284]\n\nSideboard\n${baseText}` },
  });
});

it('carries the saved copy from its original board when the destination printing was removed', async () => {
  observe(`${baseText}\n\nSideboard\n1 Sol Ring (LTC) [284]`);
  const local = '1 Sol Ring (LCC) [313] *F*\n\nSideboard\n1 Sol Ring (LTC) [284]';
  const oldId = addSnapshot(local);
  const incoming = upstream(1, { categories: ['Sideboard'] });
  incoming.cards.push({ quantity: 1, card: { name: 'Island', edition: { editioncode: 'DMU' }, collectorNumber: '265' } });
  fetchDeck.mockResolvedValue(incoming);
  expect(await source.refreshArchidektDeck(1, 1)).toMatchObject({
    changed: true, deckText: '1 Island (DMU) [265]\n\nSideboard\n1 Sol Ring (LCC) [313] *F*',
  });
  expect(db.get('SELECT deck_text FROM deck_snapshots WHERE id = ?', [oldId]).deck_text).toBe(local);
});

it('does not substitute an explicitly removed printing for the retained custom copy on the same board', () => {
  observe(`${baseText}\n1 Sol Ring (LTC) [284]`);
  addSnapshot('1 Sol Ring (LTC) [284]\n1 Sol Ring (LCC) [313] *F*');
  expect(observe(baseText)).toMatchObject({ changed: true, deckText: '1 Sol Ring (LCC) [313] *F*' });
});

it.each([['', '263'], ['C21', 'A/B']])('preserves the owner snapshot when a CSV printing cannot round-trip to text (%s %s)', (set, collector) => {
  observe(baseText);
  const csv = `Name,Quantity,Set,Collector Number,Finish\nSol Ring,1,${set},${collector},foil`;
  addSnapshot(csv);
  const before = state();
  expect(() => observe(localText)).toThrow(/Sol Ring/);
  expect(state()).toEqual(before);
  expect(count()).toBe(2);
});

it('preserves supported promo characters when refreshing Archidekt printings', async () => {
  const numbers = ['17★', '48†', '48‡'];
  fetchDeck.mockResolvedValue({ cards: numbers.map(collectorNumber => ({
    quantity: 1, card: { name: 'Island', edition: { editioncode: 'SLD' }, collectorNumber },
  })) });
  expect(await source.refreshArchidektDeck(1, 1)).toMatchObject({
    changed: true, deckText: numbers.map(number => `1 Island (SLD) [${number}]`).join('\n'),
  });
});

it.each([
  [1, false, localText],
  [2, true, changedText],
])('re-reads the digital head when a proposal is accepted while Archidekt fetches %i copies', async (quantity, changed, currentText) => {
  observe();
  let release;
  fetchDeck.mockImplementation(() => new Promise(resolve => { release = resolve; }));
  const refreshing = source.refreshArchidektDeck(1, 1);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const accepted = acceptProposal();
  release(upstream(quantity));
  expect(await refreshing).toMatchObject({ changed, pendingReview: false, previousText: localText, sourceSync: { currentText } });
  expect(db.get('SELECT deck_text FROM deck_snapshots WHERE id = ?', [accepted.resultSnapshotId]).deck_text).toBe(localText);
  expect(count()).toBe(changed ? 3 : 2);
});

it('serializes concurrent upstream requests and compares against a review committed while downloading', async () => {
  observe(); acceptProposal(); stageLegacyArchidektCandidate();
  let release;
  fetchDeck.mockImplementationOnce(() => new Promise(resolve => { release = resolve; })).mockResolvedValueOnce(upstream(4));
  const first = source.refreshArchidektDeck(1, 1);
  const second = source.refreshArchidektDeck(1, 1);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  expect(fetchDeck).toHaveBeenCalledTimes(1);
  source.reviewSource(1, 1, review('keep'));
  release(upstream(2));
  expect(await first).toMatchObject({ changed: false, pendingReview: false, sourceSync: { currentText: localText } });
  expect(await second).toMatchObject({ changed: true, pendingReview: false, sourceSync: { baseText: '4 Sol Ring (CMM) [396]', currentText: '4 Sol Ring (CMM) [396]' } });
  expect(fetchDeck).toHaveBeenCalledTimes(2);
  expect(count()).toBe(3);
});

it('rejects incomplete upstream responses, permits a genuine empty deck and keeps user-set commander metadata', async () => {
  observe(); db.run('UPDATE tracked_decks SET commanders = ? WHERE id = 1', [JSON.stringify(['Chosen commander'])]);
  const before = state();
  for (const data of [{ name: 'Missing cards' }, { cards: [{}] }, { cards: [{ quantity: 0, card: { name: 'Sol Ring' } }] },
    upstream(1, { card: { name: 'Real\n2 Invented' } }),
    upstream(1, { card: { name: 'Custom Card (SLD)' } }),
    upstream(1, { card: { name: 'Real', edition: { editioncode: 'CMM\n2 Invented' } } }),
    upstream(1, { card: { name: 'Real', edition: { editioncode: 'CMM' }, collectorNumber: '396\n2 Invented' } }),
  ]) {
    fetchDeck.mockResolvedValue(data);
    await expect(source.refreshArchidektDeck(1, 1)).rejects.toMatchObject({ code: 'invalid_source_response' });
    expect(state()).toEqual(before);
  }
  fetchDeck.mockResolvedValue(upstream(2));
  await source.refreshArchidektDeck(1, 1);
  expect(db.get('SELECT commanders FROM tracked_decks WHERE id = 1').commanders).toBe('["Chosen commander"]');
  fetchDeck.mockResolvedValue({ name: 'Empty deck', cards: [] });
  expect(await source.refreshArchidektDeck(1, 1)).toMatchObject({ changed: true, sourceSync: { currentText: '', status: 'synced' } });
});

it('protects source review routes with owned sessions and exposes source summaries in deck lists', async () => {
  useReviewedProvider();
  observe(); acceptProposal(); observe(changedText);
  expect((await request(sourceRouter, 'GET', '/1/source-sync', session[1])).body).toEqual(state());
  expect((await request(sourceRouter, 'GET', '/1/source-sync', session[2])).status).toBe(404);
  expect((await request(sourceRouter, 'POST', '/1/source-sync/review', session[2], review())).status).toBe(404);
  for (const method of ['GET', 'POST']) {
    expect((await request(sourceRouter, method, `/1/source-sync${method === 'POST' ? '/review' : ''}`, 'clcit_scoped_integration', review())).status).toBe(401);
  }
  const list = await request(deckRouter, 'GET', '/', session[1]);
  expect(list.body.decks[0].source_sync).toMatchObject({ status: 'pending_review', pending: true });
  const operation = review('source');
  expect((await request(sourceRouter, 'POST', '/1/source-sync/review', session[1], operation)).body).toMatchObject({ status: 'synced', replayed: false });
  expect((await request(sourceRouter, 'POST', '/1/source-sync/review', session[1], operation)).body.replayed).toBe(true);
  db.run("UPDATE tracked_decks SET source_type = 'manual', archidekt_deck_id = -1 WHERE id = 1");
  expect((await request(sourceRouter, 'GET', '/1/source-sync', session[1])).status).toBe(409);
  expect((await request(deckRouter, 'GET', '/', session[1])).body.decks[0].source_sync).toBeNull();
});

it('uses the coordinator for initial tracking, manual refresh, bulk refresh, notifications and scheduled auto refresh', async () => {
  fetchDeck.mockResolvedValue(upstream());
  const tracked = await request(deckRouter, 'POST', '/', session[1], { trackedOwnerId: 1, archidektDeckId: 99, deckName: 'Tracked' });
  expect(tracked.status).toBe(201);
  expect(tracked.body.deck.source_sync.status).toBe('synced');
  observe(); acceptProposal();
  fetchDeck.mockResolvedValue(upstream(2));
  const single = await request(deckRouter, 'POST', '/1/refresh', session[1]);
  expect(single.body).toMatchObject({ changed: true, pendingReview: false });
  fetchDeck.mockResolvedValue(upstream(3));
  const bulk = await request(deckRouter, 'POST', '/refresh-all', session[1]);
  expect(bulk.body.summary).toMatchObject({ changed: 2, pendingReview: 0 });
  expect(bulk.body.results.find(result => result.deckId === 1)).toMatchObject({ changed: true, pendingReview: false });
  const scheduler = await import('./notificationScheduler.js');
  fetchDeck.mockResolvedValue(upstream(4));
  expect(await scheduler.processSingleDeck(db.get('SELECT * FROM tracked_decks WHERE id = 1'))).toEqual({ changed: true });
  db.run('UPDATE tracked_decks SET auto_refresh_hours = 6, last_refreshed_at = NULL WHERE id = 1');
  fetchDeck.mockResolvedValue(upstream(5));
  await scheduler.autoRefreshScheduledDecks();
  expect(state()).toMatchObject({ status: 'synced', currentText: '5 Sol Ring (CMM) [396]', sourceText: '5 Sol Ring (CMM) [396]' });
  expect(count()).toBe(6);
  expect(fetchDeck).toHaveBeenCalledTimes(6);
});

it.each([true, false])('publishes an already pending Archidekt change on refresh (has baseline: %s)', async hasBaseline => {
  if (hasBaseline) observe();
  const previous = addSnapshot(localText);
  stageLegacyArchidektCandidate();
  const previousCount = count();
  fetchDeck.mockResolvedValue(upstream(2));
  expect(await source.refreshArchidektDeck(1, 1)).toMatchObject({ changed: true, pendingReview: false, previousText: localText,
    sourceSync: { status: 'synced', baseText: changedText, currentText: changedText } });
  expect(db.get('SELECT deck_text FROM deck_snapshots WHERE id = ?', [previous]).deck_text).toBe(localText);
  expect(await source.refreshArchidektDeck(1, 1)).toMatchObject({ changed: false, pendingReview: false });
  expect(count()).toBe(previousCount + 1);
});

it('keeps an existing pending candidate under review after the current head is returned to the old baseline', () => {
  useReviewedProvider();
  observe(); acceptProposal(); observe(changedText);
  addSnapshot(baseText);
  expect(observe(changedText)).toMatchObject({ changed: false, pendingReview: true, sourceSync: { currentText: baseText } });
  expect(source.reviewSource(1, 1, review('source'))).toMatchObject({ status: 'synced', currentText: changedText });
});

async function createManualSourceDeck(sourceLink = { provider: 'archidekt', deckId: '99', url: 'https://archidekt.com/decks/99' }) {
  const { createIntegrationDeck } = await import('./deckCreation.js');
  const { getInstanceId } = await import('./integrationSchema.js');
  return createIntegrationDeck(1, { operationId: randomUUID(), name: 'My protected manual deck', deckText: localText,
    expectedAccountId: '1', expectedInstanceId: getInstanceId(), sourceLink }).deck;
}

it('promotes the same ManaSync-created source deck on native tracking while protecting its digital and paper history', async () => {
  const manual = await createManualSourceDeck();
  const paperId = Number(manual.latestSnapshotId);
  const latestId = db.run('INSERT INTO deck_snapshots (tracked_deck_id,deck_text,nickname) VALUES (?,?,?)',
    [manual.id, `${localText}\n// intentional local note`, 'My local edit']).lastInsertRowid;
  db.run('UPDATE tracked_decks SET paper_snapshot_id = ?, notes = ? WHERE id = ?', [paperId, 'Keep my notes', manual.id]);
  fetchDeck.mockResolvedValue(upstream(2));
  const input = { trackedOwnerId: 1, archidektDeckId: 99, deckName: 'Provider display name', deckUrl: 'https://archidekt.com/decks/99/title' };
  const promoted = await request(deckRouter, 'POST', '/', session[1], input);
  expect(promoted).toMatchObject({ status: 200, body: { linkedExisting: true, deck: {
    id: Number(manual.id), tracked_owner_id: 1, archidekt_deck_id: 99, source_type: 'archidekt',
    deck_url: 'https://archidekt.com/decks/99', deck_name: 'Archidekt deck',
    paper_snapshot_id: paperId, notes: 'Keep my notes', source_sync: { status: 'synced', pending: false }
  } } });
  const current = source.sourceSyncState(1, Number(manual.id));
  expect(current).toMatchObject({ baseText: changedText, sourceText: changedText, currentText: changedText });
  expect(db.all('SELECT id, deck_text FROM deck_snapshots WHERE tracked_deck_id = ? ORDER BY id', [manual.id])).toEqual([
    { id: paperId, deck_text: localText },
    { id: latestId, deck_text: `${localText}\n// intentional local note` },
    { id: Number(current.currentSnapshotId), deck_text: changedText },
  ]);
  expect(db.get('SELECT COUNT(*) AS count FROM tracked_decks WHERE user_id = 1').count).toBe(2);
  const again = await request(deckRouter, 'POST', '/', session[1], input);
  expect(again.body.deck.id).toBe(Number(manual.id));
  expect(db.get('SELECT COUNT(*) AS count FROM tracked_decks WHERE user_id = 1').count).toBe(2);
  const other = await request(deckRouter, 'POST', '/', session[2], { ...input, trackedOwnerId: 2 });
  expect(other.status).toBe(201);
  expect(other.body.deck.id).not.toBe(Number(manual.id));
  expect(db.get('SELECT COUNT(*) AS count FROM collection_cards').count).toBe(0);
});

it('rejects ambiguous native/manual source matches before metadata changes or provider fetches', async () => {
  const manual = await createManualSourceDeck(null);
  db.run('INSERT INTO integration_deck_sources (deck_id,user_id,provider,source_deck_id,canonical_url) VALUES (?,?,?,?,?)',
    [manual.id, 1, 'archidekt', '1', 'https://archidekt.com/decks/1']);
  const before = db.get('SELECT * FROM tracked_decks WHERE id = ?', [manual.id]);
  fetchDeck.mockClear();
  const result = await request(deckRouter, 'POST', '/', session[1], { trackedOwnerId: 1, archidektDeckId: 1, deckName: 'A duplicate' });
  expect(result).toMatchObject({ status: 409, body: { error: 'source_identity_conflict' } });
  expect(db.get('SELECT * FROM tracked_decks WHERE id = ?', [manual.id])).toEqual(before);
  expect(db.get('SELECT COUNT(*) AS count FROM tracked_decks').count).toBe(3);
  expect(fetchDeck).not.toHaveBeenCalled();
});

it('retains one promoted deck and its unknown basis when the first source fetch is unavailable', async () => {
  const manual = await createManualSourceDeck();
  const originalError = vi.spyOn(console, 'error').mockImplementation(() => {});
  fetchDeck.mockRejectedValue(new Error('Provider unavailable'));
  try {
    const result = await request(deckRouter, 'POST', '/', session[1], { trackedOwnerId: 1, archidektDeckId: 99, deckName: 'Changed' });
    expect(result).toMatchObject({ status: 200, body: { linkedExisting: true, deck: { id: Number(manual.id), source_sync: { status: 'unknown' } } } });
    expect(source.sourceSyncState(1, Number(manual.id))).toMatchObject({ currentText: localText, sourceText: null, baseText: null });
    expect(db.get('SELECT COUNT(*) AS count FROM tracked_decks').count).toBe(3);
  } finally { originalError.mockRestore(); }
});
