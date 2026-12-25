import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { previewPrintPlan, savePrintArtToDeck, getPrintTextChoices, savePrintTextChoices, createPrintJob, getPrintJobs, getPrintJob, getPrintJobActivity, getPrintQueue, queuePrintJob, cancelPrintJob, expirePrintArtifacts, downloadPrintArtifact, stagePrintJobConfirmations,
  getStandalonePrintJobs, getStandalonePrintJob, getStandalonePrintJobActivity, previewStandalonePrintJob, createStandalonePrintJob, queueStandalonePrintJob, cancelStandalonePrintJob, expireStandalonePrintArtifacts } from '../lib/api';
import DeckInput from './DeckInput';
import ConfirmModal from './ConfirmModal';
import PrintPaperProof from './PrintPaperProof';
import PrintStackGuide from './PrintStackGuide';
import PrintArtPicker from './PrintArtPicker';
import PrintTokenPicker from './PrintTokenPicker';
import { addPrintTokens, extraCardEdit, printTokenSourceCards, reconcileExtraCardSelections, reviewedTokenSidesMatch } from '../lib/printTokenSelection';
import { extraArtKey, extraArtSourceKey, printCardKey } from '../lib/printSelection';
import { printTextChoices, sameTextChoices, textChoicesByCard } from '../lib/printTextChoices';
import PrintBatchSwaps from './PrintBatchSwaps';
import PrintFoilProfileSelect, { PrintTextProfileSelect } from './PrintFoilProfileSelect';
import PrintRegenerationDialog from './PrintRegenerationDialog';
import PrintListReview from './PrintListReview';
import PrintQueue from './PrintQueue';
import { artAfterSourceChange, reviewedArtChoice, reviewedArtScopesMatch, batchDetailRefresh, loadPrintCreationIntent, discardLegacyPrintListDrafts, clearResolvedPrintCreationIntent, printArtOverridesAfterSave, printCreationRequestKey, printReviewReady, printReviewSummary, printCopyBreakdown, printSourceCopies, canCancelReviewedPrintJob, mixedPrintCompanionWait, rejectedPrintCreation, waitingPrintArtifact } from '../lib/printReview';
import { CROWNED_A4_PORTRAIT_SIX_PRESET, PRINT_PAPER, availablePrintFoilProfiles, availablePrintPaperChoices, availablePrintTextProfiles, foilProfileLabel, isCrownedPrintPreset, isDahlePrintPreset, isPortraitPrintPreset, loadDefaultPrintPaper, newPrintPaperChoice, printMarksLabel, printPaperChoice, printPaperLabel, printPaperRequest, printPaperUnavailable, printProfilesLabel, selectAvailablePrintPaper, stationPaperChoice, textProfileLabel } from '../lib/printPaper';
import { useAuth } from '../context/AuthContext';
import './PrintPanel.css';

const STATES = {
  preparing: 'Preparing PDFs', ready: 'PDFs ready', queued: 'Waiting for the Mac',
  claimed: 'Preparing on the Mac', submitting: 'Submitting to Epson', submitted: 'In the Epson queue',
  awaiting_refeed: 'Waiting for manual flip / reload', completed: 'Spooler completed',
  backs_pending: 'Fronts printed · backs saved', awaiting_paper_reset: 'Backs printed · restore blank paper',
  awaiting_clearance: 'Canceled pages · clear paper',
  uncertain: 'Submission needs review on the Mac', failed: 'Failed', canceled: 'Canceled', expired: 'PDFs expired',
};

function artifactName(artifact) {
  if (artifact.kind === 'ordinary') return 'ordinary fronts';
  return artifact.packetIndex && artifact.packetCount
    ? `double-faced packet ${artifact.packetIndex} of ${artifact.packetCount}` : 'legacy double-faced stack';
}

function WaitingPrintPacket({ job }) {
  if (job.state === 'backs_pending') return <section className="print-panel-confirmation" aria-label="Backs saved for later"><strong>Fronts are printed. Backs are saved for later.</strong><p>Other front jobs can continue. Set aside the labeled sheets that need backs, then choose their matching packets in <a href="#print-station">Printer → Backs for later</a> whenever you are ready. Select a packet before reloading paper.</p></section>;
  if (['awaiting_clearance', 'awaiting_paper_reset'].includes(job.state)) return <section className="print-panel-confirmation"><strong>{job.state === 'awaiting_clearance' ? 'Canceled-job paper needs clearing' : 'Backs finished — restore blank paper'}</strong><p>Remove printed or flipped paper, leave only blank paper in the rear feeder and confirm in <a href="#print-station">Printer</a> before other front jobs continue.</p></section>;
  if (job.state !== 'awaiting_refeed') return null;
  const artifact = waitingPrintArtifact(job);
  return <section className="print-panel-confirmation" aria-label="Waiting for paper reload">
    <strong>{artifact ? `Flip and reload ${artifactName(artifact)}` : 'Paper reload is waiting'}</strong>
    {artifact?.label && <p>Match the printed margin label: <strong>{artifact.label}</strong></p>}
    <p>{artifact?.sheetCount ? `${artifact.sheetCount} ${artifact.sheetCount === 1 ? 'sheet' : 'sheets'}. ` : ''}Set aside the other completed output and remove unused blank paper from the rear feeder. Reload only the paper for this packet, following the verified flip direction and page order. Return blank paper after its backs finish. {artifact && !artifact.label && 'Match this older stack against its downloaded double-faced PDF. '}
      Confirm this exact selected packet in <a href="#print-station">Printer</a>. Other jobs wait only while this packet is selected and its paper is being handled.</p>
  </section>;
}

function ProxyConfirmationStatus({ items }) {
  if (!items.length) return <p className="print-panel-meta">This prepared batch is waiting to appear in ManaSync&rsquo;s Pending prints.</p>;
  const confirmed = items.reduce((sum,item) => sum + item.confirmed,0);
  const dismissed = items.reduce((sum,item) => sum + (item.pendingProxy?.dismissedQuantity || 0),0);
  const remaining = items.reduce((sum,item) => sum + item.remaining,0);
  const error = items.find(item => item.pendingProxy?.error)?.pendingProxy.error;
  return <div className="print-panel-confirmation" role="status">
    <strong>{remaining > 0 ? 'Awaiting quantity confirmation' : 'Quantity confirmation complete'}</strong>
    <p>{confirmed} confirmed · {dismissed} dismissed · {remaining} pending</p>
    {items.some(item => item.pendingProxy?.status === 'disconnected') && <p>Connect ManaSync to send this batch to Pending prints.</p>}
    {error && <p>{error}</p>}
  </div>;
}

function snapshotLabel(snapshot) {
  if (!snapshot) return 'Unknown snapshot';
  const time = snapshot.created_at || snapshot.createdAt;
  const date = time ? new Date(time.endsWith('Z') ? time : `${time}Z`).toLocaleString() : '';
  return `${snapshot.nickname || `Snapshot #${snapshot.id}`} · ${date}`;
}

function mergePrintJobs(current, incoming, focusedId) {
  const byId = new Map(current.map(job => [job.id, job]));
  for (const job of incoming) {
    const existing = byId.get(job.id);
    if (!existing || job.updatedAt >= existing.updatedAt) byId.set(job.id, job);
  }
  const ordered = [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return [...ordered.slice(0, 50), ...ordered.slice(50).filter(job => job.id === focusedId)];
}

function DraftProfileNotice({ setting, label, unavailable, checking, resetLabel, disabled, onReset }) {
  return <section className="print-panel-confirmation" aria-label={`Draft ${setting.toLowerCase()}`}>
    <p role="status">{unavailable
      ? checking ? `Checking support for ${label}…` : `${label} is unavailable for this draft.`
      : `${setting} is set to ${label}.`}</p>
    <button type="button" className="print-text-button" disabled={disabled} onClick={onReset}>{resetLabel}</button>
  </section>;
}

const EMPTY_TOKEN_DRAFT = { text: '', printingOverrides: [], excludedCards: [], removedCards: [] };

function draftPaperOptions(paper, dahleCutGuides) {
  return paper ? { ...printPaperRequest(paper), ...(isDahlePrintPreset(paper) ? { dahleCutGuides } : {}) } : {};
}

export default function PrintPanel(props) {
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    // Browser Back can revive the entire document after leaving the site.
    const onShow = event => { if (event.persisted) setVisit(current => current + 1); };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);
  return <PrintWorkspace key={visit} {...props} />;
}

function PrintWorkspace({ deck, snapshots = [], standalone = false, initialComparison, onComparisonConsumed, initialJobId, onDeckChanged, onStartNewList }) {
  const { user } = useAuth();
  const deckId = deck?.id;
  const requestStorageKey = `clc-print-job-request:${user.id}:${standalone ? 'adhoc' : deckId}`;
  const paperDefaultKey = `clc-print-paper-default:${user.id}`;
  const [storedRequest] = useState(() => loadPrintCreationIntent(localStorage, requestStorageKey));
  const [autoComparison] = useState(() => standalone && !storedRequest ? initialComparison : null);
  const [handledComparisonId, setHandledComparisonId] = useState(autoComparison?.id ?? null);
  const [comparison, setComparison] = useState(storedRequest?.comparison ?? autoComparison?.comparison ?? null);
  const [listName, setListName] = useState(storedRequest?.listName ?? autoComparison?.listName ?? '');
  const [cardText, setCardText] = useState(storedRequest?.cardText ?? autoComparison?.cardText ?? '');
  // A comparison opened from a tracked deck shares that deck's white text choices until its list is replaced.
  const [comparedDeckId, setComparedDeckId] = useState(autoComparison?.deckId ?? null);
  const textDeckId = standalone ? (comparison ? comparedDeckId : null) : deckId;
  const [previousDraft, setPreviousDraft] = useState(null);
  const [confirmNewList, setConfirmNewList] = useState(false);
  const storedTokenRequest = !standalone && storedRequest?.mode === 'tokens' ? storedRequest : null;
  const storedCardRequest = storedTokenRequest ? null : storedRequest;
  const [tokensOnly, setTokensOnly] = useState(!!storedTokenRequest);
  const defaultDeckMode = standalone ? 'adhoc' : deck.paper_snapshot_id ? 'changes' : 'full';
  const [deckMode, setDeckMode] = useState(storedCardRequest?.mode ?? defaultDeckMode);
  const mode = tokensOnly ? 'tokens' : deckMode;
  const [deckTarget, setDeckTarget] = useState(String(storedCardRequest?.targetSnapshotId ?? 'latest'));
  const [tokenTarget, setTokenTarget] = useState(storedTokenRequest ? String(storedTokenRequest.targetSnapshotId) : 'latest');
  const target = tokensOnly ? tokenTarget : deckTarget;
  const setTarget = tokensOnly ? setTokenTarget : setDeckTarget;
  const defaultBaseline = String(deck?.paper_snapshot_id || snapshots[1]?.id || '');
  const [baseline, setBaseline] = useState(storedCardRequest?.baselineSnapshotId ? String(storedCardRequest.baselineSnapshotId) : defaultBaseline);
  const [artSource, setArtSource] = useState(storedCardRequest?.artSource ?? 'scryfall');
  const [defaultPaper, setDefaultPaper] = useState(() => loadDefaultPrintPaper(localStorage, paperDefaultKey));
  const [paperOverride, setPaperOverride] = useState(storedRequest?.paperSize ? newPrintPaperChoice(printPaperChoice(storedRequest)) : null);
  const [registrationMarks, setRegistrationMarks] = useState(() => storedCardRequest?.registrationMarks ?? true);
  const [dahleCutGuides, setDahleCutGuides] = useState(() => storedRequest ? storedRequest.dahleCutGuides === true : true);
  const [foilProfile, setFoilProfile] = useState(() => storedRequest?.foilProfile);
  const [textProfile, setTextProfile] = useState(() => storedRequest?.textProfile);
  // White text choices by exact printing. They are saved with a tracked deck as they change.
  const [textByCard, setTextByCard] = useState(() => textChoicesByCard(storedRequest?.textChoices));
  const [textSaveError, setTextSaveError] = useState('');
  const unsavedText = useRef({}); // By deck, so a failed save never reaches another one.
  const textSaving = useRef(Promise.resolve());
  const [deckSideboard, setDeckSideboard] = useState(storedCardRequest?.includeSideboard ?? false);
  const [tokenSideboard, setTokenSideboard] = useState(storedTokenRequest?.includeSideboard ?? false);
  const includeSideboard = tokensOnly ? tokenSideboard : deckSideboard;
  const setIncludeSideboard = tokensOnly ? setTokenSideboard : setDeckSideboard;
  const [replacePrintings, setReplacePrintings] = useState(storedRequest?.replacePrintings ?? false);
  const [excludeBasicLands, setExcludeBasicLands] = useState(storedCardRequest ? storedCardRequest.excludeBasicLands ?? false : true);
  const extraEditOnFocus = useRef(null);
  const sourceImportUndo = useRef(null);
  const [sourceUndoRevision, setSourceUndoRevision] = useState(0);
  const [additionalCardText, setAdditionalCardText] = useState(storedCardRequest?.additionalCardText ?? '');
  const [excludedCards, setExcludedCards] = useState(storedCardRequest?.excludedCards ?? []);
  const [removedCards, setRemovedCards] = useState([]);
  const [printingOverrides, setPrintingOverrides] = useState(storedCardRequest?.printingOverrides ?? []);
  const [savedTokenDraft, setTokenDraft] = useState(() => storedTokenRequest ? {
    ...EMPTY_TOKEN_DRAFT, snapshotId: storedTokenRequest.targetSnapshotId, text: storedTokenRequest.additionalCardText,
    printingOverrides: storedTokenRequest.printingOverrides ?? [], excludedCards: storedTokenRequest.excludedCards ?? [],
  } : EMPTY_TOKEN_DRAFT);
  const [selectedArtCard, setSelectedArtCard] = useState(null);
  const [tokenPicker, setTokenPicker] = useState(null);
  const [pendingArt, setPendingArt] = useState([]);
  const [deckArtConflict, setDeckArtConflict] = useState(false);
  const [ordinaryPlan, setOrdinaryPlan] = useState(null);
  const [tokenPlan, setTokenPlan] = useState(null);
  const plan = tokensOnly ? tokenPlan : ordinaryPlan;
  const setPlan = tokensOnly ? setTokenPlan : setOrdinaryPlan;
  const [ordinaryReviewDirty, setOrdinaryReviewDirty] = useState(false);
  const [tokenReviewDirty, setTokenReviewDirty] = useState(false);
  const reviewDirty = tokensOnly ? tokenReviewDirty : ordinaryReviewDirty;
  const setReviewDirty = tokensOnly ? setTokenReviewDirty : setOrdinaryReviewDirty;
  const [editingSource, setEditingSource] = useState(true);
  const [activeView, setActiveView] = useState(initialJobId ? 'batches' : 'prepare');
  const [focusedJobId, setFocusedJobId] = useState(initialJobId || null);
  const [jobs, setJobs] = useState([]);
  const [activity, setActivity] = useState({ activeCount: 0, jobs: [] });
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [confirmationItems, setConfirmationItems] = useState([]);
  const [confirmationError, setConfirmationError] = useState('');
  const [serverCapabilities, setCapabilities] = useState(null);
  const [generator, setGenerator] = useState(null);
  const [station, setStation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [notice, setNotice] = useState('');
  const [startingDownload, setStartingDownload] = useState(null);
  const [regeneratingJob, setRegeneratingJob] = useState(null);
  const [pendingRequest, setPendingRequest] = useState(storedRequest);
  const [recordingJobId, setRecordingJobId] = useState(null);
  const [recordError, setRecordError] = useState(null);
  const stagedJobsRef = useRef(new Set());
  const requestRef = useRef(storedRequest);
  const recoveringOtherReview = useRef(false);
  const revisionRef = useRef(0);
  const creationPending = !!pendingRequest;
  const targetId = target === 'latest' ? snapshots[0]?.id : Number(target);
  const tokenDraft = savedTokenDraft.snapshotId === targetId ? savedTokenDraft : EMPTY_TOKEN_DRAFT;
  const visibleRemovedCards = tokensOnly ? tokenDraft.removedCards : removedCards;
  const pendingAction = pendingRequest?.queueOnReady ?? null;
  const capabilities = serverCapabilities ?? {};
  const availablePaper = availablePrintPaperChoices(capabilities);
  const availableFoilProfiles = availablePrintFoilProfiles(capabilities);
  const availableTextProfiles = availablePrintTextProfiles(capabilities);
  const preferredPaper = paperOverride ?? defaultPaper;
  const selectedPaper = pendingRequest ? printPaperChoice(pendingRequest)
    : selectAvailablePrintPaper(preferredPaper, availablePaper);
  const showPendingPaper = creationPending && !availablePaper.includes(selectedPaper);
  const paperPreset = PRINT_PAPER[selectedPaper];
  const punchLayout = paperPreset.punchLayout;
  const manualPunch = !!punchLayout;
  const selectedRegistrationMarks = !manualPunch && (pendingRequest ? pendingRequest.registrationMarks ?? true : registrationMarks);
  const selectedDahleCutGuides = manualPunch && (pendingRequest ? pendingRequest.dahleCutGuides === true : dahleCutGuides);
  const selectedFoilProfile = manualPunch ? (pendingRequest ? pendingRequest.foilProfile : foilProfile) : undefined;
  const savedFoilProfile = !creationPending && isDahlePrintPreset(preferredPaper) ? foilProfile : undefined;
  const foilProfileUnavailable = !!savedFoilProfile && (!manualPunch || !availableFoilProfiles.includes(savedFoilProfile));
  const selectedTextProfile = manualPunch ? (pendingRequest ? pendingRequest.textProfile : textProfile) : undefined;
  const savedTextProfile = !creationPending && isDahlePrintPreset(preferredPaper) ? textProfile : undefined;
  const textProfileUnavailable = !!savedTextProfile && (!manualPunch || !availableTextProfiles.includes(savedTextProfile));
  const profileUnavailable = foilProfileUnavailable || textProfileUnavailable;
  const canChooseCardText = manualPunch && !creationPending && !selectedTextProfile && capabilities.textChoices === true && availableTextProfiles.length > 0;
  const selectedTextChoices = canChooseCardText && isDahlePrintPreset(plan?.printPreset) ? printTextChoices(plan, textByCard, availableTextProfiles) : [];
  const draftPaper = paperOverride ?? ((!dahleCutGuides || foilProfile || textProfile) && isDahlePrintPreset(defaultPaper) ? defaultPaper : null);
  const draftFoilProfile = isDahlePrintPreset(draftPaper) ? foilProfile : undefined;
  const draftTextProfile = isDahlePrintPreset(draftPaper) ? textProfile : undefined;
  const canQueueSelectedPaper = capabilities.canQueue && !manualPunch;
  // A preview can see a newer server snapshot than the deck page has loaded.
  // Only mark it stale here if it is known to be below the latest in the list.
  const latestTargetChanged = !standalone && !tokensOnly && target === 'latest' && !!plan?.target
    && snapshots.some((snapshot, index) => index > 0 && snapshot.id === plan.target.id);
  const needsReview = latestTargetChanged || reviewDirty || (!tokensOnly && !!pendingArt.length) || (tokensOnly && !!plan && plan.target?.id !== targetId) || (!!plan
    && (selectedPaper !== printPaperChoice(plan) || selectedDahleCutGuides !== (plan.dahleCutGuides === true) || selectedFoilProfile !== plan.foilProfile || selectedTextProfile !== plan.textProfile));
  const stagedArt = tokensOnly ? [] : pendingArt;
  const deckArtChoices = stagedArt.filter(choice => choice.saveToDeck);
  const unavailableArtChoices = deckArtChoices.filter(choice => choice.unavailable);
  const selectedArtChoice = reviewedArtChoice(pendingArt, selectedArtCard);
  const newDeckVersionNeedsReview = latestTargetChanged || (!tokensOnly && deckArtConflict) || (!!plan?.target && target !== 'latest' && Number(target) !== plan.target.id);
  const canSaveArtToDeck = !standalone && !tokensOnly && !!plan?.target?.textHash && plan.target.id === snapshots[0]?.id
    && !newDeckVersionNeedsReview && selectedArtCard?.baseQuantity > 0;
  const reviewedPaper = PRINT_PAPER[printPaperChoice(plan)];
  const pendingProfilesLabel = printProfilesLabel(pendingRequest);
  const reviewedProfilesLabel = printProfilesLabel({ ...plan, textChoices: selectedTextChoices });
  const paperUnavailable = canQueueSelectedPaper ? printPaperUnavailable(printPaperRequest(selectedPaper), station) : '';
  const summary = printReviewSummary(plan);
  const doubleFacedFirst = plan?.sheetPacking === 'double-faced-first';
  const sourceCopies = useMemo(() => standalone && plan ? printSourceCopies(cardText, plan.includeSideboard) : undefined, [standalone, plan, cardText]);
  const copyCounts = printCopyBreakdown(plan, sourceCopies);
  const incomingComparison = initialComparison && initialComparison.id !== handledComparisonId ? initialComparison : null;
  const hasListContent = !!(listName || cardText || comparison || additionalCardText || excludedCards.length
    || removedCards.length || printingOverrides.length || pendingArt.length);
  const hasDraftToClear = hasListContent || previousDraft || incomingComparison || paperOverride || !registrationMarks
    || !dahleCutGuides || foilProfile || textProfile || includeSideboard || replacePrintings || !excludeBasicLands;
  const activeJob = activity.jobs[0];
  const prominentJob = jobs.find(job => job.id === (focusedJobId || activeJob?.id)) || jobs[0];
  const historyJobs = jobs.filter(job => job.id !== prominentJob?.id);
  const autoConsumedRef = useRef(false);
  const readJobs = useEffectEvent(() => jobs);
  const readFocus = useEffectEvent(() => focusedJobId);

  useEffect(() => {
    if (!initialJobId) return;
    setFocusedJobId(initialJobId);
    setActiveView('batches');
  }, [initialJobId]);

  useEffect(() => {
    discardLegacyPrintListDrafts(localStorage, user.id);
  }, [user.id]);

  useEffect(() => {
    if (autoComparison && !autoConsumedRef.current) {
      autoConsumedRef.current = true;
      onComparisonConsumed?.(autoComparison.id);
    }
  }, [autoComparison, onComparisonConsumed]);

  function switchDraft(draft, comparisonId) {
    if (requestRef.current || busy) return;
    const nextPaper = draft.paperSize ? newPrintPaperChoice(printPaperChoice(draft)) : null;
    const current = { listName, cardText, comparison, deckId: comparedDeckId, textByCard, replacePrintings, includeSideboard, excludeBasicLands, additionalCardText, excludedCards, removedCards, printingOverrides, registrationMarks, foilProfile: draftFoilProfile, textProfile: draftTextProfile, ...draftPaperOptions(draftPaper, dahleCutGuides) };
    setPreviousDraft(hasListContent ? current : null);
    forgetSourceImportUndo();
    extraEditOnFocus.current = null;
    revisionRef.current += 1;
    setListName(draft.listName || ''); setCardText(draft.cardText || ''); setComparison(draft.comparison || null);
    setComparedDeckId(draft.deckId ?? null); setTextByCard(draft.textByCard || {}); setTextSaveError('');
    setReplacePrintings(draft.replacePrintings ?? false); setIncludeSideboard(draft.includeSideboard ?? false);
    setExcludeBasicLands(draft.excludeBasicLands ?? true); setAdditionalCardText(draft.additionalCardText || '');
    setExcludedCards(draft.excludedCards || []); setRemovedCards(draft.removedCards || []);
    setPaperOverride(nextPaper); setRegistrationMarks(draft.registrationMarks ?? registrationMarks);
    setDahleCutGuides(draft.dahleCutGuides ?? true);
    setFoilProfile(isDahlePrintPreset(nextPaper) ? draft.foilProfile : undefined);
    setTextProfile(isDahlePrintPreset(nextPaper) ? draft.textProfile : undefined);
    setPrintingOverrides(draft.printingOverrides || []); setPendingArt([]); setSelectedArtCard(null);
    setPlan(null); setEditingSource(true); setActiveView('prepare'); setFocusedJobId(null); setError(''); setNotice('');
    if (comparisonId) { setHandledComparisonId(comparisonId); onComparisonConsumed?.(comparisonId); }
  }

  function startNewList() {
    setConfirmNewList(false);
    if (requestRef.current) return;
    if (loadPrintCreationIntent(localStorage, requestStorageKey)) {
      setError('A batch request is pending in this browser. Reload to recover it before starting a new list.');
      return;
    }
    revisionRef.current += 1;
    if (initialComparison) onComparisonConsumed?.(initialComparison.id);
    onStartNewList();
  }

  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    if (activeView !== 'batches') return;
    const controller = new AbortController();
    const history = standalone ? getStandalonePrintJobs(controller.signal) : getPrintJobs(deckId, controller.signal);
    history.then(data => {
      if (controller.signal.aborted) return;
      const focusedId = readFocus();
      setJobs(old => mergePrintJobs(old, data.jobs, focusedId));
      setHistoryError('');
      setHistoryLoaded(true);
    }).catch(err => { if (!controller.signal.aborted) setHistoryError(err.message); });
    getPrintQueue(deckId, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setConfirmationItems(data.items);
      setConfirmationError('');
    }).catch(err => { if (!controller.signal.aborted) setConfirmationError(err.message); });
    return () => controller.abort();
  }, [activeView, deckId, standalone, refreshRevision]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    let missingFocus = '';
    async function poll() {
      let delay = 4000;
      try {
        const batches = activeView === 'batches';
        const shown = batches ? readJobs() : [];
        const watch = shown.map(job => job.id);
        const data = standalone ? await getStandalonePrintJobActivity(signal, watch) : await getPrintJobActivity(deckId, signal, watch);
        if (signal.aborted) return;
        setActivity(data);
        setCapabilities(data.capabilities);
        setGenerator(data.generator);
        setStation(data.station);
        if (!data.watching && !data.generator?.updating) delay = batches || data.capabilities.canQueue ? 15000 : 0;
        if (!batches) {
          setConnectionError('');
          return;
        }
        const { changed, removed } = batchDetailRefresh(shown, data, missingFocus ? null : focusedJobId);
        const changes = await Promise.all(changed.map(async id => {
          try {
            const { job } = standalone ? await getStandalonePrintJob(id, signal) : await getPrintJob(deckId, id, signal);
            return { job };
          } catch (err) {
            return { id, err };
          }
        }));
        if (signal.aborted) return;
        const unavailable = new Set(removed);
        const refreshed = [];
        let detailError = '';
        for (const { job, id, err } of changes) {
          if (job) refreshed.push(job);
          else if (err.status === 404) unavailable.add(id);
          else detailError = `Batch details could not refresh: ${err.message}`;
          if (err && id === focusedJobId) {
            detailError = `The linked batch could not be opened: ${err.message}`;
            if (err.status === 404) missingFocus = detailError;
          }
        }
        if (unavailable.size || refreshed.length) {
          setJobs(old => mergePrintJobs(old.filter(row => !unavailable.has(row.id)), refreshed, focusedJobId));
        }
        setConnectionError(missingFocus || detailError);
      } catch (err) {
        if (!signal.aborted) {
          setStation(null);
          setConnectionError(err.message);
        }
      } finally {
        if (!signal.aborted && delay) timer = setTimeout(poll, delay);
      }
    }
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [activeView, deckId, standalone, focusedJobId, visible, refreshRevision]);

  function clearDeckSelection(nextSourceText = '') {
    setExcludedCards([]);
    setRemovedCards([]);
    setPrintingOverrides(previous => {
      if (!previous.length) return previous;
      const extraKeys = new Set(printTokenSourceCards(additionalCardText, true).map(printCardKey));
      const sourceKeys = new Set(printTokenSourceCards(nextSourceText, true).map(printCardKey));
      return artAfterSourceChange(previous, extraKeys, sourceKeys);
    });
    setPendingArt([]);
    setDeckArtConflict(false);
  }

  function choosePrintScope(value) {
    if (requestRef.current || busy || value === mode) return;
    if (value !== 'tokens' && value !== deckMode) {
      setDeckMode(value);
      setOrdinaryPlan(null);
      clearDeckSelection();
    }
    revisionRef.current += 1;
    setTokensOnly(value === 'tokens');
    setEditingSource(true);
    setError('');
    setNotice('');
  }

  function change(setter, value, keepReview = false) {
    if (requestRef.current) return;
    revisionRef.current += 1;
    setter(value);
    setReviewDirty(true);
    if (!keepReview) { setPlan(null); setEditingSource(true); }
    if (!keepReview && !tokensOnly) clearDeckSelection(setter === setCardText ? value : undefined);
    setError('');
    setNotice(!keepReview && deckArtChoices.length ? 'Staged deck art was cleared because the source changed.' : '');
    requestRef.current = null;
    setPendingRequest(null);
  }

  function replaceSourceText(value) {
    // Text imports can finish after a creation starts. Keep that original
    // request immutable, including its before list and printing scope.
    if (requestRef.current) return;
    change(setCardText, value);
    if (comparison) {
      setComparison(null);
      if (listName === 'Compared lists') setListName('');
      setNotice('The source list changed. Printing now uses the whole list; the previous comparison is no longer applied.');
    }
  }

  function applySourceImport(text, previousText = cardText) {
    if (requestRef.current) return null;
    replaceSourceText(text);
    const undo = { text: previousText, selections: { excludedCards, removedCards, printingOverrides, pendingArt } };
    if (text !== previousText) sourceImportUndo.current = undo;
    return () => {
      if (requestRef.current) return false;
      change(setCardText, previousText);
      setComparison(comparison);
      if (comparison && listName === 'Compared lists') setListName(current => current || listName);
      setExcludedCards(undo.selections.excludedCards);
      setRemovedCards(undo.selections.removedCards);
      setPrintingOverrides(undo.selections.printingOverrides);
      setPendingArt(undo.selections.pendingArt);
      sourceImportUndo.current = null;
      setNotice('The previous source list has been restored.');
      return true;
    };
  }

  function forgetSourceImportUndo() {
    if (!sourceImportUndo.current) return;
    sourceImportUndo.current = null;
    setSourceUndoRevision(revision => revision + 1);
  }

  function pickArt(choice, saveToDeck) {
    if (!selectedArtCard || requestRef.current || busy) return;
    if (saveToDeck && !canSaveArtToDeck) return;
    const { displayName } = selectedArtCard;
    const previousChoice = reviewedArtChoice(printingOverrides, selectedArtCard);
    const originalKey = selectedArtCard.selectionKey;
    const selectionKey = !selectedArtCard.baseQuantity && selectedArtCard.additionalQuantity && !previousChoice?.tokenSides
      ? extraArtKey(extraArtSourceKey(originalKey) ?? originalKey) : originalKey;
    const { id: scryfallId, setCode, collectorNumber } = choice;
    const baseOnly = !!selectedArtCard.baseQuantity && !selectedArtCard.additionalQuantity && !previousChoice?.tokenSides;
    const printingLabel = [setCode.toUpperCase(), collectorNumber].filter(Boolean).join(' ');
    change(setPendingArt, previous => [
      ...previous.filter(item => item.selectionKey !== selectionKey),
      { selectionKey, scryfallId, displayName, printingLabel, saveToDeck },
    ], true);
    setPrintingOverrides(previous => {
      const sourceKey = extraArtSourceKey(selectionKey);
      const next = previous.filter(item => item.selectionKey !== selectionKey)
        .map(item => item.selectionKey === sourceKey && !item.tokenSides ? { ...item, baseOnly: true } : item);
      if (!saveToDeck) next.push({ ...previous.find(item => item.selectionKey === selectionKey), selectionKey, scryfallId, ...(baseOnly && { baseOnly }) });
      return next;
    });
    setSelectedArtCard(null);
  }

  function resetArt(card) {
    if (requestRef.current || busy) return;
    const override = reviewedArtChoice(printingOverrides, card);
    const staged = reviewedArtChoice(pendingArt, card);
    change(setPrintingOverrides, printingOverrides.filter(item => item !== override), true);
    setPendingArt(previous => previous.filter(item => item !== staged));
  }

  function chooseCardText(keys, textProfile) {
    if (requestRef.current || busy) return;
    const changes = Object.fromEntries(keys.map(key => [key, textProfile]));
    setTextByCard(previous => ({ ...previous, ...changes }));
    if (!textDeckId) return;
    const unsaved = unsavedText.current[textDeckId] ??= {};
    Object.assign(unsaved, changes);
    // One save at a time keeps quick changes in order. A failed one goes along with the next.
    textSaving.current = textSaving.current.then(async () => {
      const sent = Object.entries(unsaved).slice(0, 250).map(([scryfallId, textProfile]) => ({ scryfallId, textProfile }));
      if (!sent.length) return;
      try {
        const { textChoices } = await savePrintTextChoices(textDeckId, sent);
        for (const { scryfallId, textProfile } of sent) {
          if (unsaved[scryfallId] === textProfile) delete unsaved[scryfallId];
        }
        // Print may show another list by now, so a comparison keeps the choices it shows.
        if (!standalone) setTextByCard({ ...textChoicesByCard(textChoices), ...unsaved });
        setTextSaveError('');
      } catch { setTextSaveError('Your white text choice could not be saved with this deck. It still applies to this batch.'); }
    });
  }

  function openTokens() {
    if (busy || requestRef.current) return;
    let source;
    if (tokensOnly) {
      if (!targetId) return;
      source = { deckId, snapshotId: targetId, includeSideboard };
    } else if (!editingSource && plan?.resolvedCards?.length) {
      source = { cards: plan.resolvedCards };
    } else if (standalone) {
      source = cardText.trim() ? { text: cardText, includeSideboard } : null;
    } else {
      source = targetId ? { deckId, snapshotId: targetId, includeSideboard } : null;
    }
    setTokenPicker({ source });
  }

  function includeTokens(choices, { doubleSided, pairs, pairEdits, pairCandidates }) {
    if (busy || requestRef.current) return;
    if (tokensOnly) {
      if (tokenPicker.source.snapshotId !== targetId) throw new Error('The deck version changed. Reopen the picker for the current version.');
      const { text, printingOverrides } = addPrintTokens('', choices, [], [], { doubleSided, pairs });
      const next = { ...EMPTY_TOKEN_DRAFT, snapshotId: tokenPicker.source.snapshotId, text, printingOverrides, selections: choices, doubleSided, pairEdits, pairCandidates };
      change(setTokenDraft, next, true);
      setTarget(String(next.snapshotId));
      setTokenPicker(null);
      void preview(null, next);
      return;
    }
    const seedList = standalone && !comparison && !cardText.trim();
    const otherText = standalone ? seedList ? additionalCardText : cardText : '';
    const updated = addPrintTokens(seedList ? cardText : additionalCardText, choices, printingOverrides, pendingArt, { doubleSided, pairs, otherText });
    forgetSourceImportUndo();
    change(seedList ? setCardText : setAdditionalCardText, updated.text, true);
    setPrintingOverrides(updated.printingOverrides);
    setTokenPicker(null);
    const count = pairs.reduce((sum, { quantity }) => sum + quantity, 0);
    setNotice(`${count} ${count === 1 ? 'token copy' : 'token copies'} added to ${seedList ? 'Cards to print' : 'Extra cards'}.`);
  }

  function captureExtraEdit() {
    return {
      text: additionalCardText, selections: { printingOverrides, pendingArt, excludedCards, removedCards },
      undoSelections: sourceImportUndo.current?.selections,
    };
  }

  function reconcileExtraEdit(before, text) {
    if (requestRef.current || !before || (before.text === text && !before.erased)) return;
    if (standalone) {
      const edit = extraCardEdit(before.text, text, includeSideboard);
      const kept = reconcileExtraCardSelections(cardText, edit, before.selections);
      const undo = sourceImportUndo.current;
      if (edit.addsCopies) forgetSourceImportUndo();
      else if (undo && before.undoSelections) undo.selections = reconcileExtraCardSelections(undo.text, edit, before.undoSelections);
      setPrintingOverrides(kept.printingOverrides);
      setPendingArt(kept.pendingArt);
      setExcludedCards(kept.excludedCards);
      setRemovedCards(kept.removedCards);
      return;
    }
    const oldExtras = new Set(printTokenSourceCards(before.text, true).map(printCardKey));
    const currentExtras = new Set(printTokenSourceCards(text, true).map(printCardKey));
    const retained = new Set([...currentExtras,
      ...[...(plan?.cards || []), ...(plan?.removedCards || []), ...(plan?.excludedBasicLands || [])]
        .filter(card => card.baseQuantity > 0).map(card => card.selectionKey)]);
    const keep = item => {
      const key = extraArtSourceKey(item.selectionKey);
      return key === null ? !oldExtras.has(item.selectionKey) || retained.has(item.selectionKey) : currentExtras.has(key);
    };
    setPrintingOverrides(previous => previous.filter(keep));
    setPendingArt(previous => previous.filter(keep));
  }

  function editExtraCards(text, inputType) {
    if (requestRef.current || busy) return;
    change(setAdditionalCardText, text, true);
    const before = extraEditOnFocus.current ?? captureExtraEdit();
    // Reconcile a keyboard clear before blur. A native Undo in the same edit
    // can still restore its exact faces.
    if (!text.trim() || (before.erased && (inputType === 'historyUndo' || before.text === text))) {
      reconcileExtraEdit(before, text);
      before.erased = true;
    }
  }

  function removeCard(card) {
    if (requestRef.current || !card.selectionKey) return;
    if (tokensOnly) {
      if (tokenDraft.excludedCards.includes(card.selectionKey)) return;
      change(setTokenDraft, { ...tokenDraft, excludedCards: [...tokenDraft.excludedCards, card.selectionKey],
        removedCards: [...tokenDraft.removedCards, { key: card.selectionKey, name: card.displayName, quantity: card.quantity }] }, true);
      return;
    }
    change(setExcludedCards, [...new Set([...excludedCards, card.selectionKey])], true);
    setRemovedCards(previous => previous.some(item => item.key === card.selectionKey) ? previous
      : [...previous, { key: card.selectionKey, name: card.displayName, quantity: card.baseQuantity ?? card.quantity }]);
  }

  function restoreCard(key) {
    if (requestRef.current) return;
    if (tokensOnly) {
      change(setTokenDraft, { ...tokenDraft, excludedCards: tokenDraft.excludedCards.filter(item => item !== key),
        removedCards: tokenDraft.removedCards.filter(item => item.key !== key) }, true);
      return;
    }
    change(setExcludedCards, excludedCards.filter(item => item !== key), true);
    setRemovedCards(previous => previous.filter(item => item.key !== key));
  }

  function savePaperDefault() {
    try {
      localStorage.setItem(paperDefaultKey, selectedPaper);
      setDefaultPaper(selectedPaper);
      setPaperOverride(null);
      setNotice(`${paperPreset.label} saved as your default in this browser.`);
    } catch { setError('This browser could not save your default print preset. You can still use it for this batch.'); }
  }

  function chooseAnotherBaseline() {
    setBaseline('');
    setEditingSource(true);
    setReviewDirty(true);
    setError('The comparison version is no longer available. Choose another earlier version.');
  }

  function tokenPrintOptions(draft) {
    return { mode: 'tokens', targetSnapshotId: draft.snapshotId, artSource: 'scryfall', includeSideboard,
      replacePrintings: false, excludeBasicLands: false, additionalCardText: draft.text,
      excludedCards: draft.excludedCards, printingOverrides: draft.printingOverrides };
  }

  async function preview(event, tokenInput = tokenDraft) {
    event?.preventDefault();
    if (requestRef.current || profileUnavailable || (tokensOnly && !tokenInput.text)) return;
    const comparingVersions = !standalone && mode === 'changes';
    if (comparingVersions && !snapshots.some(snapshot => String(snapshot.id) === baseline)) {
      chooseAnotherBaseline();
      return;
    }
    if (!tokensOnly && unavailableArtChoices.length && !deckArtConflict) {
      setError('Remove artwork choices for changed or missing cards before reviewing again.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    const revision = revisionRef.current;
    let targetSnapshotId = target === 'latest' ? undefined : Number(target);
    let nextOverrides = printingOverrides;
    let nextExcludedCards = excludedCards;
    let savingDeckArt = false;
    try {
      if (!tokensOnly && deckArtChoices.length && !deckArtConflict) {
        savingDeckArt = true;
        const result = await savePrintArtToDeck(deckId, {
          targetSnapshotId: plan.target.id, targetTextHash: plan.target.textHash,
          includeSideboard: plan.includeSideboard,
          choices: deckArtChoices.map(({ selectionKey, scryfallId }) => ({ selectionKey, scryfallId })),
        });
        savingDeckArt = false;
        const changes = new Map(result.choices.map(({ previousSelectionKey, selectionKey }) => [previousSelectionKey, selectionKey]));
        targetSnapshotId = result.snapshot.id;
        nextOverrides = printArtOverridesAfterSave(printingOverrides, result.choices, artSource, additionalCardText, includeSideboard);
        nextExcludedCards = [...new Set(excludedCards.map(key => changes.get(key) ?? key))];
        // Record the completed save before the preview, which can fail independently.
        setPendingArt(previous => previous.filter(choice => !choice.saveToDeck));
        if (target !== 'latest') setTarget(String(targetSnapshotId));
        setPrintingOverrides(nextOverrides);
        setExcludedCards(nextExcludedCards);
        const savedMessage = result.changed ? 'Artwork saved together in a new deck version.' : 'This artwork is already saved in the deck.';
        const excludedDestinations = result.choices.some(choice => nextExcludedCards.includes(choice.selectionKey));
        setNotice(excludedDestinations
          ? `${savedMessage} A selected printing is excluded from this batch. Use Edit selection to include it.`
          : savedMessage);
        if (result.changed) await onDeckChanged?.();
      }
      const paperOptions = { ...printPaperRequest(selectedPaper, { dahleCutGuides: selectedDahleCutGuides }), foilProfile: selectedFoilProfile, textProfile: selectedTextProfile };
      // The review returns the deck's saved choices, so finish saving the latest one first.
      await textSaving.current;
      const savedText = standalone && textDeckId && manualPunch ? getPrintTextChoices(textDeckId).then(({ textChoices }) => textChoices, () => null) : undefined;
      const data = tokensOnly ? await previewPrintPlan(deckId, { ...tokenPrintOptions(tokenInput), ...paperOptions })
        : standalone ? await previewStandalonePrintJob({
        mode: 'adhoc', listName, cardText, comparison: comparison || undefined, artSource: 'scryfall', includeSideboard, replacePrintings,
        excludeBasicLands, additionalCardText, excludedCards: nextExcludedCards, printingOverrides: nextOverrides,
        ...paperOptions,
      }) : await previewPrintPlan(deckId, {
        mode, targetSnapshotId,
        baselineSnapshotId: mode === 'changes' ? Number(baseline) : undefined,
        artSource, includeSideboard, replacePrintings, excludeBasicLands, additionalCardText,
        excludedCards: nextExcludedCards, printingOverrides: nextOverrides,
        ...paperOptions,
      });
      const textChoices = standalone ? await savedText : data.textChoices;
      if (revision !== revisionRef.current) return;
      if (tokensOnly && (data.plan.mode !== 'tokens' || data.plan.target?.id !== tokenInput.snapshotId)) throw new Error('The server did not review the selected deck tokens. Review the list again.');
      if (!tokensOnly && !reviewedArtScopesMatch(nextOverrides, data.plan.printingOverrides)) {
        throw new Error('The server could not confirm separate source and extra artwork. Refresh the app and review again.');
      }
      if (!reviewedTokenSidesMatch(tokensOnly ? tokenInput.printingOverrides : nextOverrides, data.plan.printingOverrides)) {
        throw new Error('The server did not confirm your selected token faces and quantities. Refresh the app and review the list again.');
      }
      if ((data.plan.dahleCutGuides === true) !== selectedDahleCutGuides || data.plan.dahleAlignmentMarks === true) throw new Error('The reviewed marks did not match this layout. Review the print list again.');
      if (data.plan.foilProfile !== selectedFoilProfile) throw new Error('The reviewed foil color did not match your selection. Review the print list again.');
      if (data.plan.textProfile !== selectedTextProfile) throw new Error('The reviewed small white text setting did not match your selection. Review the print list again.');
      setPlan(data.plan);
      if (!standalone || textChoices) setTextByCard({ ...textChoicesByCard(textChoices), ...unsavedText.current[textDeckId] });
      if (textChoices === null) setTextSaveError('The white text choices saved with this deck could not be loaded. Review the list again to load them.');
      else if (standalone && !Object.keys(unsavedText.current[textDeckId] || {}).length) setTextSaveError('');
      if (!tokensOnly && deckArtConflict) {
        const included = new Set([...data.plan.cards, ...(data.plan.removedCards || []), ...(data.plan.excludedBasicLands || [])]
          .filter(card => card.baseQuantity > 0).map(card => card.selectionKey));
        setPendingArt(deckArtChoices.map(choice => ({ ...choice, unavailable: !included.has(choice.selectionKey) })));
        setNotice('Latest deck reviewed. Your saved-deck artwork choices are still staged.');
      } else if (!tokensOnly) {
        setPendingArt([]);
      }
      if (!tokensOnly) setDeckArtConflict(false);
      const removed = (data.plan.removedCards || []).map(card => ({ key: card.selectionKey, name: card.displayName, quantity: card.quantity }));
      if (tokensOnly) setTokenDraft({ ...tokenInput, removedCards: removed });
      else setRemovedCards(removed);
      setReviewDirty(false);
      setEditingSource(false);
      setCapabilities(data.capabilities);
      setGenerator(data.generator);
      requestRef.current = null;
      setPendingRequest(null);
    } catch (err) {
      if (revision !== revisionRef.current) return;
      if (savingDeckArt && err.status === 409) {
        setDeckArtConflict(true);
        setTarget('latest');
        setReviewDirty(true);
        setError('The deck changed. Review the latest version to keep working with your artwork choices.');
        await onDeckChanged?.();
      } else if (comparingVersions && err.status === 404 && err.message === 'Baseline snapshot not found') {
        chooseAnotherBaseline();
        void onDeckChanged?.();
      } else {
        setError(err.message);
      }
    } finally { setBusy(false); }
  }

  function clearSubmittedSelection(submittedMode) {
    if (submittedMode === 'tokens') {
      setTokenDraft(EMPTY_TOKEN_DRAFT);
      setTokenPlan(null);
      setTokenReviewDirty(false);
      setTokenTarget('latest');
      setTokenSideboard(false);
      return;
    }
    setOrdinaryPlan(null);
    setOrdinaryReviewDirty(false);
    setListName('');
    setCardText('');
    setComparison(null);
    setPreviousDraft(null);
    setAdditionalCardText('');
    setExcludedCards([]);
    setRemovedCards([]);
    setPrintingOverrides([]);
    if (standalone) { setTextByCard({}); setComparedDeckId(null); }
    setPendingArt([]);
    setDeckArtConflict(false);
    setReplacePrintings(false);
    setExcludeBasicLands(true);
    setDeckSideboard(false);
    setDeckTarget('latest');
    setBaseline(defaultBaseline);
    setDeckMode(defaultDeckMode);
    setArtSource('scryfall');
    extraEditOnFocus.current = null;
    forgetSourceImportUndo();
  }

  async function generate(queueOnReady) {
    if (!requestRef.current && (profileUnavailable || needsReview || !printReviewReady(plan)
      || (queueOnReady && (!canQueueSelectedPaper || paperUnavailable)))) return;
    setBusy(true);
    setError('');
    try {
      // Keep the same key after an ambiguous network response; a retry is the same job.
      if (!requestRef.current) {
        const persisted = loadPrintCreationIntent(localStorage, requestStorageKey);
        if (persisted) {
          // A different tab has a pending action. It may even be a physical
          // queue request. Recovery requires its own explicit retry.
          recoveringOtherReview.current = true;
          requestRef.current = persisted;
          setPendingRequest(persisted);
          return;
        }
        const settings = { expectedPlanHash: plan.planHash, ...printPaperRequest(printPaperChoice(plan), plan), foilProfile: plan.foilProfile, textProfile: plan.textProfile,
          ...(selectedTextChoices.length ? { textChoices: selectedTextChoices } : {}),
          registrationMarks: selectedRegistrationMarks, queueOnReady, idempotencyKey: printCreationRequestKey() };
        const request = tokensOnly ? { ...tokenPrintOptions(tokenDraft), ...settings } : standalone ? {
          mode: 'adhoc', listName, cardText, comparison: comparison || undefined, artSource: 'scryfall', includeSideboard, replacePrintings,
          excludeBasicLands, additionalCardText, excludedCards, printingOverrides, ...settings,
        } : {
          mode, ...(target === 'latest' ? { expectedLatestSnapshotId: plan.target.id } : { targetSnapshotId: plan.target.id }),
          baselineSnapshotId: plan.source?.id,
          artSource, includeSideboard, replacePrintings, excludeBasicLands, additionalCardText, excludedCards, printingOverrides, ...settings,
        };
        // Save before POST: a reload or lost response must recover this exact
        // request instead of creating a second potentially queued batch.
        try { localStorage.setItem(requestStorageKey, JSON.stringify(request)); }
        catch { throw new Error('The browser could not save this batch request. No request was sent. Free browser storage and retry.'); }
        requestRef.current = request;
        setPendingRequest(request);
      }
      const submitted = requestRef.current;
      const data = standalone ? await createStandalonePrintJob(submitted) : await createPrintJob(deckId, submitted);
      if (submitted.mode === 'tokens' && data.job.mode !== 'tokens') throw new Error('The server did not confirm a tokens-only batch. Retry the same request to recover it.');
      if (data.job.foilProfile !== submitted.foilProfile) throw new Error('The server did not confirm the saved foil color. Retry the same request to recover the batch.');
      if (data.job.textProfile !== submitted.textProfile || !sameTextChoices(data.job.textChoices, submitted.textChoices)) throw new Error('The server did not confirm the saved small white text setting. Retry the same request to recover the batch.');
      setJobs(old => mergePrintJobs(old, [data.job], data.job.id));
      if (!recoveringOtherReview.current) {
        clearSubmittedSelection(submitted.mode);
        setRegistrationMarks(true);
        setPaperOverride(null);
        setDahleCutGuides(true);
        setFoilProfile(undefined);
        setTextProfile(undefined);
        setEditingSource(false);
      }
      recoveringOtherReview.current = false;
      setFocusedJobId(data.job.id);
      setActiveView('batches');
      clearResolvedPrintCreationIntent(localStorage, requestStorageKey, submitted.idempotencyKey);
      requestRef.current = null;
      setPendingRequest(null);
      setNotice(submitted.queueOnReady ? 'Batch created. The Mac will pick it up when its PDFs are ready.' : 'Batch created. Your PDFs will appear below.');
    } catch (err) {
      if (rejectedPrintCreation(err)) {
        recoveringOtherReview.current = false;
        clearResolvedPrintCreationIntent(localStorage, requestStorageKey, requestRef.current?.idempotencyKey);
        requestRef.current = null;
        setPendingRequest(null);
        setReviewDirty(true);
      }
      setError(err.message);
    }
    finally { setBusy(false); }
  }

  async function jobAction(action, job) {
    setBusy(true);
    setError('');
    try {
      const result = standalone ? await action(job.id) : await action(deckId, job.id);
      setJobs(old => old.map(item => item.id === job.id ? result.job : item));
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function download(artifact, job) {
    setStartingDownload(artifact.downloadUrl);
    setError('');
    setNotice('');
    try {
      const name = artifact.packetIndex && artifact.packetCount ? `double-faced-packet-${artifact.packetIndex}-of-${artifact.packetCount}` : artifact.id;
      await downloadPrintArtifact(artifact.downloadUrl, `${job.deckName || deck?.deck_name || 'Print-list'}-${job.id.slice(0, 8)}-${name}.pdf`);
      setNotice('Check your browser’s downloads for progress.');
    } catch (err) { setError(err.message); }
    finally { setStartingDownload(null); }
  }

  async function downloadManifest(job) {
    try {
      const path = standalone ? `/api/print-lists/jobs/${job.id}/manifest` : `/api/decks/${deckId}/print-jobs/${job.id}/manifest`;
      await downloadPrintArtifact(path, `clc-${job.id}-manifest.json`);
    } catch (err) { setError(err.message); }
  }

  function showRegeneratedJob(job, existing) {
    setJobs(old => mergePrintJobs(old, [job], job.id));
    setFocusedJobId(job.id);
    setRegeneratingJob(null);
    setError('');
    setNotice(existing ? 'Recovered the saved alternate-layout batch.' : 'Alternate-layout batch created. Your PDFs will appear below.');
  }

  async function recordPrintedProxies(job) {
    if (busy || job.alternateLayoutOf || job.mode === 'tokens') return;
    setBusy(true);
    setRecordError(null);
    try {
      // Staging is idempotent for the batch; confirming physical quantities is separate.
      if (!stagedJobsRef.current.has(job.id)) {
        await stagePrintJobConfirmations(job.id);
        stagedJobsRef.current.add(job.id);
      }
      setRecordingJobId(job.id);
    } catch (err) { setRecordError({ jobId: job.id, message: err.message }); }
    finally { setBusy(false); }
  }

  function renderJob(job) {
    const punchBatch = isDahlePrintPreset(printPaperChoice(job));
    const profilesLabel = printProfilesLabel(job);
    const canQueueBatch = capabilities.canQueue && !punchBatch;
    const queueUnavailable = job.state === 'ready' && canQueueBatch ? printPaperUnavailable(job, station) : '';
    const companionWait = mixedPrintCompanionWait(job, station);
    const sourceBatchId = job.alternateLayoutOf?.id;
    const confirmationBatchId = job.confirmationJobId || sourceBatchId;
    const batchLink = (id, label) => <a href={standalone ? `#print-list?batch=${encodeURIComponent(id)}` : `#library/${deckId}?printBatch=${encodeURIComponent(id)}`} onClick={event => {
      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) setFocusedJobId(id);
    }}>{label} {id.slice(0, 8)}</a>;
    const tokenBatch = job.mode === 'tokens';
    const canConfirm = job.manifestSha256 && !sourceBatchId && !tokenBatch;
    const stackFronts = job.stackDownloads?.find(file => file.id === 'stack-fronts' && file.downloadUrl);
    const stackBacks = job.stackDownloads?.find(file => file.id === 'stack-backs' && file.downloadUrl);
    const hasStack = stackFronts && stackBacks;
    const downloadButton = (file, label, className = 'btn btn-secondary btn-sm') => (
      <button key={file.id} className={className} type="button" title={file.label || undefined} disabled={!!startingDownload} onClick={() => download(file, job)}>
        {startingDownload === file.downloadUrl ? 'Starting download…' : label}
      </button>
    );
    const packetDownloads = (job.artifacts || []).filter(file => file.downloadUrl).map(file =>
      downloadButton(file, `Download ${artifactName(file)} PDF${file.kind === 'dfc' ? ' · fronts + backs' : ''}`));
    return <article className="print-panel-card print-batch" key={job.id}>
      <div className="print-panel-heading"><div><h4>{job.deckName || 'Print batch'}</h4><p className="print-panel-meta">{job.totalCopies} {tokenBatch ? 'token copies' : 'cards'} · {printPaperLabel(job)}{profilesLabel && ` · ${profilesLabel}`}{(punchBatch || job.registrationMarks === false) && ` · ${printMarksLabel(job)}`} · Batch {job.id.slice(0, 8)}</p></div><span className={`print-panel-status print-batch-status print-batch-status--${job.state}`}>{STATES[job.state] || job.state}</span></div>
      {sourceBatchId && <p className="print-panel-meta">Alternate layout of {batchLink(sourceBatchId, 'source batch')}.{!tokenBatch && <> Confirm usable copies on {confirmationBatchId === sourceBatchId ? 'that batch' : batchLink(confirmationBatchId, 'original batch')}.</>}</p>}
      {job.state === 'preparing' && <p>Creating your PDFs{job.progress?.totalSheets ? ` · ${job.progress.completedSheets || 0}/${job.progress.totalSheets} sheets ready` : '…'}</p>}
      {job.state === 'ready' && !hasStack && (punchBatch
        ? <p>Download the PDFs and print at Actual Size (100%). <a href="#guide/dahle-punch">Dahle cutting guide</a></p>
        : <p>Your PDFs are ready. Download them or send this batch to the Mac.</p>)}
      {['queued', 'claimed', 'submitting', 'submitted'].includes(job.state) && <p>{companionWait ? `${companionWait}. Open ` : 'Follow this batch in '}<a href="#print-station">Printer</a>.</p>}
      {job.error && <div className="print-panel-error" role="alert">{job.error}</div>}
      {job.proxyStagingError && <p className="print-panel-error" role="alert">Pending proxy review: {job.proxyStagingError}</p>}
      <WaitingPrintPacket job={job} />
      {job.state === 'uncertain' && <p>The Mac needs to reconcile this batch with Epson’s queue. Check <a href="#print-station">Printer</a> before creating another batch.</p>}
      {job.state === 'completed' && <p>Printing finished according to the spooler. Check the sheets{!tokenBatch && <>, then confirm the usable copies{sourceBatchId && ' on the original batch'}</>}.</p>}
      {job.state === 'canceled' && job.frontsCompleted && job.backsCanceled > 0 && <p>The fronts finished, and remaining backs were canceled. This job did not print every planned face.</p>}
      {job.cancelRequested && <p>Cancellation requested. Follow any paper-clearance instructions in <a href="#print-station">Printer</a>.</p>}
      {queueUnavailable && <p className="print-panel-meta">{queueUnavailable} You can download the PDFs.</p>}
      {hasStack && <section className="print-panel-confirmation" aria-label="Numbered stack PDFs">
        <strong>Print all fronts now and the numbered backs later</strong>
        <p>Print all pages at Actual Size (100%) in the viewer’s normal order. In Epson Properties, turn <strong>Reverse Order</strong> on and <strong>2-Sided Printing</strong> off for both PDFs.</p>
        <div className="print-panel-actions">
          {downloadButton(stackFronts, `Download fronts PDF (${stackFronts.pageCount} ${stackFronts.pageCount === 1 ? 'page' : 'pages'})`, 'btn btn-primary')}
          {downloadButton(stackBacks, `Download backs PDF (${stackBacks.pageCount} ${stackBacks.pageCount === 1 ? 'page' : 'pages'})`, 'btn btn-secondary')}
        </div>
        <PrintStackGuide backSheets={stackBacks.pageCount} batchId={job.id.slice(0, 8)} portrait={isPortraitPrintPreset(printPaperChoice(job))} />
        {punchBatch && <p><a href="#guide/dahle-punch">Dahle cutting guide</a></p>}
      </section>}
      <div className="print-panel-actions">
        {job.state === 'ready' && canQueueBatch && <button className="btn btn-primary" type="button" disabled={busy || !!queueUnavailable} onClick={() => jobAction(standalone ? queueStandalonePrintJob : queuePrintJob, job)}>Send to Mac</button>}
        {!hasStack && packetDownloads}
        {job.manifestSha256 && <button className="btn btn-secondary btn-sm" type="button" disabled={busy} aria-haspopup="dialog" onClick={() => setRegeneratingJob(job)}>Regenerate with another layout</button>}
        {canConfirm && <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => recordPrintedProxies(job)}>Confirm usable copies</button>}
      </div>
      {recordError?.jobId === job.id && <p className="print-panel-error" role="alert">{recordError.message}</p>}
      {recordingJobId === job.id && <section className="mana-sync" aria-label={`Printed proxies for batch ${job.id}`}>
        <PrintQueue key={job.id} deckId={deckId} printJobId={job.id} />
        <button className="btn btn-secondary btn-sm" type="button" onClick={() => setRecordingJobId(null)}>Close proxy confirmation</button>
      </section>}
      {job.manifestSha256 && (job.comparison || (job.source && job.target)) && <PrintBatchSwaps job={job} />}
      <details className="print-batch-details"><summary>Batch details and options</summary>
        <p className="print-panel-meta">{new Date(job.createdAt).toLocaleString()} · {tokenBatch && 'Tokens only · '}{job.mode === 'adhoc' ? job.comparison?.mode === 'changes' ? 'Compared lists · changes' : 'Independent print list' : job.mode === 'changes' ? `Snapshots #${job.source?.id} → #${job.target?.id}` : `Snapshot #${job.target?.id}`} · {job.artSource === 'saved-mpc' ? job.printingOverrideCount ? 'MPC + selected Scryfall art' : 'Saved MPC artwork' : 'Scryfall artwork'}{job.printingOverrideCount ? ` · ${job.printingOverrideCount} art selections` : ''}</p>
        {canConfirm && <ProxyConfirmationStatus items={confirmationItems.filter(item => item.printJobId === job.id)} />}
        {hasStack && packetDownloads.length > 0 && <div className="print-panel-actions" role="group" aria-label="Individual PDF downloads">{packetDownloads}</div>}
        <div className="print-panel-actions">
          {canCancelReviewedPrintJob(job) && (['preparing', 'ready', 'queued'].includes(job.state) ? <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => jobAction(standalone ? cancelStandalonePrintJob : cancelPrintJob, job)}>Cancel batch</button> : <a className="btn btn-secondary btn-sm" href="#print-station">Manage cancellation in Printer</a>)}
          {job.canCancelBacks && <a className="btn btn-secondary btn-sm" href="#print-station">Manage remaining backs</a>}
          {job.manifestSha256 && <button className="btn btn-secondary btn-sm" type="button" onClick={() => downloadManifest(job)}>Download batch details</button>}
          {['ready', 'completed', 'failed', 'canceled'].includes(job.state) && job.artifacts?.length > 0 && <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => jobAction(standalone ? expireStandalonePrintArtifacts : expirePrintArtifacts, job)}>Remove PDFs</button>}
        </div>
        <p className="print-panel-meta">Ready and finished PDFs expire 24 hours after generation. Saved backs stay available until completed or canceled. The batch record keeps your list and artwork choices for regeneration.</p>
      </details>
    </article>;
  }

  const extraCardsEditor = <details className="print-add-cards">
    <summary>Add extra cards{additionalCardText ? ' · included' : ''}</summary>
    <label className="print-list-name">Extra cards<textarea aria-label="Extra cards to print" value={additionalCardText}
      maxLength={100000} rows={4} placeholder={'1 Lightning Bolt\n2 Sol Ring'} disabled={busy || creationPending}
      onFocus={() => { extraEditOnFocus.current = captureExtraEdit(); }}
      onChange={event => editExtraCards(event.target.value, event.nativeEvent.inputType)}
      onBlur={event => { reconcileExtraEdit(extraEditOnFocus.current, event.target.value); extraEditOnFocus.current = null; }} /></label>
    {standalone && additionalCardText && <button type="button" className="btn btn-secondary btn-sm" disabled={busy || creationPending} onClick={() => editExtraCards('')}>Clear extra cards</button>}
    <p className="print-panel-meta">Added only to this batch. Edit these lines to remove extra copies.{artSource === 'saved-mpc' && ' Choose Scryfall art for extras without saved MPC art. Tokens from Add tokens use their selected printing.'}</p>
  </details>;

  const options = <div className="print-choice-options">
    {!tokensOnly && <label className="print-panel-check"><input type="checkbox" checked={excludeBasicLands} disabled={busy || creationPending} onChange={e => change(setExcludeBasicLands, e.target.checked, true)} />Exclude basic lands</label>}
    <label className="print-panel-check"><input type="checkbox" checked={includeSideboard} disabled={busy || creationPending} onChange={e => change(setIncludeSideboard, e.target.checked, true)} />{tokensOnly ? 'Find tokens from sideboard cards too' : 'Include sideboard'}</label>
    {(mode === 'changes' || comparison?.mode === 'changes') && <label className="print-panel-check"><input type="checkbox" checked={replacePrintings} disabled={busy || creationPending} onChange={e => change(setReplacePrintings, e.target.checked, true)} />Replace copies when the set or printing changes</label>}
  </div>;
  function openPrepare() {
    setActiveView('prepare');
    if (!plan && !creationPending) setEditingSource(true);
  }

  return <div className="print-panel">
    <div className="print-workspace-toolbar">
      <div className="print-workspace-views" role="group" aria-label="Print workspace views">
        <button type="button" aria-pressed={activeView === 'prepare'} onClick={openPrepare}>Prepare</button>
        <button type="button" aria-pressed={activeView === 'batches'} onClick={() => setActiveView('batches')}>Batches{jobs.length ? ` (${jobs.length})` : ''}</button>
      </div>
      {standalone && <button type="button" className="btn btn-secondary btn-sm" disabled={creationPending}
        onClick={() => hasDraftToClear ? setConfirmNewList(true) : startNewList()}>Start new list</button>}
    </div>
    {confirmNewList && <ConfirmModal title="Start a new print list?" message="Clear this list, its extra cards and any previous draft? Your saved batches will still be available in Batches." confirmLabel="Start new list" onConfirm={startNewList} onCancel={() => setConfirmNewList(false)} />}

    {incomingComparison && <section className="print-panel-confirmation" aria-label="Print compared lists">
      <h3>Print the lists you compared?</h3><p>{creationPending ? 'Resolve the pending batch below first. Your compared lists will wait here.' : 'Your current draft is still here. Use the compared lists and keep this draft available to restore, or continue your current list.'}</p>
      <div className="print-panel-actions"><button type="button" className="btn btn-primary" disabled={busy || creationPending} onClick={() => switchDraft(incomingComparison, incomingComparison.id)}>Use compared lists</button><button type="button" className="btn btn-secondary" onClick={() => { setHandledComparisonId(incomingComparison.id); onComparisonConsumed?.(incomingComparison.id); }}>Keep current draft</button></div>
    </section>}
    {error && <div className="print-panel-error" role="alert">{error}</div>}
    {connectionError && <p role="status">Print status could not refresh: {connectionError}</p>}
    {notice && <p role="status">{notice}</p>}

    {creationPending && <section className="print-panel-confirmation" aria-label="Recover print batch request">
      <h3>{busy ? 'Creating your batch…' : 'Checking your batch request'}</h3>
      <p>{pendingRequest?.mode === 'adhoc' ? pendingRequest.listName.trim() || 'Print list' : `${pendingRequest.mode === 'tokens' ? 'Tokens only · ' : ''}Snapshot #${pendingRequest.targetSnapshotId ?? pendingRequest.expectedLatestSnapshotId}`} · {printPaperLabel(pendingRequest)}{pendingProfilesLabel && ` · ${pendingProfilesLabel}`}{(manualPunch || pendingRequest?.registrationMarks === false) && ` · ${printMarksLabel(pendingRequest)}`} · {pendingAction ? 'Generate and print' : 'Generate PDFs only'}.</p>
      <p>The result is not confirmed. Retry the saved request to recover the same batch without printing twice. Your card list stays locked until it is resolved.</p>
      <button className="btn btn-primary" type="button" disabled={busy} onClick={() => generate(pendingAction)}>Retry same batch request</button>
    </section>}

    <div className="print-prepare-view" hidden={activeView !== 'prepare'}>
    {!!activity.activeCount && <div className="print-active-summary"><span>{activity.activeCount} active {activity.activeCount === 1 ? 'batch' : 'batches'} · {STATES[activeJob.state] || activeJob.state}</span><button type="button" className="print-text-button" onClick={() => setActiveView('batches')}>View batches</button></div>}
    {savedFoilProfile && (editingSource || foilProfileUnavailable) && <DraftProfileNotice setting="Artwork color" label={foilProfileLabel(savedFoilProfile)}
      unavailable={foilProfileUnavailable} checking={!serverCapabilities} resetLabel="Use Standard color" disabled={busy} onReset={() => change(setFoilProfile, undefined, true)} />}
    {savedTextProfile && (editingSource || textProfileUnavailable) && <DraftProfileNotice setting="Small white text" label={textProfileLabel(savedTextProfile)}
      unavailable={textProfileUnavailable} checking={!serverCapabilities} resetLabel="Use Standard text" disabled={busy} onReset={() => change(setTextProfile, undefined, true)} />}
    <PrintPaperProof userId={user.id} selectedPaper={selectedPaper} selectedMarks={selectedRegistrationMarks} selectedDahleCutGuides={selectedDahleCutGuides} generator={generator} />
    {editingSource && !creationPending && <form className="print-panel-card print-source" onSubmit={preview}>
      <h3>Choose cards</h3>
      {standalone ? <fieldset className="print-list-inputs" disabled={busy || creationPending}>
        {comparison && <div className="print-comparison-source"><span className="print-panel-status">From Compare</span><p>Your before and after lists are copied here. Your comparison stays unchanged.</p><label className="print-list-name">What to print<select value={comparison.mode} onChange={event => change(setComparison, { ...comparison, mode: event.target.value })}><option value="changes">Added or increased cards</option><option value="full">Whole after list</option></select></label><details><summary>View before list</summary><textarea aria-label="Before list for printing" value={comparison.beforeText} readOnly rows={5} /></details></div>}
        <label className="print-list-name">List name <span className="print-panel-meta">Optional · helps identify this batch at the printer</span><input type="text" value={listName} maxLength={120} placeholder="For example, Jin Sakai" onChange={event => change(setListName, event.target.value, true)} /></label>
        {!comparison && <p className="print-comparison-scope"><strong>Printing the whole list.</strong> Your basic-land and selection options apply below.</p>}
        <DeckInput label={comparison ? 'After list' : 'Cards to print'} value={cardText} onChange={replaceSourceText} onApplyImport={applySourceImport} importUndoRevision={sourceUndoRevision} />
        <p className="print-panel-meta">Paste cards, use a file or import a deck URL. Up to 250 copies. Leaving this Print page clears the unfinished list and its extra cards.</p>
        {cardText.length > 100000 && <p role="alert">This list is too large. Use at most 100,000 characters.</p>}
      </fieldset> : <div className="print-panel-fields">
        <label>What to print<select value={mode} disabled={busy} onChange={e => choosePrintScope(e.target.value)}><option value="full">Whole snapshot</option><option value="changes">Changes between snapshots</option><option value="tokens">Tokens only</option></select></label>
        <label>Target version<select value={target} disabled={busy} onChange={e => change(setTarget, e.target.value)}><option value="latest">Latest snapshot</option>{snapshots.map(s => <option key={s.id} value={s.id}>{snapshotLabel(s)}</option>)}</select></label>
        {mode === 'changes' && <label>Compare from<select value={baseline} disabled={busy} onChange={e => change(setBaseline, e.target.value)} required><option value="">Choose an earlier version</option>{snapshots.map(s => <option key={s.id} value={s.id}>{snapshotLabel(s)}{s.id === deck.paper_snapshot_id ? ' · Paper deck' : ''}</option>)}</select></label>}
        {!tokensOnly && <label>Artwork<select value={artSource} disabled={busy} onChange={e => change(setArtSource, e.target.value, true)}><option value="scryfall">Scryfall — snapshot printings</option><option value="saved-mpc">Saved MPC artwork</option></select></label>}
      </div>}
      {options}
      {!tokensOnly && (standalone || additionalCardText) && extraCardsEditor}
      <button className={`btn ${tokensOnly ? 'btn-primary' : 'btn-secondary btn-sm'}`} type="button" disabled={busy || creationPending || (tokensOnly && !targetId)} onClick={openTokens}>{tokensOnly ? 'Choose tokens' : 'Add tokens'}</button>
      {!tokensOnly && artSource === 'saved-mpc' && <p className="print-panel-meta">Every face needs saved MPC art. Missing choices stop the batch.</p>}
      <div className="print-panel-actions">{(!tokensOnly || tokenDraft.text) && <button className={`btn ${tokensOnly ? 'btn-secondary' : 'btn-primary'}`} type="submit" disabled={busy || profileUnavailable || (standalone ? !cardText.trim() || cardText.length > 100000 : !snapshots.length) || (mode === 'changes' && !baseline)}>{busy ? 'Checking artwork…' : 'Review print list'}</button>}{plan && <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => setEditingSource(false)}>Back to review</button>}</div>
      {standalone && previousDraft && <details><summary>Previous draft</summary><p>{previousDraft.listName || 'Unnamed print list'} is available while this Print page is open.</p><button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => switchDraft(previousDraft)}>Restore previous draft</button></details>}
    </form>}

    {plan && !editingSource && <section className="print-panel-card print-review-step" aria-label="Print list review">
      <div className="print-panel-heading"><div><h3>{tokensOnly ? 'Review your tokens' : 'Review your cards'}</h3><p className="print-panel-meta">{standalone ? plan.list?.name || plan.deckName : plan.source ? `Snapshots #${plan.source.id} → #${plan.target.id}` : `Snapshot #${plan.target.id}`}{plan.comparison ? plan.comparison.mode === 'changes' ? ' · Added or increased cards' : ' · Whole after list' : standalone ? ' · Whole list' : ''}</p></div><button type="button" className="btn btn-secondary btn-sm" disabled={busy || creationPending} onClick={() => setEditingSource(true)}>Edit source list</button></div>
      {plan.comparison?.mode === 'changes' && <p className="print-comparison-scope"><strong>Printing changes only.</strong> Copies already in the before list are left out. To print the whole deck, use Edit source list and choose Whole after list.</p>}
      <div className="print-copy-breakdown" aria-label="Print copy breakdown">
        <span>{copyCounts.sourceCopies} {standalone ? plan.comparison ? 'copies in after list' : 'copies in source' : 'suggested copies'}</span>
        {copyCounts.unchangedCopies > 0 && <span>− {copyCounts.unchangedCopies} already in before list</span>}
        {copyCounts.extraCopies > 0 && <span>+ {copyCounts.extraCopies} extras</span>}
        {copyCounts.removedCopies > 0 && <span>− {copyCounts.removedCopies} removed</span>}
        {copyCounts.basicCopies > 0 && <span>− {copyCounts.basicCopies} basic lands</span>}
        <strong>= {copyCounts.totalCopies} to print</strong>
      </div>
      {needsReview && <div className="print-panel-confirmation print-review-dirty" role="status">
        <strong>{stagedArt.length ? `${stagedArt.length} artwork ${stagedArt.length === 1 ? 'choice' : 'choices'} staged` : 'Changes need a fresh review.'}</strong>
        <p>{latestTargetChanged ? 'A newer deck snapshot is available. Review its printings before generating.' : !tokensOnly && deckArtConflict ? 'Review the latest deck to check your staged choices.'
          : deckArtChoices.length ? 'Review updated list saves your staged deck choices together and refreshes this batch.'
          : 'Use Review updated list to see the latest artwork and counts.'}</p>
        {!!unavailableArtChoices.length && <p>Artwork choices are unavailable for {unavailableArtChoices.map(choice => choice.displayName).join(', ')}. <button type="button" className="print-text-button" disabled={busy || creationPending} onClick={() => change(setPendingArt, pendingArt.filter(choice => !choice.unavailable), true)}>Discard unavailable choices</button></p>}
      </div>}
      <button className="btn btn-secondary btn-sm" type="button" disabled={busy || creationPending} onClick={openTokens}>{tokensOnly ? 'Change tokens' : 'Add tokens'}</button>
      {(!tokensOnly || visibleRemovedCards.length > 0) && <details className="print-review-edit"><summary>Edit selection{!tokensOnly && additionalCardText ? ' · extras added' : ''}{visibleRemovedCards.length ? ` · ${visibleRemovedCards.length} removed` : ''}</summary><div className="print-review-tools">{!tokensOnly && <>{extraCardsEditor}
        <details><summary>Selection options{excludeBasicLands ? ' · basics excluded' : ''}{includeSideboard ? ' · sideboard included' : ''}</summary>{options}</details></>}
        {visibleRemovedCards.length > 0 && <details className="print-list-removed"><summary>Removed cards ({visibleRemovedCards.length})</summary><ul>{visibleRemovedCards.map(card => <li key={card.key}><span>{card.quantity}× {card.name}</span><button type="button" className="btn btn-secondary btn-sm" disabled={busy || creationPending} onClick={() => restoreCard(card.key)}>Include again</button></li>)}</ul></details>}
      </div></details>}
      {!!plan.excludedBasicLands?.length && <details className="print-skipped-basics"><summary>{copyCounts.basicCopies} basic-land copies skipped</summary><ul>{plan.excludedBasicLands.map((card, index) => <li key={`${card.selectionKey}:${index}`}>{card.quantity}× {card.displayName}</li>)}</ul><p className="print-panel-meta">To include these copies, open Edit selection → Selection options and clear Exclude basic lands.</p></details>}
      {plan.totalCopies > 0 && <PrintListReview key={plan.planHash} plan={plan} onRemove={removeCard} excludedCards={tokensOnly ? tokenDraft.excludedCards : excludedCards} disabled={busy || creationPending || newDeckVersionNeedsReview} shoppingDisabled={needsReview} printingOverrides={tokensOnly ? tokenDraft.printingOverrides : printingOverrides} pendingArt={stagedArt} onPickArt={tokensOnly ? undefined : setSelectedArtCard} onResetArt={tokensOnly ? undefined : resetArt}
        cardText={canChooseCardText && plan.resolvedCards ? { byCard: textByCard, available: availableTextProfiles, onChange: chooseCardText } : undefined} />}
      {textSaveError && <p className="print-panel-error" role="alert">{textSaveError}</p>}
      {plan.missingArtwork?.length > 0 && <div className="print-panel-error" role="alert">Choose artwork for:{'\n'}{plan.missingArtwork.map(card => `${card.quantity}× ${card.displayName} (${card.face})`).join('\n')}</div>}
      {plan.totalCopies === 0 && <p>{tokensOnly ? 'No tokens remain. Change tokens or restore a removed printing.' : 'No copies remain. Restore removed cards, add extras or change the selection options.'}</p>}
      {summary?.doubleFaced > 0 && (manualPunch
        ? <p className="print-dfc-note">Let the numbered fronts dry, then turn them together along the long edge to print the matching backs. Finish both sides before trimming.</p>
        : doubleFacedFirst
        ? <p className="print-dfc-note">Sheets with double-sided cards print first. {summary.ordinary > 0 && 'Single-sided cards fill any open slots on those sheets. '}If you send this batch to the Mac, set sheets marked <strong>REFEED FOR BACK</strong> aside to dry and choose their matching backs in <a href="#print-station">Printer</a>.</p>
        : <p className="print-dfc-note">{summary.doubleFaced} double-sided {summary.doubleFaced === 1 ? 'card' : 'cards'} will use {summary.packets} labeled {summary.packets === 1 ? 'sheet' : 'sheets'}. If you send this batch to the Mac, companion 2.55.0 or newer prints all fronts first and saves their backs in <a href="#print-station">Printer</a>. Older companions keep their original front/back sequence.</p>)}
      {summary?.packets > 0 && (selectedPaper === 'letter' || isPortraitPrintPreset(selectedPaper)) && <details className="print-review-edit"><summary>How to print the numbered fronts and backs PDFs</summary>
        <p>Print each PDF as one single-sided job at Actual Size (100%). Keep normal page order in the viewer and enable Reverse Order in Epson Properties for both jobs.</p>
        <PrintStackGuide backSheets={summary.packets} portrait={isPortraitPrintPreset(selectedPaper)} />
      </details>}
      {station?.online && stationPaperChoice(station) === selectedPaper && station.duplexVerified === false && summary?.doubleFaced > 0 && <p className="print-panel-meta">Double-sided alignment for {paperPreset.label} is still unverified. Check <a href="#print-station">Printer</a> before continuing.</p>}
      <div className="print-paper-controls">
        {(availablePaper.length > 1 || showPendingPaper) && <>
          <label className="print-list-name">Paper and layout<select value={selectedPaper} disabled={busy || creationPending} onChange={event => change(setPaperOverride, event.target.value, true)}>
            {showPendingPaper && <option value={selectedPaper}>{paperPreset.optionLabel || paperPreset.label}</option>}
            {availablePaper.map(choice => <option key={choice} value={choice}>{PRINT_PAPER[choice].optionLabel || PRINT_PAPER[choice].label}</option>)}
          </select></label>
          <button type="button" className="btn btn-secondary" disabled={busy || creationPending || selectedPaper === defaultPaper} onClick={savePaperDefault}>Save as default</button>
          <span className="print-panel-meta">Browser default: {PRINT_PAPER[defaultPaper].label}</span>
        </>}
        {manualPunch && (availableFoilProfiles.length > 0 || selectedFoilProfile) &&
          <PrintFoilProfileSelect available={availableFoilProfiles} value={selectedFoilProfile} disabled={busy || creationPending}
            onChange={value => change(setFoilProfile, value, true)} />}
        {manualPunch && (availableTextProfiles.length > 0 || selectedTextProfile) &&
          <PrintTextProfileSelect available={availableTextProfiles} value={selectedTextProfile} disabled={busy || creationPending}
            standardLabel={capabilities.textChoices === true ? 'Chosen cards only' : undefined}
            onChange={value => change(setTextProfile, value, true)} />}
        {manualPunch
          ? <label className="print-panel-check"><input type="checkbox" checked={selectedDahleCutGuides} disabled={busy || creationPending} onChange={event => change(setDahleCutGuides, event.target.checked, true)} />Include strip cut lines and R3 corner guides</label>
          : <label className="print-panel-check"><input type="checkbox" checked={selectedRegistrationMarks} disabled={busy || creationPending} onChange={event => setRegistrationMarks(event.target.checked)} />Include Cameo registration marks</label>}
      </div>
      {punchLayout && !creationPending && <p className="print-panel-meta">63 × 88 mm finished cards · {punchLayout.bleedMm} mm bleed per edge · {punchLayout.stripSize} row strips. Print the PDFs at 100% and proof one sheet with your punch.{selectedFoilProfile && ' Check the adjusted front colors on that sheet.'}{(selectedTextProfile || selectedTextChoices.length > 0) && ' Check the small white text on that sheet. Saved MPC artwork is not changed.'} <a href="#guide/dahle-punch">Dahle cutting guide</a></p>}
      {selectedPaper === CROWNED_A4_PORTRAIT_SIX_PRESET && <p className="print-panel-meta">Prints six cards in the top two rows, leaving the bottom row free of cards.{selectedRegistrationMarks && <> Get the matching Silhouette Studio cut paths in the <a href="#guide/printing">printing guide</a>.</>}</p>}
      {isCrownedPrintPreset(selectedPaper) && <p className="print-panel-meta">Feed Crowned 313 gsm stock through the Epson Rear Paper Feeder at 100% with Thick Paper and Envelopes enabled. Let the finished sheets cure overnight before cutting or sleeving.</p>}
      {paperUnavailable && <p className="print-panel-meta">{paperUnavailable} You can still generate PDFs.</p>}
      <div className="print-review-footer"><div><strong>
        {plan.totalCopies} {plan.totalCopies === 1 ? 'copy' : 'copies'}
        {summary?.ordinarySheets > 0 && ` · ${summary.ordinarySheets} ${doubleFacedFirst ? 'front-only' : 'single-sided'} ${summary.ordinarySheets === 1 ? 'sheet' : 'sheets'}`}
        {summary?.packets > 0 && (doubleFacedFirst
          ? ` · ${summary.packets} ${summary.packets === 1 ? 'sheet' : 'sheets'} to flip`
          : ` · ${summary.packets} double-sided ${summary.packets === 1 ? 'sheet' : 'sheets'}`)}
      </strong><span>{reviewedPaper.label}{reviewedProfilesLabel && ` · ${reviewedProfilesLabel}`} · {reviewedPaper.punchLayout ? printMarksLabel(plan) : selectedRegistrationMarks ? `${reviewedPaper.templateVersion || reviewedPaper.template} cut template` : 'No registration marks'}</span></div><div className="print-panel-actions">
        {needsReview ? <button type="button" className="btn btn-primary" disabled={busy || creationPending || profileUnavailable} onClick={preview}>{busy ? 'Checking artwork…' : !tokensOnly && deckArtConflict ? 'Review latest deck' : 'Review updated list'}</button> : <><button className={`btn ${canQueueSelectedPaper && !paperUnavailable ? 'btn-secondary' : 'btn-primary'}`} disabled={busy || profileUnavailable || !generator?.available || !printReviewReady(plan) || pendingAction === true} onClick={() => generate(false)} type="button">Generate PDFs</button>{canQueueSelectedPaper && <button className="btn btn-primary" disabled={busy || profileUnavailable || !!paperUnavailable || !generator?.available || !printReviewReady(plan) || pendingAction === false} onClick={() => generate(true)} type="button">Generate & print</button>}</>}
      </div></div>
    </section>}

    </div>
    <section className="print-batches-view" hidden={activeView !== 'batches'} aria-label={standalone ? 'Print-list batches' : 'This deck’s batches'}>
      <p className="print-panel-meta"><a href="#print-station">View all batches at the Printer</a></p>
      <div className="print-panel-heading"><div><h3>{standalone ? 'Print-list batches' : 'This deck’s batches'}</h3><p className="print-panel-meta">{standalone ? 'Batches created from card lists here. Deck batches remain in each deck’s Print tab.' : 'PDFs, printer progress and usable-copy confirmations for this deck.'}</p></div><button className="btn btn-secondary btn-sm" type="button" disabled={busy || creationPending} onClick={openPrepare}>{plan ? 'Return to review' : standalone && hasListContent ? 'Resume current list' : 'Prepare another batch'}</button></div>
      <button className="btn btn-secondary btn-sm" type="button" onClick={() => setRefreshRevision(value => value + 1)}>Refresh batches</button>
      {historyError && <p role="status">Batch history could not refresh: {historyError}</p>}
      {confirmationError && <p role="status">ManaSync confirmation records could not refresh: {confirmationError}</p>}
      {prominentJob && <section className="print-panel-jobs" aria-label="Current print batch">{renderJob(prominentJob)}</section>}
      {!!historyJobs.length && <details className="print-history" open={!prominentJob || undefined}><summary>Other print batches ({historyJobs.length})</summary><div className="print-panel-jobs">{historyJobs.map(renderJob)}</div></details>}
      {!jobs.length && (historyLoaded ? <p>No batches yet. Prepare a list and review its artwork to get started.</p> : !historyError && <p role="status">Loading print batches…</p>)}
    </section>

    <details className="print-help" aria-label="PDF generator status"><summary>{generator?.available ? 'PDF setup' : generator?.updating ? 'Preparing the PDF generator…' : 'PDF generator unavailable'}</summary>
      <p>{generator?.available ? punchLayout ? `Dahle 550 strip cuts · ${punchLayout.bleedMm} mm output bleed · ${paperPreset.cardsPerSheet} cards per sheet.` : `Silhouette Card Maker ${generator.revision?.slice(0, 8)} · ${paperPreset.template} · 600 PPI · 1 mm crop · ${paperPreset.cardsPerSheet} cards per sheet.` : 'CLC needs a working Silhouette Card Maker installation. Check the server setup or restart to retry the update.'}</p>
      {generator?.fallbackReason && <p>{generator.fallbackReason}</p>}
      <p>{manualPunch ? 'Open an artwork thumbnail to enlarge it. Use the exported PDF to check the actual printed layout.' : 'Open an artwork thumbnail to enlarge it. The PDF applies the household crop. For batches sent to the Mac, manage their back passes in Printer.'}</p>

      {!capabilities.stationConfigured && <p>PDF downloads work without a printer. Configure the Mac companion to enable the household queue.</p>}
      {capabilities.stationConfigured && !capabilities.canQueue && <p>Your administrator can enable household queue access. You can still download PDFs.</p>}
      <a href="#print-station">Open Printer</a>
    </details>
    {selectedArtCard && <PrintArtPicker card={selectedArtCard} currentScryfallId={selectedArtChoice?.scryfallId || reviewedArtChoice(printingOverrides, selectedArtCard)?.scryfallId || (selectedArtCard.artSource === 'scryfall' ? selectedArtCard.scryfallId : null)} stagedSaveToDeck={selectedArtChoice?.saveToDeck} onChoose={pickArt} onClose={() => setSelectedArtCard(null)} canSaveToDeck={canSaveArtToDeck} disabled={busy || creationPending || newDeckVersionNeedsReview} />}
    {tokenPicker && <PrintTokenPicker source={tokenPicker.source} tokensOnly={tokensOnly}
      initialSelections={tokensOnly ? tokenDraft.selections?.filter(({ token }) => !tokenDraft.excludedCards.includes(printCardKey(token))) : undefined}
      initialDoubleSided={tokensOnly ? tokenDraft.doubleSided : undefined} initialPairEdits={tokensOnly ? tokenDraft.pairEdits : undefined}
      initialPairCandidates={tokensOnly ? tokenDraft.pairCandidates : undefined} onAdd={includeTokens} onClose={() => setTokenPicker(null)} />}
    {regeneratingJob && <PrintRegenerationDialog job={regeneratingJob} deckId={deckId} availablePaper={availablePaper} availableFoilProfiles={availableFoilProfiles} availableTextProfiles={availableTextProfiles} onClose={() => setRegeneratingJob(null)} onCreated={showRegeneratedJob} />}
  </div>;
}
