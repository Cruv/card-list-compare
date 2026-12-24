import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { PrintGeneratorRuntime, runPrintCommand } from './printGeneratorRuntime.js';
import { createPrintProofs } from './printProof.js';
import { DOUBLE_FACED_FIRST } from './printWorkflow.js';
import { PRINT_PRESETS as PAPER_PRESETS, CROWNED_LANDSCAPE_PRESET, CROWNED_PORTRAIT_SIX_PRESET, DAHLE_A4_PRESET, DAHLE_LETTER_PRESET, cardFaceTextProfiles, dahleGuideOptions, foilProfileOptions, isDahlePrintPreset, supportsStackDownloads, textProfileOptions } from './printPaper.js';
import crownedPortraitGeometry from './crownedPortraitGeometry.json' with { type: 'json' };
import dahleA4PunchGeometry from './dahleA4PunchGeometry.json' with { type: 'json' };

export const MAX_PRINT_COPIES = 250;
export const PRINT_RECIPE = Object.freeze({
  id: 'household-letter-v6', template: 'letter-standard-v6', cardSize: 'standard', paperSize: 'letter',
  ppi: 600, quality: 100, crop: '1mm', registration: 3, skip: Object.freeze([4]),
  cardsPerSheet: 7, pageWidthPoints: 792, pageHeightPoints: 612,
  colorSpace: 'DeviceRGB', embeddedIcc: false, colorNormalized: false,
});
export const PRINT_RECIPES = Object.freeze({
  letter: PRINT_RECIPE,
  a4: Object.freeze({
    ...PRINT_RECIPE, id: 'household-a4-v5', template: 'a4-standard-v5', paperSize: 'a4',
    // Upstream's 600 PPI registration canvas uses integer raster dimensions.
    pageWidthPoints: 841.68, pageHeightPoints: 595.2,
  }),
});
export const CROWNED_A4_RECIPE = Object.freeze({
  ...PRINT_RECIPES.a4, id: 'household-crowned-a4-v2', template: 'a4-standard-borderless-v2',
  printPreset: 'crowned-a4', orientation: 'portrait', skip: Object.freeze([]), cardsPerSheet: 9,
  pageWidthPoints: 595.2, pageHeightPoints: 841.68,
});
export const CROWNED_A4_LANDSCAPE_RECIPE = Object.freeze({
  ...PRINT_RECIPES.a4, id: PAPER_PRESETS[CROWNED_LANDSCAPE_PRESET].recipeId,
  printPreset: CROWNED_LANDSCAPE_PRESET, orientation: 'landscape', skip: Object.freeze([]),
  cardsPerSheet: PAPER_PRESETS[CROWNED_LANDSCAPE_PRESET].cardsPerSheet,
});
const portraitSlots = crownedPortraitGeometry.cardPixels.x.length * crownedPortraitGeometry.cardPixels.y.length;
const portraitSixCapacity = PAPER_PRESETS[CROWNED_PORTRAIT_SIX_PRESET].cardsPerSheet;
export const CROWNED_A4_PORTRAIT_SIX_RECIPE = Object.freeze({
  ...CROWNED_A4_RECIPE, id: PAPER_PRESETS[CROWNED_PORTRAIT_SIX_PRESET].recipeId,
  template: 'a4-standard-crowned-portrait-six-v1', printPreset: CROWNED_PORTRAIT_SIX_PRESET,
  cardsPerSheet: portraitSixCapacity,
  skip: Object.freeze(Array.from({ length: portraitSlots - portraitSixCapacity }, (_, index) => portraitSixCapacity + index)),
});
export const DAHLE_A4_RECIPE = Object.freeze({
  id: PAPER_PRESETS[DAHLE_A4_PRESET].recipeId, template: DAHLE_A4_PRESET, cardSize: 'standard', paperSize: 'a4',
  printPreset: DAHLE_A4_PRESET, orientation: 'portrait', skip: Object.freeze([]),
  cardsPerSheet: dahleA4PunchGeometry.columns * dahleA4PunchGeometry.rows,
  cardWidthMm: dahleA4PunchGeometry.trim[0], cardHeightMm: dahleA4PunchGeometry.trim[1],
  bleedMm: dahleA4PunchGeometry.bleed, registration: 0,
  pageWidthPoints: dahleA4PunchGeometry.page[0] * 72 / 25.4, pageHeightPoints: dahleA4PunchGeometry.page[1] * 72 / 25.4,
  colorSpace: 'DeviceRGB', embeddedIcc: false, colorNormalized: false,
});
export const DAHLE_LETTER_RECIPE = Object.freeze({
  ...DAHLE_A4_RECIPE, id: PAPER_PRESETS[DAHLE_LETTER_PRESET].recipeId, template: DAHLE_LETTER_PRESET,
  paperSize: 'letter', printPreset: DAHLE_LETTER_PRESET,
  pageWidthPoints: dahleA4PunchGeometry.letterPage[0] * 72 / 25.4,
  pageHeightPoints: dahleA4PunchGeometry.letterPage[1] * 72 / 25.4,
});
const PRINT_PRESETS = Object.freeze({
  [CROWNED_A4_RECIPE.printPreset]: CROWNED_A4_RECIPE,
  [CROWNED_A4_LANDSCAPE_RECIPE.printPreset]: CROWNED_A4_LANDSCAPE_RECIPE,
  [CROWNED_A4_PORTRAIT_SIX_RECIPE.printPreset]: CROWNED_A4_PORTRAIT_SIX_RECIPE,
  [DAHLE_A4_PRESET]: DAHLE_A4_RECIPE,
  [DAHLE_LETTER_PRESET]: DAHLE_LETTER_RECIPE,
});
const MAX_PDF_BYTES = 1024 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 2 * MAX_PDF_BYTES;
const TOO_LARGE = 'The PDFs are too large for one batch. Split it into smaller batches.';
const DEFAULT_DATA = process.env.DB_PATH ? path.dirname(path.resolve(process.env.DB_PATH))
  : fileURLToPath(new URL('../data', import.meta.url));

// PDF standard fonts have predictable metrics on every print host. Keep the
// printed form explicit when a name contains glyphs this small margin cannot
// represent; the immutable job/packet identifier always remains unchanged.
export function printPageIdentification({ requesterName = 'Unknown requester', batchName = 'Print list' } = {}) {
  const printable = (value, limit, fallback) => {
    if (typeof value !== 'string' || value.length > 4096) throw new Error('Printed identification must contain bounded text');
    const text = value.normalize('NFKD').replace(/\p{M}/gu, '')
      .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015\u2212]/g, '-')
      .replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').replace(/[^\x20-\x7e]/gu, '?').trim() || fallback;
    return text.length > limit ? `${text.slice(0, limit - 3).trimEnd()}...` : text;
  };
  return { version: 1, requesterName: printable(requesterName, 48, 'Unknown requester'),
    batchName: printable(batchName, 96, 'Print list') };
}

export function planPrintSheets(cards, recipe = PRINT_RECIPE, sheetPacking) {
  if (!Array.isArray(cards) || !cards.length || cards.length > MAX_PRINT_COPIES) {
    throw new Error(`PDF generation requires 1–${MAX_PRINT_COPIES} physical card copies`);
  }
  if (sheetPacking !== undefined && sheetPacking !== DOUBLE_FACED_FIRST) {
    throw new Error('Unsupported print sheet packing');
  }
  const ids = new Set();
  for (const card of cards) {
    if (!card || typeof card.id !== 'string' || !card.id || card.id.length > 200 || ids.has(card.id)) throw new Error('Each physical copy must have a unique ID');
    if (!path.isAbsolute(card.frontPath || '') || (card.backPath != null && !path.isAbsolute(card.backPath))) throw new Error(`Copy ${card.id} requires absolute staged image paths`);
    ids.add(card.id);
  }
  const ordinary = cards.filter(card => !card.backPath);
  const doubleFaced = cards.filter(card => card.backPath);
  const { cardsPerSheet, skip } = recipe;
  const usableSlots = Array.from({ length: cardsPerSheet + skip.length }, (_, index) => index)
    .filter(index => !skip.includes(index));
  const packetCount = Math.ceil(doubleFaced.length / cardsPerSheet);
  const mixed = sheetPacking === DOUBLE_FACED_FIRST;
  const fillerCount = mixed ? packetCount * cardsPerSheet - doubleFaced.length : 0;
  const ordinaryGroups = ordinary.length > fillerCount
    ? [{ id: 'fronts', kind: 'ordinary', cards: ordinary.slice(fillerCount) }] : [];
  const packets = Array.from({ length: packetCount }, (_, index) => {
    const faces = doubleFaced.slice(index * cardsPerSheet, (index + 1) * cardsPerSheet);
    // Silhouette Card Maker places singles before double-faced cards on the same sheet.
    const fillers = index === packetCount - 1 ? ordinary.slice(0, fillerCount) : [];
    return {
      id: `double-faced-${String(index + 1).padStart(3, '0')}`, kind: 'dfc',
      cards: [...fillers, ...faces], packetIndex: index + 1, packetCount,
      ...(mixed ? { doubleFacedCardCount: faces.length } : {}),
    };
  });
  const groups = mixed ? [...packets, ...ordinaryGroups] : [...ordinaryGroups, ...packets];
  return groups.map(group => ({
    ...group,
    chunks: Array.from({ length: Math.ceil(group.cards.length / cardsPerSheet) },
      (_, index) => group.cards.slice(index * cardsPerSheet, (index + 1) * cardsPerSheet)),
    slotMap: group.cards.map((card, i) => ({
      cardId: card.id, sheet: Math.floor(i / cardsPerSheet) + 1, slot: usableSlots[i % cardsPerSheet],
      frontPage: Math.floor(i / cardsPerSheet) * (group.kind === 'dfc' ? 2 : 1) + 1,
      ...(card.backPath ? { backPage: Math.floor(i / cardsPerSheet) * 2 + 2 } : {}),
    })),
  }));
}

export function createPrintGenerator(options = {}) {
  const runtime = options.runtime || new PrintGeneratorRuntime({ dataDir: DEFAULT_DATA, ...options });
  const run = options.run || runPrintCommand;
  const proofs = createPrintProofs(runtime, run, { ...PRINT_RECIPES, ...PRINT_PRESETS });
  let generating = false;
  return {
    initialize: () => runtime.initialize(), refresh: () => runtime.refresh(), getStatus: () => runtime.getStatus(),
    prune: options => runtime.prune(options),
    describeProof: proofs.describe,
    downloadProof(paper, marks, key, alignmentMarks, cutGuides) {
      if (generating) throw Object.assign(new Error('The PDF generator is preparing a batch. Try the proof again shortly.'), { status: 429 });
      return proofs.download(paper, marks, key, alignmentMarks, cutGuides);
    },
    async generate({ cards, outputDir, signal, onProgress = () => {}, maxOutputBytes = MAX_OUTPUT_BYTES,
      batchLabel = 'CLC', requesterName, batchName, paperSize = 'letter', printPreset, sheetPacking, registrationMarks = true,
      dahleAlignmentMarks, dahleCutGuides, foilProfile, textProfile }) {
      if (typeof registrationMarks !== 'boolean') throw new Error('registrationMarks must be true or false');
      if (typeof paperSize !== 'string' || !Object.hasOwn(PRINT_RECIPES, paperSize)) {
        throw new Error('Paper size must be Letter or A4');
      }
      if (printPreset !== undefined && (typeof printPreset !== 'string' || !Object.hasOwn(PRINT_PRESETS, printPreset) || PRINT_PRESETS[printPreset].paperSize !== paperSize)) {
        throw new Error('A supported print preset is required for this paper size');
      }
      const recipe = printPreset ? PRINT_PRESETS[printPreset] : PRINT_RECIPES[paperSize];
      const includeMarks = !isDahlePrintPreset(printPreset) && registrationMarks;
      const guides = dahleGuideOptions(printPreset, { dahleAlignmentMarks, dahleCutGuides });
      const color = foilProfileOptions(printPreset, { foilProfile });
      const text = textProfileOptions(printPreset, { textProfile });
      const paper = { paperSize, ...(printPreset ? { printPreset } : {}) };
      const plan = planPrintSheets(cards, recipe, sheetPacking);
      const cardTextProfiles = cardFaceTextProfiles(cards);
      for (const faceProfile of Object.values(cardTextProfiles).flatMap(Object.values)) {
        textProfileOptions(printPreset, { textProfile: faceProfile });
        if (textProfile !== undefined) throw new Error('Choose small white text for every card or for individual cards');
      }
      const packets = plan.filter(group => group.kind === 'dfc');
      const stackIds = supportsStackDownloads(paperSize, printPreset) && packets.length ? ['stack-fronts', 'stack-backs'] : [];
      const identification = printPageIdentification({ requesterName, batchName });
      if (!path.isAbsolute(outputDir || '')) throw new Error('PDF output directory must be absolute');
      if (typeof batchLabel !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,23}$/.test(batchLabel)) {
        throw new Error('Batch label must contain 1–24 printable letters, numbers, spaces, hyphens or underscores');
      }
      if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0 || maxOutputBytes > MAX_OUTPUT_BYTES) {
        throw new Error('PDF output budget must be a positive integer no larger than 2 GiB');
      }
      if (generating) throw new Error('The PDF generator is busy');
      const captured = runtime.capture();
      generating = true;
      const working = path.join(outputDir, `.preparing-${randomUUID()}`);
      const artifacts = [], images = [], slots = [], stackDownloads = [];
      const published = [];
      try {
        await proofs.waitForPending();
        const startedAt = new Date();
        const month = String(startedAt.getMonth() + 1).padStart(2, '0');
        const day = String(startedAt.getDate()).padStart(2, '0');
        const printedIdentification = { ...identification, generatedDate: `${startedAt.getFullYear()}-${month}-${day}` };
        await fs.mkdir(working, { recursive: true });
        // Never replace completed artifacts during an accidental duplicate invocation.
        for (const id of [...plan.map(group => group.id), ...stackIds]) {
          try { await fs.access(path.join(outputDir, `${id}.pdf`)); }
          catch (error) { if (error.code === 'ENOENT') continue; throw error; }
          throw new Error('PDF output already exists; create a new job for a reprint');
        }
        let completedSheets = 0;
        let completedBytes = 0;
        const totalSheets = plan.reduce((sum, group) => sum + group.chunks.length, 0);
        const python = path.join(captured.directory, 'venv/bin/python');
        const execute = args => run(python, [path.join(captured.directory, 'adapter.py'), ...args], {
          signal, timeout: 120_000, env: { MPLCONFIGDIR: path.join(working, 'matplotlib') },
        });
        async function completedPdf(id) {
          const filename = path.join(working, `${id}.pdf`);
          const size = (await fs.stat(filename)).size;
          if (!size) throw new Error('Generated PDF is empty');
          if (size > MAX_PDF_BYTES || completedBytes + size > maxOutputBytes) throw new Error(TOO_LARGE);
          completedBytes += size;
          const hash = createHash('sha256');
          for await (const buffer of createReadStream(filename, { signal })) hash.update(buffer);
          return { id, path: path.join(outputDir, `${id}.pdf`), sha256: hash.digest('hex'), size };
        }
        for (const group of plan) {
          const label = group.kind === 'dfc'
            ? `${batchLabel} DFC ${group.packetIndex}/${group.packetCount}` : `${batchLabel} fronts`;
          const parts = [];
          const pageLabels = [];
          let partBytes = 0;
          for (const [index, chunk] of group.chunks.entries()) {
            if (signal?.aborted) throw signal.reason || new Error('PDF generation canceled');
            const chunkDirectory = path.join(working, `${group.id}-${index + 1}`);
            await fs.mkdir(chunkDirectory);
            const input = path.join(chunkDirectory, 'input.json');
            const sheetLabel = group.kind === 'dfc' ? label : `${label} ${index + 1}/${group.chunks.length}`;
            const chunkLabels = [{ page: 1, phase: 'fronts', label: sheetLabel },
              ...(group.kind === 'dfc' ? [{ page: 2, phase: 'backs', label: sheetLabel }] : [])];
            pageLabels.push(...chunkLabels.map(item => ({ ...item, page: pageLabels.length + item.page })));
            await fs.writeFile(input, JSON.stringify({ cards: chunk, source: path.join(captured.directory, 'source'),
              label: sheetLabel, printedIdentification, pageLabels: chunkLabels, ...paper, sheetPacking,
              ...(includeMarks ? {} : { registrationMarks: false }),
              ...guides, ...color, ...text,
              directory: chunkDirectory, doubleFaced: group.kind === 'dfc' }));
            await execute(['chunk', input]);
            const result = JSON.parse(await fs.readFile(path.join(chunkDirectory, 'result.json'), 'utf8'));
            if ((result.registrationMarks ?? true) !== includeMarks) {
              throw new Error('The active PDF generator did not confirm the requested Cameo registration mark setting');
            }
            if ((result.dahleAlignmentMarks ?? false) !== (guides.dahleAlignmentMarks === true)) {
              throw new Error('The active PDF generator did not confirm the requested Dahle alignment marks');
            }
            if ((result.dahleCutGuides ?? false) !== (guides.dahleCutGuides === true)) {
              throw new Error('The active PDF generator did not confirm the requested Dahle cut guides');
            }
            if (result.foilProfile !== color.foilProfile) {
              throw new Error('The active PDF generator did not confirm the requested foil color profile');
            }
            if (result.textProfile !== text.textProfile || !isDeepStrictEqual(result.cardTextProfiles ?? {}, cardFaceTextProfiles(chunk))) {
              throw new Error('The active PDF generator did not confirm the requested small white text setting');
            }
            images.push(...result.images);
            parts.push(path.join(chunkDirectory, 'sheet.pdf'));
            partBytes += (await fs.stat(parts.at(-1))).size;
            if (partBytes > MAX_PDF_BYTES || completedBytes + partBytes > maxOutputBytes) throw new Error(TOO_LARGE);
            onProgress({ phase: 'generating', completedSheets: ++completedSheets, totalSheets });
          }
          const stagedOutput = path.join(working, `${group.id}.pdf`);
          const mergeInput = path.join(working, `${group.id}-merge.json`);
          const pageCount = group.chunks.length * (group.kind === 'dfc' ? 2 : 1);
          await fs.writeFile(mergeInput, JSON.stringify({ inputs: parts, output: stagedOutput, pageCount, ...paper }));
          await execute(['merge', mergeInput]);
          const file = await completedPdf(group.id);
          // Each final artifact is self-contained after the worker validates its
          // merge; release the compressed sheet copies before the next group.
          for (const filename of parts) await fs.rm(path.dirname(filename), { recursive: true, force: true });
          artifacts.push({ ...file, kind: group.kind, pageCount, cardCount: group.cards.length, sheetCount: group.chunks.length, slotMap: group.slotMap,
            label, printedIdentification, pageLabels,
            ...(group.kind === 'dfc' ? { packetIndex: group.packetIndex, packetCount: group.packetCount } : {}),
            ...(group.doubleFacedCardCount === undefined ? {} : { doubleFacedCardCount: group.doubleFacedCardCount }) });
          slots.push(...group.slotMap.map(slot => ({ ...slot, artifactId: group.id })));
        }
        for (const id of stackIds) {
          if (signal?.aborted) throw signal.reason || new Error('PDF generation canceled');
          const fronts = id === 'stack-fronts';
          const ordinary = fronts && artifacts.find(artifact => artifact.kind === 'ordinary');
          const pageCount = packets.length + (ordinary?.pageCount || 0);
          const request = path.join(working, `${id}.json`);
          await fs.writeFile(request, JSON.stringify({ ...paper, side: fronts ? 'fronts' : 'backs',
            inputs: packets.map(packet => path.join(working, `${packet.id}.pdf`)),
            ...(ordinary ? { ordinary: path.join(working, `${ordinary.id}.pdf`) } : {}),
            output: path.join(working, `${id}.pdf`), pageCount, byteLimit: Math.min(MAX_PDF_BYTES, maxOutputBytes - completedBytes) }));
          try { await execute(['stack', request]); }
          catch (error) {
            throw /exceeds the remaining job storage budget/.test(error.message) ? new Error(TOO_LARGE) : error;
          }
          stackDownloads.push({ ...await completedPdf(id), kind: id, pageCount, sheetCount: pageCount });
        }
        if (signal?.aborted) throw signal.reason || new Error('PDF generation canceled');
        for (const artifact of [...artifacts, ...stackDownloads]) {
          // Exclusive hard-link creation is atomic and cannot overwrite an existing artifact.
          await fs.link(path.join(working, `${artifact.id}.pdf`), artifact.path);
          published.push(artifact.path);
          if (signal?.aborted) throw signal.reason || new Error('PDF generation canceled');
        }
        return { revision: captured.revision, runtimeVersion: path.basename(captured.directory), recipe, printedIdentification,
          artifacts, ...(stackDownloads.length ? { stackDownloads } : {}), slots, images, ...guides, ...color, ...text,
          ...(Object.keys(cardTextProfiles).length ? { cardTextProfiles } : {}) };
      } catch (error) {
        // Any published paths belong to this invocation; existing artifacts were checked before generation.
        for (const filename of published) await fs.rm(filename, { force: true });
        throw error;
      } finally {
        try { await fs.rm(working, { recursive: true, force: true }); }
        finally { captured.release?.(); generating = false; }
      }
    },
  };
}

const singleton = createPrintGenerator();
const disabledStatus = () => ({ ...singleton.getStatus(), available: false, updating: false,
  fallbackReason: 'PDF generation is disabled by PRINT_ENABLED=false.' });
export const initializePrintGenerator = () => process.env.PRINT_ENABLED === 'false' ? Promise.resolve(disabledStatus()) : singleton.initialize();
export const refreshPrintGenerator = () => process.env.PRINT_ENABLED === 'false' ? Promise.resolve(disabledStatus()) : singleton.refresh();
export const getPrintGeneratorStatus = () => process.env.PRINT_ENABLED === 'false' ? disabledStatus() : singleton.getStatus();
export const describePrintProof = (paper, marks, alignmentMarks, cutGuides) => {
  if (process.env.PRINT_ENABLED === 'false') throw Object.assign(new Error('PDF generation is disabled'), { status: 503 });
  return singleton.describeProof(paper, marks, alignmentMarks, cutGuides);
};
export const downloadPrintProof = (paper, marks, key, alignmentMarks, cutGuides) => {
  if (process.env.PRINT_ENABLED === 'false') throw Object.assign(new Error('PDF generation is disabled'), { status: 503 });
  return singleton.downloadProof(paper, marks, key, alignmentMarks, cutGuides);
};
export const generatePrintPdfs = options => {
  if (process.env.PRINT_ENABLED === 'false') return Promise.reject(new Error('PDF generation is disabled'));
  return singleton.generate(options);
};
export const prunePrintGenerator = options => singleton.prune(options);
