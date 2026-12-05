import { parse } from './parser';
import { dahleGuideFields, isDahlePrintPreset, isFoilProfile, isPrintPaperSize, matchesPrintPreset, printPaperChoice, PRINT_PAPER, validDahleGuideOptions } from './printPaper';
import { printCardKey } from './printSelection';

export function batchDetailRefresh(jobs, activity, focusedId) {
  const summaries = new Map([...activity.jobs, ...activity.watchedJobs].map(row => [row.id, row]));
  const loaded = new Set(jobs.map(job => job.id));
  const changed = [];
  const removed = [];
  for (const job of jobs) {
    const summary = summaries.get(job.id);
    if (!summary) removed.push(job.id);
    else if (summary.state !== job.state || summary.updatedAt !== job.updatedAt) changed.push(job.id);
  }
  for (const id of new Set([focusedId, activity.jobs[0]?.id])) {
    if (id && !loaded.has(id)) changed.push(id);
  }
  return { changed, removed };
}

/** Count physical source copies using the same parser as deck comparison. */
export function printSourceCopies(text, includeSideboard = false) {
  const parsed = parse(text);
  return [...parsed.mainboard.values(), ...(includeSideboard ? parsed.sideboard.values() : [])]
    .reduce((total, card) => total + card.quantity, 0);
}

/** Account for changes and selection adjustments without counting copies twice. */
export function printCopyBreakdown(plan, fullSourceCopies) {
  const selected = plan?.cards || [], removed = plan?.removedCards || [], basics = plan?.excludedBasicLands || [];
  const sum = rows => rows.reduce((total, card) => total + card.quantity, 0);
  const extraCopies = [...selected, ...basics].reduce((total, card) => total + (card.additionalQuantity || 0), 0);
  const totalCopies = plan?.totalCopies || 0, removedCopies = sum(removed), basicCopies = sum(basics);
  const suggestedCopies = totalCopies + removedCopies + basicCopies - extraCopies;
  const sourceCopies = Number.isSafeInteger(fullSourceCopies) && fullSourceCopies >= suggestedCopies ? fullSourceCopies : suggestedCopies;
  return { sourceCopies, suggestedCopies, unchangedCopies: sourceCopies - suggestedCopies, extraCopies, removedCopies, basicCopies, totalCopies };
}

/** Current servers decide whether cancellation needs native spooler handling. */
export function canCancelReviewedPrintJob(job) {
  if (typeof job?.canCancel === 'boolean') return job.canCancel && !job.cancelRequested;
  return ['preparing', 'ready', 'queued', 'claimed'].includes(job?.state)
    && Array.isArray(job.steps) && job.steps.every(step => step.state === 'pending');
}

export function mixedPrintCompanionWait(job, station) {
  return job.state === 'queued' && job.requiresMixedPrintSheets === true && station?.online && station.mixedPrintSheets === false
    ? 'Waiting for Mac companion 2.59.0 or newer' : '';
}

/** Sheet counts are meaningful only after every card's physical faces resolve. */
export function printReviewSummary(plan) {
  const ordinary = plan?.ordinaryCopies, doubleFaced = plan?.doubleFacedCopies;
  if (![ordinary, doubleFaced].every(value => Number.isSafeInteger(value) && value >= 0)
    || ordinary + doubleFaced !== plan.totalCopies) return null;
  const { cardsPerSheet } = PRINT_PAPER[printPaperChoice(plan)];
  const packets = Math.ceil(doubleFaced / cardsPerSheet);
  const openPacketSlots = plan.sheetPacking === 'double-faced-first' ? packets * cardsPerSheet - doubleFaced : 0;
  const ordinarySheets = Math.ceil(Math.max(0, ordinary - openPacketSlots) / cardsPerSheet);
  return { ordinary, doubleFaced, ordinarySheets, packets,
    sheets: ordinarySheets + packets, pages: ordinarySheets + packets * 2 };
}

export function printPacketBackCountLabel(packet) {
  const count = packet.doubleFacedCardCount ?? packet.cardCount;
  return `${count} ${count === 1 ? 'card with a back' : 'cards with backs'}`;
}

export function printReviewReady(plan) {
  if (plan?.readyToGenerate !== true || !plan.totalCopies || plan.missingArtwork?.length
    || !Array.isArray(plan.resolvedCards) || plan.resolvedCards.length !== plan.cards?.length) return false;
  return plan.resolvedCards.every(card => {
    if (typeof card.isDFC !== 'boolean' || card.errors?.length) return false;
    const required = card.isDFC ? ['front', 'back'] : ['front'];
    return required.every(face => card.faces?.some(item => item.face === face && item.status === 'ready' && item.identifier));
  });
}

export function printArtOverridesAfterSave(overrides, choices, artSource, additionalText, includeSideboard) {
  const parsed = parse(additionalText);
  const extras = new Set([...parsed.mainboard.values(), ...(includeSideboard ? parsed.sideboard.values() : [])].map(printCardKey));
  const savedKeys = new Set(choices.map(({ selectionKey }) => selectionKey));
  const next = new Map(overrides.map(choice => [choice.selectionKey, choice]));
  // Saved deck rows use their new exact printing. MPC still needs a
  // Scryfall override, and extra copies can still use the choice at the old key.
  // Keep explicit batch choices when a saved printing merges into their key.
  if (artSource === 'saved-mpc') {
    for (const { selectionKey, scryfallId } of choices) {
      if (!next.has(selectionKey)) next.set(selectionKey, { selectionKey, scryfallId });
    }
  }
  for (const { previousSelectionKey, selectionKey, scryfallId } of choices) {
    if (previousSelectionKey !== selectionKey && !savedKeys.has(previousSelectionKey)
      && extras.has(previousSelectionKey) && !next.has(previousSelectionKey)) {
      next.set(previousSelectionKey, { selectionKey: previousSelectionKey, scryfallId });
    }
  }
  return [...next.values()];
}

/** Return original plan indexes: display filtering never changes printable copies. */
export function printReviewIndexes(plan, options = {}, ownershipRows = []) {
  const query = (options.query || '').trim().toLocaleLowerCase();
  const rows = (plan?.cards || []).map((card, index) => ({ ...card, ...plan.resolvedCards?.[index], index }));
  const filtered = rows.filter(card => {
    const ownership = ownershipRows[card.index]?.ownership;
    const status = !ownership ? 'unknown' : !ownership.hasOriginal ? 'missing' : ownership.incomingOnly ? 'incoming' : 'owned';
    const sides = typeof card.isDFC !== 'boolean' ? 'unresolved' : card.isDFC ? 'double' : 'single';
    const names = card.faces?.map(face => face.name).filter(Boolean).join(' ') || '';
    return (!query || `${card.displayName} ${card.setCode || ''} ${card.collectorNumber || ''} ${names}`.toLocaleLowerCase().includes(query))
      && (!options.sides || options.sides === 'all' || options.sides === sides)
      && (!options.ownership || options.ownership === 'all' || options.ownership === status);
  });
  const byName = (a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }) || a.index - b.index;
  filtered.sort((a, b) => {
    if (options.sort === 'name-desc') return -byName(a, b);
    if (options.sort === 'quantity-desc') return b.quantity - a.quantity || byName(a, b);
    if (options.sort === 'quantity-asc') return a.quantity - b.quantity || byName(a, b);
    if (options.sort === 'double-first') return Number(b.isDFC === true) - Number(a.isDFC === true) || byName(a, b);
    if (options.sort === 'name') return byName(a, b);
    return a.index - b.index;
  });
  return filtered.map(card => card.index);
}

export function printCreationRequestKey() {
  // getRandomValues also works on a household HTTP LAN origin without randomUUID.
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function loadPrintCreationIntent(storage, key) {
  try {
    const request = JSON.parse(storage.getItem(key));
    if (!request || !['full', 'changes', 'adhoc', 'tokens'].includes(request.mode)
      || !['scryfall', 'saved-mpc'].includes(request.artSource)
      || (request.mode !== 'adhoc' && (!Number.isSafeInteger(request.targetSnapshotId) || request.targetSnapshotId < 1))
      || (request.mode === 'changes' && (!Number.isSafeInteger(request.baselineSnapshotId) || request.baselineSnapshotId < 1))
      || (request.mode === 'tokens' && (request.artSource !== 'scryfall' || typeof request.additionalCardText !== 'string' || !request.additionalCardText.trim()))
      || (request.mode === 'adhoc' && (request.artSource !== 'scryfall'
        || typeof request.listName !== 'string' || request.listName.length > 120
        || typeof request.cardText !== 'string' || !request.cardText.trim() || request.cardText.length > 100000))
      || !validSelectionOptions(request)
      || !validComparison(request.comparison)
      || typeof request.queueOnReady !== 'boolean' || typeof request.includeSideboard !== 'boolean' || typeof request.replacePrintings !== 'boolean'
      || !/^[a-f0-9]{64}$/.test(request.expectedPlanHash || '') || !/^[a-f0-9]{48}$/.test(request.idempotencyKey || '')) return null;
    // Old requests predate basic-land filtering. A retry must retain that old
    // behavior rather than adopt the newly checked default.
    const { dahleAlignmentMarks: _legacyGuides, dahleCutGuides: _cutGuides, ...options } = request;
    return { ...options, ...dahleGuideFields(request), excludeBasicLands: request.excludeBasicLands ?? false };
  } catch { return null; }
}

const validSelectionKey = key => typeof key === 'string' && key.length > 0 && key.length <= 1000;
const validScryfallId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

function validTokenBacks(item) {
  if (item.frontOnlyQuantity !== undefined && (item.tokenSides !== 'both' || !Number.isSafeInteger(item.frontOnlyQuantity)
    || item.frontOnlyQuantity < 1 || item.frontOnlyQuantity > 250)) return false;
  if (item.tokenBacks === undefined) return true;
  return !!item.tokenSides && Array.isArray(item.tokenBacks) && item.tokenBacks.length > 0 && item.tokenBacks.length <= 250
    && item.tokenBacks.every(back => back && validSelectionKey(back.selectionKey) && validScryfallId(back.scryfallId)
      && Number.isSafeInteger(back.quantity) && back.quantity > 0)
    && item.tokenBacks.reduce((total, back) => total + back.quantity, 0) <= 250;
}

function validSelectionOptions(value) {
  return (value.paperSize === undefined || isPrintPaperSize(value.paperSize))
    && (value.printPreset === undefined || matchesPrintPreset(value.printPreset, value.paperSize))
    && (value.registrationMarks === undefined || typeof value.registrationMarks === 'boolean')
    && validDahleGuideOptions(value)
    && (value.foilProfile === undefined || (isFoilProfile(value.foilProfile) && isDahlePrintPreset(value.printPreset) && value.queueOnReady !== true))
    && (value.excludeBasicLands === undefined || typeof value.excludeBasicLands === 'boolean')
    && (value.additionalCardText === undefined || (typeof value.additionalCardText === 'string' && value.additionalCardText.length <= 100000))
    && (value.excludedCards === undefined || (Array.isArray(value.excludedCards) && value.excludedCards.length <= 1000
      && value.excludedCards.every(validSelectionKey)))
    && (value.printingOverrides === undefined || (Array.isArray(value.printingOverrides) && value.printingOverrides.length <= 250
      && value.printingOverrides.every(item => item && validSelectionKey(item.selectionKey) && validScryfallId(item.scryfallId)
        && (item.tokenSides === undefined || item.tokenSides === 'both' || item.tokenSides === 'front') && validTokenBacks(item))));
}

function validComparison(value) {
  return value === undefined || value === null || (typeof value === 'object'
    && ['changes', 'full'].includes(value.mode) && typeof value.beforeText === 'string'
    && value.beforeText.length <= 100000);
}

/** Browser drafts are convenience copies; a saved creation intent takes priority. */
export function loadStandalonePrintDraft(storage, key) {
  try {
    const value = JSON.parse(storage.getItem(key));
    if (!value || typeof value.listName !== 'string' || value.listName.length > 120
      || typeof value.cardText !== 'string' || value.cardText.length > 100000
      || typeof value.includeSideboard !== 'boolean' || !validSelectionOptions(value) || !validComparison(value.comparison)) return null;
    const removedCards = Array.isArray(value.removedCards) ? value.removedCards.filter(card => card
      && typeof card.key === 'string' && typeof card.name === 'string' && Number.isSafeInteger(card.quantity) && card.quantity > 0) : [];
    return { listName: value.listName, cardText: value.cardText, includeSideboard: value.includeSideboard,
      excludeBasicLands: value.excludeBasicLands ?? true, additionalCardText: value.additionalCardText ?? '',
      excludedCards: value.excludedCards ?? [], removedCards,
      ...(value.registrationMarks === undefined ? {} : { registrationMarks: value.registrationMarks }),
      ...dahleGuideFields(value),
      ...(value.dahleCutGuides === false ? { dahleCutGuides: false } : {}),
      ...(value.foilProfile === undefined ? {} : { foilProfile: value.foilProfile }),
      ...(value.paperSize ? { paperSize: value.paperSize } : {}),
      ...(value.printPreset ? { printPreset: value.printPreset } : {}),
      ...(value.printingOverrides ? { printingOverrides: value.printingOverrides } : {}),
      ...(value.comparison ? { comparison: value.comparison } : {}),
      ...(typeof value.replacePrintings === 'boolean' ? { replacePrintings: value.replacePrintings } : {}) };
  } catch { return null; }
}

/** Replace both drafts together. A fresh list removes both stored copies. */
export function saveStandaloneDraftReplacement(storage, draftKey, recoveryKey, currentDraft, nextDraft) {
  const previousRecovery = storage.getItem(recoveryKey);
  if (currentDraft == null) storage.removeItem(recoveryKey);
  else storage.setItem(recoveryKey, JSON.stringify(currentDraft));
  try {
    if (nextDraft == null) storage.removeItem(draftKey);
    else storage.setItem(draftKey, JSON.stringify(nextDraft));
  }
  catch (error) {
    try {
      if (previousRecovery === null) storage.removeItem(recoveryKey);
      else storage.setItem(recoveryKey, previousRecovery);
    } catch { /* The current draft and incoming handoff still remain intact. */ }
    throw error;
  }
}

export function rejectedPrintCreation(error) {
  // Authentication can reject a retry before the server can return its already
  // accepted receipt. Keep that key through session or permission recovery.
  return error.status >= 400 && error.status < 500 && ![401, 403, 408, 429].includes(error.status);
}
export function waitingPrintArtifact(job) {
  if (job?.state !== 'awaiting_refeed') return null;
  const steps = job.steps || [];
  const next = job.backRequest?.artifactId
    ? steps.find(step => step.artifactId === job.backRequest.artifactId && step.phase === 'backs')
    : steps.find(step => !['completed', 'canceled'].includes(step.state));
  if (!next || next.phase !== 'backs' || next.state !== 'pending') return null;
  return job.artifacts?.find(artifact => artifact.id === next.artifactId && artifact.kind === 'dfc') || null;
}
