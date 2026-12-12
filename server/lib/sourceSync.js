import { get, run, transaction } from '../db.js';
import { latestSnapshot, structuredCards, textHash } from './structuredSnapshots.js';
import { fetchDeck } from './archidekt.js';
import { archidektCoverUrl, archidektToText, formatDeckCardLine } from './deckToText.js';
import { archidektLineupKey, reconcileArchidektPrintings } from './archidektLineup.js';
import { isArchidektExcluded, normalizePrintingId } from '../../src/lib/cardIdentity.js';
import { incompleteArchidektPrinting, resolveArchidektPrintings } from '../../src/lib/archidektPrintings.js';
import { pruneSnapshots } from './pruneSnapshots.js';
import { matchesPrintedCard } from '../../src/lib/printingMetadata.js';
import { deckLineWithPrinting, inspectDeckImport, parse, sectionedLines } from '../../src/lib/parser.js';
import { COMMANDER_HEADER, MAINBOARD_HEADER, SIDEBOARD_HEADER, MAYBEBOARD_HEADER,
  ABOUT_HEADER, COMMENT_LINE, COMMENT_PREFIX, PRINTING_BRACKET_BODY } from '../../src/lib/constants.js';
import { trackedDeckSourceLink, sourceTrackingState, recordSourceTrackingStatus, sourceFailureMessage } from './deckSources.js';
import { fetchTrackedProviderSource } from './trackedProviderSource.js';

export class SourceSyncError extends Error {
  constructor(status, code, message = code) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new SourceSyncError(status, code, message); };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const normalize = value => value.normalize('NFC').trim().replace(/[‘’′]/g, "'").replace(/\s+/g, ' ').toLowerCase();

// Compare card content rather than line order/bracket style. Exact text is still
// stored and reviewed. Printing, finish, section, and unknown/comment text matter.
export function sourceTextKey(text) {
  if (text === null) return null;
  const { cards, unresolvedLines } = structuredCards(text);
  const lines = text.split(/\r?\n/);
  // Preserve which printing belongs to each board even when the same name appears twice.
  const effectiveSections = new Map();
  for (const {index,section} of sectionedLines(lines)) {
    effectiveSections.set(index, section === 'main' ? 'mainboard' : section);
  }
  const counts = new Map();
  const printingComments = new Set();
  for (const card of cards) {
    const index = card.lineNumber - 1;
    if (card.scryfallId && deckLineWithPrinting(lines, index) !== lines[index]) printingComments.add(index + 1);
    const key = JSON.stringify([normalize(card.name), card.section, effectiveSections.get(card.lineNumber - 1), card.setCode.toLowerCase(), card.collectorNumber, card.finish, card.scryfallId]);
    counts.set(key, (counts.get(key) || 0) + card.quantity);
  }
  const notes = unresolvedLines.map(line => normalize(line.rawLine));
  for (const [index, line] of lines.entries()) {
    if (!COMMENT_LINE.test(line) || printingComments.has(index)) continue;
    const label = line.replace(COMMENT_PREFIX, '');
    if (![COMMANDER_HEADER, MAINBOARD_HEADER, SIDEBOARD_HEADER, MAYBEBOARD_HEADER, ABOUT_HEADER].some(pattern => pattern.test(label))) notes.push(normalize(line));
  }
  // Legacy CLC accepts a blank separator as an implicit sideboard. Its parser
  // may merge printings, so retain both this effective board membership and the
  // per-line printing identities above; neither representation alone is enough.
  const parsed = parse(text);
  const board = entries => {
    const totals = new Map();
    for (const entry of entries.values()) {
      const name = normalize(entry.displayName);
      totals.set(name, (totals.get(name) || 0) + entry.quantity);
    }
    return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b));
  };
  return JSON.stringify({ cards: [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)), notes,
    mainboard: board(parsed.mainboard), sideboard: board(parsed.sideboard), commanders: parsed.commanders.map(normalize).sort() });
}

function ownedDeck(userId, deckId) {
  const deck = get('SELECT * FROM tracked_decks WHERE id = ? AND user_id = ?', [deckId, userId]);
  if (!deck) fail(404, 'deck_not_found');
  if (deck.source_type === 'manual' || (deck.source_type === 'archidekt' && deck.archidekt_deck_id <= 0)) fail(409, 'manual_deck_has_no_upstream');
  return deck;
}
const sourceRow = deckId => get('SELECT * FROM deck_source_sync WHERE deck_id = ?', [deckId]);

export function sourceSyncState(userId, deckId) {
  const deck = ownedDeck(userId, deckId);
  const row = sourceRow(deckId);
  const current = latestSnapshot(deckId);
  const status = row?.pending ? 'pending_review' : row?.base_text == null ? 'unknown'
    : sourceTextKey(current?.deck_text ?? null) === sourceTextKey(row.base_text) ? 'synced' : 'local_changes';
  return { status, sourceProvider: deck.source_type || 'archidekt', sourceTracking: sourceTrackingState(userId, deckId), revision: row?.revision ?? 0, baseText: row?.base_text ?? null,
    sourceText: row?.source_text ?? null, currentText: current?.deck_text ?? null,
    currentSnapshotId: current ? String(current.id) : null,
    currentTextHash: current ? textHash(current.deck_text) : null,
    checkedAt: row?.checked_at ?? null, pending: !!row?.pending };
}

export function sourceSyncSummary(deck) {
  if (deck.source_type === 'manual' || (deck.source_type === 'archidekt' && deck.archidekt_deck_id <= 0)) return null;
  const { status, pending, checkedAt } = sourceSyncState(deck.user_id, deck.id);
  return { status, pending, checkedAt };
}

function saveRow(deckId, values) {
  const previous = sourceRow(deckId);
  const fields = ['base_raw_text', 'base_text', 'source_raw_text', 'source_text', 'pending'];
  const changed = !previous || fields.some(field => previous[field] !== values[field]);
  run(`INSERT INTO deck_source_sync (deck_id,revision,base_raw_text,base_text,source_raw_text,source_text,pending,checked_at)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(deck_id) DO UPDATE SET revision=excluded.revision,
    base_raw_text=excluded.base_raw_text,base_text=excluded.base_text,source_raw_text=excluded.source_raw_text,
    source_text=excluded.source_text,pending=excluded.pending,checked_at=excluded.checked_at`,
  [deckId, (previous?.revision ?? 0) + Number(changed), ...fields.map(field => values[field]), values.checked_at]);
}

// Re-read the latest snapshot after the fetch. Archidekt advances history when
// its source changes. Other providers stage changes when the local deck diverges.
export function observeSource(userId, deckId, { rawText, text, name, commanders = [], sourceCoverUrl, preferSourcePrintings = false }) {
  return transaction(() => {
    const deck = ownedDeck(userId, deckId);
    const current = latestSnapshot(deckId);
    const previous = sourceRow(deckId);
    const checkedAt = new Date().toISOString();
    const isArchidekt = deck.source_type === 'archidekt';
    const coverChanged = isArchidekt && sourceCoverUrl !== undefined && sourceCoverUrl !== deck.source_cover_url;
    if (coverChanged) run('UPDATE tracked_decks SET source_cover_url = ? WHERE id = ?', [sourceCoverUrl, deckId]);
    const sameSource = previous?.base_raw_text != null && sourceTextKey(rawText) === sourceTextKey(previous.base_raw_text);
    const followsBase = previous?.base_text != null && sourceTextKey(current?.deck_text ?? null) === sourceTextKey(previous.base_text);
    let publishedText = text;
    let baseText = previous?.base_text ?? null;
    let changed, acknowledge;
    let updateCommanders = true;
    if (isArchidekt) {
      if (!sameSource) checkMissingPrintingIds(previous?.base_raw_text ?? current?.deck_text, rawText);
      const lineup = archidektLineupKey(rawText);
      const sourceRosterChanged = previous?.base_raw_text == null || (!sameSource && archidektLineupKey(previous.base_raw_text) !== lineup);
      const replaceRoster = sourceRosterChanged && (!current || archidektLineupKey(current.deck_text) !== lineup);
      updateCommanders = sourceRosterChanged;
      const reconcile = saved => reconcileArchidektPrintings(saved, rawText, text, previous?.base_raw_text,
        { replaceRoster, sourceRosterChanged, preferSourcePrintings });
      if (current) publishedText = !sameSource || preferSourcePrintings ? reconcile(current.deck_text) : current.deck_text;
      changed = !current || publishedText !== current.deck_text;
      acknowledge = !sameSource || preferSourcePrintings;
      // A printing update can touch a local deck with added, cut or moved cards.
      // Update its source baseline separately so those edits still show as local.
      if (acknowledge) baseText = !sourceRosterChanged && baseText != null && !followsBase ? reconcile(baseText) : publishedText;
    } else {
      const currentMatchesSource = current != null && sourceTextKey(current.deck_text) === sourceTextKey(text);
      const publish = !previous?.pending && (!current || (!sameSource && followsBase));
      acknowledge = publish || currentMatchesSource;
      changed = publish && !currentMatchesSource;
      if (acknowledge) baseText = publishedText;
    }
    const pending = !isArchidekt && !sameSource && !acknowledge;
    if (changed) {
      run("INSERT INTO deck_snapshots (tracked_deck_id,deck_text,nickname) VALUES (?,?,?)", [deckId, publishedText, `${deck.source_type} source`]);
      const sourceHadCommander = previous?.base_raw_text && parse(previous.base_raw_text).commanders.length > 0;
      const savedCommanders = updateCommanders && (commanders.length || sourceHadCommander) ? JSON.stringify(commanders) : deck.commanders;
      run('UPDATE tracked_decks SET deck_name = ?, commanders = ? WHERE id = ?',
        [name || deck.deck_name, savedCommanders, deckId]);
      pruneSnapshots(deckId);
    }
    saveRow(deckId, {
      base_raw_text: isArchidekt || acknowledge ? rawText : previous?.base_raw_text ?? null,
      base_text: baseText,
      source_raw_text: rawText, source_text: text, pending: Number(pending), checked_at: checkedAt,
    });
    run('UPDATE tracked_decks SET last_refreshed_at = datetime("now") WHERE id = ?', [deckId]);
    const sourceSync = sourceSyncState(userId, deckId);
    return { changed, coverChanged, pendingReview: sourceSync.pending, sourceSync,
      message: sourceSync.pending ? 'The provider changed. Review the source without replacing your current deck.'
        : changed ? 'New provider snapshot saved'
          : sourceSync.status === 'local_changes' ? 'Your local changes are preserved.' : 'Deck is up to date',
      previousText: current?.deck_text ?? null, deckText: latestSnapshot(deckId)?.deck_text ?? null };
  });
}

const invalidSource = () => fail(502, 'invalid_source_response', 'Archidekt returned an incomplete deck. Your current deck is preserved.');
// A legacy row with only set/collector is valid until the source drops an ID
// we previously knew for one of those copies. Account for duplicate rows first.
function checkMissingPrintingIds(previous, current) {
  if (!previous || !/scryfall/i.test(previous)) return;
  const incoming = inspectDeckImport(current).accepted;
  if (incoming.every(card => card.printingId)) return;
  const byLocator = new Map();
  for (const [cards, sign] of [[inspectDeckImport(previous).accepted, -1], [incoming, 1]]) {
    for (const card of cards) {
      const key = JSON.stringify([normalize(card.displayName), card.setCode.toLowerCase(), card.collectorNumber.toLowerCase()]);
      if (!byLocator.has(key)) byLocator.set(key, { name: card.displayName, counts: new Map() });
      const { counts } = byLocator.get(key);
      const id = card.printingId || null;
      counts.set(id, (counts.get(id) || 0) + sign * card.quantity);
    }
  }
  for (const { name, counts } of byLocator.values()) {
    if (counts.get(null) > 0 && [...counts].some(([id, delta]) => id && delta < 0)) {
      const error = incompleteArchidektPrinting(name);
      fail(502, error.code, error.message);
    }
  }
}

async function readArchidektSource(data) {
  if (!Array.isArray(data?.cards)) invalidSource();
  const included = data.cards.filter(entry => !isArchidektExcluded(entry));
  for (const entry of included) {
    const card = entry?.card;
    const name = card?.oracleCard?.name || card?.name;
    const set = card?.edition?.editioncode ?? '';
    const collector = card?.collectorNumber ?? '';
    const printingId = normalizePrintingId(card?.uid);
    const modifier = entry?.modifier || 'Normal';
    if (/etched/i.test(modifier)) fail(502, 'unsupported_finish', 'Unsupported etched source finish');
    if (typeof name !== 'string' || !name.trim() || /[\r\n]/.test(name) ||
        !Number.isSafeInteger(entry.quantity) || entry.quantity <= 0 || entry.quantity > 1000000 ||
        typeof set !== 'string' || (set && !/^[a-z0-9]+$/i.test(set)) ||
        typeof collector !== 'string' || (collector && !PRINTING_BRACKET_BODY.test(collector)) ||
        !['Normal', 'Foil'].includes(modifier)) invalidSource();
    // Reject names or fields that already change meaning under the deck-text grammar.
    if (!matchesPrintedCard(formatDeckCardLine(entry.quantity, name, set, set ? collector : '', modifier === 'Foil', printingId),
      { quantity: entry.quantity, displayName: name, setCode: set, collectorNumber: set ? collector : '', isFoil: modifier === 'Foil', printingId })) invalidSource();
  }
  const cards = await resolveArchidektPrintings(included).catch(error => {
    if (error.code === 'incomplete_source_printing') fail(502, error.code, error.message);
    throw error;
  });
  const { text, commanders } = archidektToText({ cards });
  return { rawText: text, commanders, name: data.name, sourceCoverUrl: archidektCoverUrl(data) };
}

// sql.js has one writer process. Serializing the entire fetch per deck also
// prevents a slow older request from becoming the newest upstream observation.
const refreshes = new Map();
export function refreshArchidektDeck(userId, deckId, { preferSourcePrintings = false } = {}) {
  const key = `${userId}:${deckId}`;
  const task = (refreshes.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
    try {
    const deck = ownedDeck(userId, deckId);
    let observation;
    if (deck.source_type === 'archidekt') {
      observation = await readArchidektSource(await fetchDeck(deck.archidekt_deck_id));
    } else {
      const link = trackedDeckSourceLink(deck);
      if (!link || link.provider !== deck.source_type) fail(409, 'source_identity_conflict');
      observation = await fetchTrackedProviderSource(link);
    }
    const result = observeSource(userId, deckId, { ...observation, text: observation.rawText, preferSourcePrintings });
    recordSourceTrackingStatus(userId, deckId, 'tracked', result.pendingReview ? 'Provider changes are waiting for source review. Your current deck is preserved.' : 'CLC is tracking this provider source.');
    return { ...result, sourceSync: sourceSyncState(userId, deckId) };
    } catch (error) {
      recordSourceTrackingStatus(userId, deckId, 'awaiting_source', sourceFailureMessage(error));
      throw error;
    }
  });
  refreshes.set(key, task);
  const clear = () => { if (refreshes.get(key) === task) refreshes.delete(key); };
  task.then(clear, clear);
  return task;
}

export function reviewSource(userId, deckId, input) {
  ownedDeck(userId, deckId);
  const { operationId, expectedRevision, expectedCurrentSnapshotId, expectedCurrentTextHash, action, reviewedText } = input || {};
  const fields = ['operationId', 'expectedRevision', 'expectedCurrentSnapshotId', 'expectedCurrentTextHash', 'action', 'reviewedText'];
  if (!input || typeof operationId !== 'string' || !uuid.test(operationId) ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      !(expectedCurrentSnapshotId === null || (typeof expectedCurrentSnapshotId === 'string' && /^[1-9]\d*$/.test(expectedCurrentSnapshotId))) ||
      !(expectedCurrentTextHash === null || (typeof expectedCurrentTextHash === 'string' && /^[a-f0-9]{64}$/.test(expectedCurrentTextHash))) ||
      !['keep', 'source', 'merge'].includes(action) ||
      (action === 'merge' ? typeof reviewedText !== 'string' || !reviewedText.trim() || reviewedText.length > 500000 : reviewedText !== undefined) ||
      Object.keys(input).some(field => !fields.includes(field))) fail(400, 'invalid_source_review');
  const payloadHash = textHash(JSON.stringify({ deckId: String(deckId), operationId, expectedRevision, expectedCurrentSnapshotId, expectedCurrentTextHash, action, reviewedText }));
  return transaction(() => {
    const receipt = get('SELECT * FROM deck_source_reviews WHERE user_id = ? AND operation_id = ?', [userId, operationId]);
    if (receipt) {
      if (receipt.payload_hash !== payloadHash) fail(409, 'operation_conflict');
      return { ...JSON.parse(receipt.receipt), replayed: true };
    }
    const state = sourceSyncState(userId, deckId);
    if (state.revision !== expectedRevision || !state.pending) fail(409, 'source_changed');
    if (state.currentSnapshotId !== expectedCurrentSnapshotId || state.currentTextHash !== expectedCurrentTextHash) fail(409, 'latest_changed');
    const row = sourceRow(deckId);
    const text = action === 'merge' ? reviewedText : row.source_text;
    let resultSnapshotId = null;
    if (action !== 'keep' && text !== state.currentText) {
      const providerName = { archidekt: 'Archidekt', moxfield: 'Moxfield', deckcheck: 'DeckCheck' }[state.sourceProvider];
      resultSnapshotId = String(run('INSERT INTO deck_snapshots (tracked_deck_id,deck_text,nickname) VALUES (?,?,?)',
        [deckId, text, action === 'source' ? `Reviewed ${providerName} source` : 'Reviewed source merge']).lastInsertRowid);
      const commanders = parse(text).commanders;
      const hasCommanderHeading = text.split(/\r?\n/).some(line => COMMANDER_HEADER.test(line.replace(COMMENT_PREFIX, '')));
      // Match deckProposals.updateReviewedCommanders: untagged source/merge
      // lists preserve manual metadata; explicit commander edits replace it.
      if (commanders.length || hasCommanderHeading || parse(state.currentText || '').commanders.length) {
        run('UPDATE tracked_decks SET commanders = ? WHERE id = ?', [JSON.stringify(commanders), deckId]);
      }
      pruneSnapshots(deckId);
    }
    saveRow(deckId, { ...row, base_raw_text: row.source_raw_text, base_text: row.source_text, pending: 0 });
    const result = { ...sourceSyncState(userId, deckId), resultSnapshotId, replayed: false };
    run('INSERT INTO deck_source_reviews (user_id,operation_id,deck_id,payload_hash,receipt) VALUES (?,?,?,?,?)',
      [userId, operationId, deckId, payloadHash, JSON.stringify(result)]);
    return result;
  });
}
