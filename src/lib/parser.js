import {
  CARD_LINE_PATTERN,
  LINE_PATTERNS,
  SIDEBOARD_HEADER,
  MAINBOARD_HEADER,
  COMMANDER_HEADER,
  MAYBEBOARD_HEADER,
  ABOUT_HEADER,
  COMMENT_PREFIX,
  SB_PREFIX,
  COMMENT_LINE,
  ARCHIDEKT_FLAGS,
  MOXFIELD_TAG,
  PROVIDER_BRACKET,
  PRINTING_BRACKET_BODY,
  ETCHED_MARKER,
} from './constants.js';
import { cardIdentityKey, normalizePrintingId, printingAnnotation } from './cardIdentity.js';
import { printCardKey } from './printSelection.js';

// NFC so a decomposed name (a macOS paste, some provider exporters) matches the composed spelling
// the catalogs use. NFC and not NFKC: compatibility folding would rename real cards.
// Mirrors normalizeCardName() in ManaSync's shared/deck-text.ts; the pair is pinned by the shared
// corpus in tests/fixtures/deck-lines/.
function normalizeName(name) {
  return name
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(/['\u2018\u2019`\u2032]/g, "'")
    .trim();
}

// Deckcheck and Archidekt command-zone tags, including our own text export.
const INDEXED_CARD_LINE = new RegExp(CARD_LINE_PATTERN, `${CARD_LINE_PATTERN.flags}d`);
const INLINE_COMMANDER_RE = /\s*(?:\(Commander\)|\[Commander(?:\{[^}]*\})*\]|\*CMDR\*)\s*$/i;

/**
 * Peel trailing provider decorations off a line, right to left, before the card-line grammar runs.
 * Archidekt category brackets and colour flags and Moxfield tags all sit after the finish marker,
 * so without this every line of those exports reached the deck as one long card name.
 */
function stripDecorations(line) {
  let text = line.trimEnd();
  let isCommander = false;
  let printingId;
  let pinRange;
  for (let guard = 0; guard < 16; guard += 1) {
    const flags = text.match(ARCHIDEKT_FLAGS);
    if (flags) {
      text = text.slice(0, flags.index).trimEnd();
      continue;
    }
    const tag = text.match(MOXFIELD_TAG);
    if (tag) {
      text = text.slice(0, tag.index).trimEnd();
      continue;
    }
    const commander = text.match(INLINE_COMMANDER_RE);
    if (commander) {
      isCommander = true;
      text = text.slice(0, commander.index).trimEnd();
      continue;
    }
    const bracket = text.match(PROVIDER_BRACKET);
    if (bracket) {
      if (bracket[1].toLowerCase().startsWith('scryfall:')) {
        const id = normalizePrintingId(bracket[1].slice(9));
        if (!id || pinRange) return { text, isCommander, invalidPin: true };
        printingId = id;
        pinRange = [bracket.index, text.length];
        text = text.slice(0, bracket.index).trimEnd();
        continue;
      }
      // A printing number keeps its meaning; anything else is a provider category.
      if (PRINTING_BRACKET_BODY.test(bracket[1])
        && (/\d/.test(bracket[1]) || text.match(CARD_LINE_PATTERN)?.[4])) break;
      text = text.slice(0, bracket.index).trimEnd();
      continue;
    }
    break;
  }
  return { text, isCommander, printingId, pinRange };
}

const PRINTING_COMMENT = /^\s*#\s*(\[scryfall:[^\]\r\n]*\])\s*$/i;
const PRINTING_COMMENT_START = /^\s*#\s*\[scryfall:/i;
const PRINTING_MARKER = /\[scryfall:/i;
const INVALID_PRINTING = 'A printing selection needs one valid Scryfall UUID.';

function invalidPrintingRow(lines, index, line) {
  const next = lines[index + 1] || '';
  if (PRINTING_COMMENT_START.test(next) &&
      (!PRINTING_COMMENT.test(next) || PRINTING_COMMENT_START.test(lines[index + 2] || ''))) return true;
  if (!PRINTING_MARKER.test(line)) return false;
  const parsed = stripDecorations(line.replace(SB_PREFIX, ''));
  return !parsed.printingId || PRINTING_MARKER.test(parsed.text);
}

function invalidPrintProblem(index, raw) {
  return { line: index + 1, raw, code: 'invalid_printing_id', reason: `Line ${index + 1} has an invalid Scryfall printing ID. ${INVALID_PRINTING}` };
}

/** Refuse data that would drop a physical copy or change its requested printing. */
export function deckTextIncompatibilities(rawText, { includeSideboard = true } = {}) {
  const source = String(rawText || '');
  if (!/\*E\*|\[scryfall:|scryfall[ _]?id/i.test(source)) return [];
  const lines = source.split(/\r?\n/);
  const problems = [];
  const header = lines.findIndex(line => line.trim());
  const columns = isCSV(source) ? csvColumns(lines[header]) : null;
  if (columns && columns.nameIdx !== -1) {
    if (columns.idIdx === -1) return problems;
    for (let index = header + 1; index < lines.length; index++) {
      const cells = splitCsvLine(lines[index]);
      const section = (cells[columns.sectionIdx] || '').toLowerCase();
      if (['maybeboard', 'considering'].includes(section) || (!includeSideboard && (section.includes('side') || section === 'sb'))) continue;
      if (cells[columns.idIdx] && !normalizePrintingId(cells[columns.idIdx])) problems.push(invalidPrintProblem(index, lines[index]));
    }
    return problems;
  }
  for (const { index, section, line } of sectionedLines(lines)) {
    if (!includeSideboard && (section === 'sideboard' || SB_PREFIX.test(line))) continue;
    if (invalidPrintingRow(lines, index, line)) {
      problems.push(invalidPrintProblem(index, lines[index]));
      continue;
    }
    const { text } = stripDecorations(line.replace(SB_PREFIX, ''));
    if (!ETCHED_MARKER.test(text)) continue;
    problems.push({
      line: index + 1,
      raw: lines[index],
      code: 'etched_unsupported',
      reason: `Line ${index + 1} is marked etched (*E*), which this card-line format cannot express.`,
    });
  }
  return problems;
}

// The following comment belongs only to the immediately preceding card. Older
// readers can skip it and still parse the original name, set, number and finish.
export function deckLineWithPrinting(lines, index) {
  const line = lines[index];
  const pin = lines[index + 1]?.match(PRINTING_COMMENT);
  return pin && line.trim() && !COMMENT_LINE.test(line) ? `${line.trimEnd()} ${pin[1]}` : line;
}

export function parseLine(line) {
  if (line.includes('\n')) {
    const lines = line.split(/\r?\n/);
    if (lines.length !== 2 || !PRINTING_COMMENT.test(lines[1])) return null;
    line = deckLineWithPrinting(lines, 0);
  }
  if (COMMENT_LINE.test(line)) return null;

  // Check for SB: prefix — return with sideboard flag
  const sbMatch = line.match(SB_PREFIX);
  let isSB = false;
  if (sbMatch) {
    line = line.slice(sbMatch[0].length).trim();
    isSB = true;
  }

  // Strip provider decorations, including the inline (Commander)/[Commander{top}] tag.
  const decorated = stripDecorations(line);
  if (decorated.invalidPin) return null;
  const pin = decorated.printingId ? { printingId: decorated.printingId } : {};
  line = decorated.text;
  const isCommander = decorated.isCommander;

  // Refuse an etched line instead of reading "*E*" as part of the card name. Callers already treat
  // a line that yields nothing as unresolved, and deckTextIncompatibilities() names the reason.
  if (ETCHED_MARKER.test(line)) return null;

  for (const pattern of LINE_PATTERNS) {
    const match = line.match(pattern);
    if (match) {
      const quantity = parseInt(match[1], 10);
      const name = normalizeName(match[2]);
      const setCode = match[3] || '';
      // Collector number: group 4 (bracketed) or group 5 (bare after set code)
      const collectorNumber = match[4] || match[5] || '';
      const isFoil = !!match[6];
      if (Number.isSafeInteger(quantity) && quantity > 0 && name.length > 0) {
        return { name, quantity, isSB, isCommander, setCode, collectorNumber, isFoil, ...pin };
      }
      return null; // Never reinterpret an invalid copy count as part of a card name.
    }
  }

  // Fallback: bare card name with quantity 1
  const trimmed = line.trim();
  if (/^[+-]?\d+(?:\.\d+)?\s*x?\s+/i.test(trimmed)) return null;
  if (trimmed.length > 0 && !/^\d+$/.test(trimmed)) {
    return { name: normalizeName(trimmed), quantity: 1, isSB, isCommander, setCode: '', collectorNumber: '', isFoil: false, ...pin };
  }

  return null;
}

function isCSV(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return false;
  const header = lines[0].toLowerCase();
  return (
    header.includes(',') &&
    (header.includes('quantity') ||
      header.includes('count') ||
      header.includes('name') ||
      header.includes('card'))
  );
}

// Quote-aware CSV field splitter: a comma inside "..." is part of the field, and
// "" is an escaped quote. Plain `split(',')` corrupted every quoted card name
// with a comma (e.g. "Atraxa, Praetors' Voice") — audit H4.
function splitCsvLine(line, rawFields) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  let fieldStart = true; // only a leading quote opens a quoted field
  let fieldOffset = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } // escaped quote
        else inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"' && fieldStart) {
      inQuotes = true;
      fieldStart = false;
    } else if (ch === ',') {
      fields.push(cur);
      rawFields?.push(line.slice(fieldOffset, i));
      fieldOffset = i + 1;
      cur = '';
      fieldStart = true;
    } else {
      // A stray quote mid-field (e.g. 6" Golem) is literal, not a delimiter.
      cur += ch;
      if (ch !== ' ') fieldStart = false;
    }
  }
  if (inQuotes) {
    // Unterminated quote — the rest of the row would otherwise be swallowed into
    // one field. Degrade to a plain split like the pre-quote-aware parser did,
    // so a malformed row still yields usable columns.
    const values = line.split(',').map((f) => f.trim().replace(/"/g, ''));
    if (rawFields) {
      rawFields.length = 0;
      for (const value of values) rawFields.push(value);
    }
    return values;
  }
  fields.push(cur);
  rawFields?.push(line.slice(fieldOffset));
  return fields.map((f) => f.trim());
}

function csvColumns(line) {
  const header = splitCsvLine(line.trim().toLowerCase());
  const nameIdx = header.findIndex(
    (h) => h === 'name' || h === 'card' || h === 'card name' || h === 'cardname'
  );
  const qtyIdx = header.findIndex(
    (h) => h === 'quantity' || h === 'count' || h === 'qty' || h === 'amount'
  );
  const sectionIdx = header.findIndex(
    (h) => h === 'section' || h === 'board' || h === 'category' || h === 'type' || h === 'location'
  );
  const setIdx = header.findIndex(h => ['set', 'set code', 'setcode', 'edition code'].includes(h));
  const collectorIdx = header.findIndex(h => ['collector number', 'collector_number', 'collectornumber', 'cn'].includes(h));
  const foilIdx = header.findIndex(h => ['foil', 'isfoil', 'is foil', 'modifier', 'finish'].includes(h));
  const idIdx = header.findIndex(h => ['scryfall id', 'scryfall_id', 'scryfallid'].includes(h));
  return { nameIdx, qtyIdx, sectionIdx, setIdx, collectorIdx, foilIdx, idIdx, width: header.length };
}

/** Append exact mainboard cards without converting the original CSV to deck-line syntax. */
export function appendCsvCards(text, cards) {
  if (!isCSV(text)) return null;
  const parts = text.split(/(\r?\n)/);
  const header = parts.findIndex(part => part.trim());
  const columns = csvColumns(parts[header]);
  if (columns.nameIdx === -1) return null;
  const added = [];
  for (const [field, label] of [['qtyIdx', 'Quantity'], ['setIdx', 'Set Code'], ['collectorIdx', 'Collector Number']]) {
    if (columns[field] !== -1) continue;
    columns[field] = columns.width + added.length;
    added.push(label);
  }
  if (added.length) {
    parts[header] += ',' + added.join(',');
    // Preserve trailing unlabeled values when adding newly named columns to older exports.
    for (let i = header + 2; i < parts.length; i += 2) {
      const fields = [];
      splitCsvLine(parts[i], fields);
      if (fields.length <= columns.width) continue;
      fields.splice(columns.width, 0, ...added.map(() => ''));
      parts[i] = fields.join(',');
    }
  }
  const separator = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = cards.map(({ name, setCode, collectorNumber, quantity }) => {
    const fields = Array(columns.width + added.length).fill('');
    fields[columns.nameIdx] = '"' + name.replaceAll('"', '""') + '"';
    fields[columns.qtyIdx] = quantity;
    fields[columns.setIdx] = setCode;
    fields[columns.collectorIdx] = collectorNumber;
    return fields.join(',');
  });
  return parts.join('') + (text.endsWith('\n') ? '' : separator) + lines.join(separator);
}

function csvCard(cols, { nameIdx, qtyIdx, sectionIdx, setIdx, collectorIdx, foilIdx, idIdx }) {
  const name = normalizeName(cols[nameIdx] || '');
  const quantity = qtyIdx !== -1 && cols[qtyIdx]?.trim() ? Number(cols[qtyIdx]) : 1;
  const section = (cols[sectionIdx] || '').toLowerCase();
  if (!name || !Number.isSafeInteger(quantity) || quantity <= 0 || section === 'maybeboard' || section === 'considering') return null;
  const printingId = normalizePrintingId(cols[idIdx]);
  if (cols[idIdx] && !printingId) return null;
  return {
    entry: {
      displayName: name,
      ...(printingId && { printingId }),
      quantity,
      setCode: cols[setIdx] || '',
      collectorNumber: cols[collectorIdx] || '',
      isFoil: ['foil', 'etched', 'true', 'yes', '1', '*f*'].includes((cols[foilIdx] || '').toLowerCase()),
    },
    sideboard: section.includes('side') || section === 'sb',
    commander: ['commander', 'commanders', 'command zone'].includes(section),
  };
}

function parseCSV(text) {
  const lines = text.trim().split(/\r?\n/);
  const columns = csvColumns(lines[0]);
  if (columns.nameIdx === -1) return null;

  const mainboard = new Map();
  const sideboard = new Map();
  const commanders = [];

  for (let i = 1; i < lines.length; i++) {
    const card = csvCard(splitCsvLine(lines[i]), columns);
    if (!card) continue;
    const { entry } = card;
    if (card.commander && !commanders.includes(entry.displayName)) commanders.push(entry.displayName);
    const target = card.sideboard ? sideboard : mainboard;
    const key = cardIdentityKey(entry);
    if (target.has(key)) {
      const existing = target.get(key);
      existing.quantity += entry.quantity;
    } else {
      target.set(key, entry);
    }
  }

  return { mainboard, sideboard, commanders };
}

export function* sectionedLines(lines, onSkipped) {
  // Explicit headers can be commented in ManaSync exports.
  const heading = line => line.trim().replace(COMMENT_PREFIX, '');
  const hasExplicitCommander = lines.some(line => COMMANDER_HEADER.test(heading(line)));
  let section = 'main';
  let hasMainLines = false;
  let hasCommanderLines = false;
  let foundExplicitSideboard = false;
  let skipping = '';

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const header = heading(line);
    if (COMMANDER_HEADER.test(header)) {
      section = 'commander';
      hasCommanderLines = false;
      skipping = '';
      continue;
    }
    if (SIDEBOARD_HEADER.test(header)) {
      section = 'sideboard';
      foundExplicitSideboard = true;
      skipping = '';
      continue;
    }
    if (MAINBOARD_HEADER.test(header)) {
      section = 'main';
      skipping = '';
      continue;
    }
    if (MAYBEBOARD_HEADER.test(header) || ABOUT_HEADER.test(header)) {
      skipping = MAYBEBOARD_HEADER.test(header) ? 'Maybeboard' : 'Deck information';
      continue;
    }
    if (COMMENT_LINE.test(trimmed)) continue;
    if (skipping) {
      if (trimmed) onSkipped?.({ index, reason: skipping });
      continue;
    }

    if (trimmed === '') {
      if (hasMainLines && section === 'main' && !foundExplicitSideboard && !hasExplicitCommander) section = 'sideboard';
      if (hasCommanderLines && section === 'commander') section = 'main';
      continue;
    }

    if (section === 'main') hasMainLines = true;
    if (section === 'commander') hasCommanderLines = true;
    yield { index, section, line: deckLineWithPrinting(lines, index).trim() };
  }
}

const KNOWN_IMPORT_FINISHES = new Set(['', 'normal', 'nonfoil', 'regular', 'foil', '*f*', 'true', 'false', 'yes', 'no', '0', '1']);
export const unsupportedImportFinish = value => typeof value === 'string'
  && !KNOWN_IMPORT_FINISHES.has(value.trim().toLowerCase().replace(/[-\s]/g, ''));

function inspectImportRows(rawText, strictFinish = true) {
  const lines = rawText.split(/\r?\n/);
  const accepted = [], skipped = [], rejectedFinishes = [];
  const skip = (index, reason) => {
    const row = { line: index + 1, raw: lines[index], reason };
    skipped.push(row);
    return row;
  };
  const skipFinish = (index, finish) => rejectedFinishes.push(skip(index, `Unsupported finish (${finish})`));
  const add = (index, card, section, sourceSection = section, inlineCommander = false) => accepted.push({ line: index + 1,
    displayName: card.displayName ?? card.name, quantity: card.quantity, setCode: card.setCode,
    collectorNumber: card.collectorNumber, isFoil: card.isFoil, ...(card.printingId && { printingId: card.printingId }), section, sourceSection, inlineCommander });
  const header = lines.findIndex(line => line.trim());
  const columns = isCSV(rawText) ? csvColumns(lines[header]) : null;
  if (columns && columns.nameIdx !== -1) {
    for (let index = header + 1; index < lines.length; index++) {
      if (!lines[index].trim()) continue;
      const cells = splitCsvLine(lines[index]);
      const section = cells[columns.sectionIdx]?.toLowerCase();
      const finish = cells[columns.foilIdx];
      if (['maybeboard', 'considering'].includes(section)) { skip(index, 'Maybeboard'); continue; }
      if (strictFinish && unsupportedImportFinish(finish)) { skipFinish(index, finish); continue; }
      if (cells[columns.idIdx] && !normalizePrintingId(cells[columns.idIdx])) { skip(index, INVALID_PRINTING); continue; }
      const row = csvCard(cells, columns);
      if (row) add(index, row.entry, row.sideboard ? 'sideboard' : row.commander ? 'commander' : 'main');
      else skip(index, 'Missing card name or invalid quantity');
    }
    return { accepted, skipped, rejectedFinishes, lines, csvHeader: header };
  }

  for (const { index, section, line } of sectionedLines(lines, ({ index, reason }) => skip(index, reason))) {
    if (invalidPrintingRow(lines, index, line)) { skip(index, INVALID_PRINTING); continue; }
    const card = parseLine(line);
    if (strictFinish) {
      const finish = stripDecorations(line).text.match(/(?:^|\s)(\*[a-z]+\*)\s*$/i)?.[1];
      if (unsupportedImportFinish(finish)) { skipFinish(index, finish); continue; }
    }
    if (!card) { skip(index, 'Invalid card row or quantity'); continue; }
    if (card.isSB && section === 'commander') { skip(index, 'Sideboard card in the commander section'); continue; }
    add(index, card, card.isSB ? 'sideboard' : section, section, card.isCommander);
  }
  skipped.sort((a, b) => a.line - b.line);
  return { accepted, skipped, rejectedFinishes, lines };
}

function previewAppliedRows(rows) {
  // The parser uses inline commander tags only when the explicit block has no
  // accepted commanders. Sideboard rows retain their placement.
  const explicit = rows.some(row => row.sourceSection === 'commander');
  return rows.map(({ sourceSection, inlineCommander, ...row }) => ({
    ...row, section: !explicit && sourceSection === 'main' && row.section === 'main' && inlineCommander ? 'commander' : row.section,
  }));
}

/** Report what a standalone import would use without changing the parser grammar. */
export function inspectDeckImport(rawText) {
  const { accepted, skipped, lines, csvHeader } = inspectImportRows(rawText);
  if (!skipped.length) return { accepted: previewAppliedRows(accepted), skipped, text: rawText };
  const separator = rawText.includes('\r\n') ? '\r\n' : '\n';
  if (csvHeader !== undefined) {
    const text = [lines[csvHeader], ...accepted.map(row => lines[row.line - 1])].join(separator);
    return { accepted: previewAppliedRows(accepted), skipped, text };
  }
  const included = [];
  let section;
  for (const row of accepted) {
    if (row.sourceSection !== section) {
      section = row.sourceSection;
      included.push({ main: 'Mainboard', commander: 'Commander', sideboard: 'Sideboard' }[section]);
    }
    included.push(lines[row.line - 1]);
    if (PRINTING_COMMENT.test(lines[row.line] || '')) included.push(lines[row.line]);
  }
  return { accepted: previewAppliedRows(accepted), skipped, text: included.join(separator) };
}

function rawTextareaOffset(text, offset) {
  // A textarea uses LF indices even when a controlled draft still has CRLF.
  for (const match of text.matchAll(/\r\n/g)) {
    if (match.index >= offset) break;
    offset++;
  }
  return offset;
}

function changesBoundaryPrinting(draft, prefix, suffix, replacedText, insertion, appliedRows) {
  const before = prefix.slice(prefix.lastIndexOf('\n') + 1).trim();
  const [after] = suffix.split(/\r?\n/, 1);
  const first = prefix.split('\n').length;
  const last = first + replacedText.split('\n').length - 1;
  const shift = insertion.split('\n').length - replacedText.split('\n').length;
  const { accepted: originalRows, lines } = inspectImportRows(draft, false);
  function changed(original, appliedLine) {
    const applied = appliedRows.find(card => card.line === appliedLine);
    return !applied || cardIdentityKey(applied) !== cardIdentityKey(original) || applied.quantity !== original.quantity;
  }
  // A card and its immediately following ID comment form one logical row. If
  // any part survives the paste, its printing must survive at the same anchor.
  for (const row of originalRows) {
    if (!row.printingId || !PRINTING_COMMENT.test(lines[row.line] || '')) continue;
    const pinLine = row.line + 1;
    if (last < row.line || first > pinLine) continue;
    const startsBefore = first < row.line || (first === row.line && !before);
    const endsAfter = last > pinLine || (last === pinLine && !after.trim());
    if (!(startsBefore && endsAfter) && changed(row, row.line + (startsBefore ? shift : 0))) return true;
  }
  // A pasted, unpaired ID must not silently attach itself to a preceding row.
  const preceding = originalRows.find(row => row.line === first - 1);
  if (preceding && !preceding.printingId && appliedRows.some(row => row.line === first - 1 && row.printingId)) return true;
  if (!insertion.trim() || (!before && !after.trim())) return false;
  const boundaries = [
    { remains: before, originalLine: first, appliedLine: first },
    { remains: after.trim(), originalLine: last, appliedLine: last + shift },
  ];
  return boundaries.some(({ remains, originalLine, appliedLine }) => {
    if (!remains) return false;
    const original = originalRows.find(card => card.line === originalLine);
    if (!original || !(original.setCode || original.collectorNumber || original.printingId || original.isFoil)) return false;
    return changed(original, appliedLine);
  });
}

/** Review a textarea paste without writing outside the selected range. */
export function inspectDeckPaste(draft, pasted, selectionStart, selectionEnd) {
  const start = rawTextareaOffset(draft, selectionStart);
  const end = rawTextareaOffset(draft, selectionEnd);
  const prefix = draft.slice(0, start);
  const suffix = draft.slice(end);
  const pasteEnd = start + pasted.length;
  const candidate = prefix + pasted + suffix;
  const rejected = new Map(inspectImportRows(candidate).skipped.map(row => [row.line, row]));
  // Check clipboard finishes separately. A draft fragment can otherwise hide an
  // unsupported marker at a splice boundary, as when *E* runs into *F*.
  const lineOffset = prefix.split('\n').length - 1;
  for (const row of inspectImportRows(pasted).rejectedFinishes) {
    const line = lineOffset + row.line;
    rejected.set(line, { ...row, line });
  }
  const skipped = [], removed = [];
  let offset = 0, trimLastSeparator = false;
  const parts = candidate.split(/(\r?\n)/);
  for (let i = 0; i < parts.length; i += 2) {
    const line = i / 2 + 1;
    const rowEnd = offset + parts[i].length;
    const next = rowEnd + (parts[i + 1]?.length ?? 0);
    // Skipping a pasted card also skips its attached ID, including duplicate
    // comments. Leaving the ID behind could transfer it to the previous card.
    if (PRINTING_COMMENT_START.test(parts[i]) && rejected.has(line - 1)) {
      rejected.set(line, { line, reason: rejected.get(line - 1).reason });
    }
    const row = rejected.get(line);
    const from = Math.max(start, offset);
    let to = Math.min(pasteEnd, rowEnd);
    if (row && from < to) {
      skipped.push({ ...row, raw: candidate.slice(from, to) });
      if (offset >= start && rowEnd <= pasteEnd) {
        // Remove the separator that arrived with a wholly pasted skipped row.
        // The last clipboard row can borrow its closing separator from the
        // original draft, in which case its preceding inserted separator goes.
        to = Math.min(next, pasteEnd);
        trimLastSeparator = to === pasteEnd && (next === rowEnd || next > pasteEnd);
      }
      const previous = removed.at(-1);
      if (previous?.end === from) previous.end = to;
      else removed.push({ start: from, end: to });
    }
    offset = next;
  }
  if (trimLastSeparator) {
    const last = removed.at(-1);
    if (candidate[last.start - 1] === '\n') {
      last.start = Math.max(start, last.start - (candidate[last.start - 2] === '\r' ? 2 : 1));
    }
  }
  const kept = [];
  let keptFrom = start;
  for (const range of removed) {
    kept.push(candidate.slice(keptFrom, range.start));
    keptFrom = range.end;
  }
  kept.push(candidate.slice(keptFrom, pasteEnd));
  const insertion = kept.join('');
  const replacedText = draft.slice(start, end);
  const proposed = prefix + insertion + suffix;
  const proposedRows = inspectImportRows(proposed, false).accepted;
  const changesPrinting = changesBoundaryPrinting(draft, prefix, suffix, replacedText, insertion, proposedRows);
  if (changesPrinting) {
    for (const raw of insertion.split(/\r?\n/)) {
      if (raw.trim()) skipped.push({ raw, reason: 'Would change an existing card printing. Paste at a line boundary or select the whole card row.' });
    }
  }
  const keepDraft = changesPrinting || (skipped.length > 0 && !insertion.trim());
  return { accepted: previewAppliedRows(keepDraft ? inspectImportRows(draft, false).accepted : proposedRows), skipped,
    text: keepDraft ? draft : proposed, replacedText: keepDraft ? '' : replacedText };
}

export function rewriteDeckPrinting(text, selectionKey, printing, options) {
  return rewriteDeckPrintings(text, [{ ...printing, selectionKey }], options);
}

// Read each original row once so replacements cannot cascade when choices
// include two printings of the same card. Preserve unrelated lines and CSV cells.
export function rewriteDeckPrintings(text, choices, { includeSideboard = false } = {}) {
  if (!text?.trim() || !choices.length) return text;
  const printingsBySelectionKey = new Map(choices.map(choice => [choice.selectionKey, choice]));
  const parts = text.split(/(\r?\n)/);
  if (isCSV(text)) {
    const result = rewriteCsvPrintings(parts, printingsBySelectionKey, includeSideboard);
    if (result !== null) return result ? parts.join('') : text;
  }

  const lines = parts.filter((_, index) => index % 2 === 0);
  for (const { index, section, line } of sectionedLines(lines)) {
    const parsed = parseLine(line);
    if (!parsed) continue;
    // The deck parser excludes SB-prefixed entries inside the commander block.
    if (parsed.isSB && section === 'commander') continue;
    if (!includeSideboard && (parsed.isSB || section === 'sideboard')) continue;
    const printing = printingsBySelectionKey.get(printCardKey(parsed));
    if (!printing) continue;
    const part = index * 2;
    replacePrintingRow(parts, part, parsed, [printing]);
  }
  return parts.join('');
}

// Source reconciliation can split one saved row across several exact printings.
// Only the supplied one-based lines are rewritten, in their original syntax.
export function rewriteDeckPrintingRows(text, replacements) {
  if (!replacements.size) return text;
  const parts = text.split(/(\r?\n)/);
  if (isCSV(text)) {
    const changed = rewriteCsvRows(parts, (index) => replacements.get(index / 2 + 1));
    if (changed !== null) return parts.join('');
  }
  const sourceLines = parts.filter((_, index) => index % 2 === 0);
  for (const [line, copies] of replacements) {
    const index = (line - 1) * 2;
    const parsed = parseLine(deckLineWithPrinting(sourceLines, line - 1).trim());
    replacePrintingRow(parts, index, parsed, copies);
  }
  return parts.join('');
}

function replacePrintingRow(parts, index, parsed, copies) {
  const newline = parts[index + 1] || parts[index - 1] || '\n';
  const hasComment = PRINTING_COMMENT.test(parts[index + 2] || '');
  const original = parts[index] + (hasComment ? newline + parts[index + 2] : '');
  const rewritten = copies.map(copy => {
    const line = rewritePrintingLine(original, parsed, copy, newline);
    const check = parseLine(line.trim());
    if (!check || check.quantity !== (copy.quantity ?? parsed.quantity) || check.name !== parsed.name || check.setCode !== copy.setCode ||
        check.collectorNumber !== copy.collectorNumber || check.isFoil !== (copy.isFoil ?? parsed.isFoil) ||
        check.printingId !== copy.printingId || check.isCommander !== parsed.isCommander || check.isSB !== parsed.isSB) {
      throw new Error(`Check the printing and annotations for ${parsed.name} before refreshing. The current version was preserved.`);
    }
    return line;
  });
  if (hasComment) parts[index + 1] = parts[index + 2] = '';
  parts[index] = rewritten.join(newline);
}

function rewritePrintingLine(line, parsed, { setCode, collectorNumber, printingId, quantity = parsed.quantity, isFoil = parsed.isFoil }, newline) {
  if (parsed.setCode === setCode && parsed.collectorNumber === collectorNumber &&
      parsed.quantity === quantity && parsed.isFoil === isFoil && parsed.printingId === printingId) return line;
  line = line.split(/\r?\n/, 1)[0];
  const trimmed = line.trimEnd();
  const prefix = trimmed.match(SB_PREFIX)?.[0] ?? trimmed.slice(0, trimmed.length - trimmed.trimStart().length);
  const card = trimmed.slice(prefix.length);
  const { text: body, pinRange } = stripDecorations(card);
  const decorations = pinRange ? card.slice(body.length, pinRange[0]) + card.slice(pinRange[1]) : card.slice(body.length);
  const format = body.match(INDEXED_CARD_LINE);
  const nameAndQuantity = format
    ? body.slice(0, format.indices[2][1]).trimEnd().replace(/^\d+/, value => quantity === parsed.quantity ? value : String(quantity))
    : `${quantity} ${body.match(LINE_PATTERNS[1])?.[2] ?? body}`;
  const edition = setCode ? ` (${setCode})` : '';
  const collector = !collectorNumber ? '' : format?.[5] ? ` ${collectorNumber}` : ` [${collectorNumber}]`;
  const finish = isFoil ? format?.[6] || ' *F*' : '';
  return `${prefix}${nameAndQuantity}${edition}${collector}${finish}${decorations}${line.slice(trimmed.length)}${printingAnnotation(printingId).replace('\n', newline)}`;
}

function rewriteCsvPrintings(parts, choices, includeSideboard) {
  return rewriteCsvRows(parts, (_index, card) => {
    const choice = card && (!card.sideboard || includeSideboard) && choices.get(printCardKey(card.entry));
    if (!choice || (choice.setCode === card.entry.setCode && choice.collectorNumber === card.entry.collectorNumber && choice.printingId === card.entry.printingId)) return;
    return [{ ...card.entry, ...choice }];
  });
}

function rewriteCsvRows(parts, replacementsForRow) {
  const header = parts.findIndex(part => part.trim());
  const columns = csvColumns(parts[header]);
  if (columns.nameIdx === -1) return null;
  const updates = new Map();
  const appended = new Map();
  const fields = [
    ['setIdx', 'set code', 'setCode'], ['collectorIdx', 'collector number', 'collectorNumber'],
    ['idIdx', 'scryfall ID', 'printingId'], ['foilIdx', 'finish', 'isFoil'], ['qtyIdx', 'quantity', 'quantity'],
  ];
  for (let index = header + 2; index < parts.length; index += 2) {
    const card = csvCard(splitCsvLine(parts[index]), columns);
    const copies = card && replacementsForRow(index, card);
    if (!copies) continue;
    updates.set(index, { copies, original: card.entry });
    for (const [column, label, key] of fields) {
      if (columns[column] < 0 && copies.some(copy => copy[key] !== card.entry[key])) appended.set(column, label);
    }
  }
  if (!updates.size) return false;
  let width = columns.width;
  for (const [column, label] of appended) {
    columns[column] = width++;
    parts[header] += `,${label}`;
  }
  for (let index = header + 2; index < parts.length; index += 2) {
    const raw = [];
    splitCsvLine(parts[index], raw);
    if (appended.size && raw.length > columns.width) {
      raw.splice(columns.width, 0, ...Array(appended.size).fill(''));
      parts[index] = raw.join(',');
    }
    const update = updates.get(index);
    if (!update) continue;
    const newline = parts[index + 1] || parts[index - 1] || '\n';
    parts[index] = update.copies.map(copy => {
      const cells = [...raw];
      for (const [column, , key] of fields) {
        if (copy[key] === update.original[key]) continue;
        cells[columns[column]] = key === 'isFoil' ? (copy[key] ? 'foil' : 'nonfoil') : copy[key];
      }
      return cells.join(',');
    }).join(newline);
  }
  return true;
}

function parseLines(lines) {
  const cards = new Map();
  const sbCards = new Map();
  const inlineCommanders = [];

  for (const line of lines) {
    const parsed = parseLine(line);
    if (!parsed) continue;

    if (parsed.isCommander) {
      inlineCommanders.push(parsed.name);
    }

    const target = parsed.isSB ? sbCards : cards;
    const key = cardIdentityKey(parsed);

    if (target.has(key)) {
      const existing = target.get(key);
      existing.quantity += parsed.quantity;
      if (!existing.setCode && parsed.setCode) existing.setCode = parsed.setCode;
      if (!existing.collectorNumber && parsed.collectorNumber) existing.collectorNumber = parsed.collectorNumber;
      if (!existing.isFoil && parsed.isFoil) existing.isFoil = parsed.isFoil;
    } else {
      target.set(key, {
        displayName: parsed.name,
        quantity: parsed.quantity,
        setCode: parsed.setCode || '',
        collectorNumber: parsed.collectorNumber || '',
        isFoil: parsed.isFoil || false,
        ...(parsed.printingId && { printingId: parsed.printingId }),
      });
    }
  }

  return { cards, sbCards, inlineCommanders };
}

export function parse(rawText) {
  if (!rawText || !rawText.trim()) {
    return { mainboard: new Map(), sideboard: new Map(), commanders: [], problems: [] };
  }

  // Try CSV first
  if (isCSV(rawText)) {
    const result = parseCSV(rawText);
    if (result) return { ...result, problems: deckTextIncompatibilities(rawText) };
  }

  const problems = deckTextIncompatibilities(rawText);
  const sections = { main: [], sideboard: [], commander: [] };
  const rejected = new Set(problems.map(problem => problem.line));
  for (const { index, line, section } of sectionedLines(rawText.split(/\r?\n/))) {
    if (!rejected.has(index + 1)) sections[section].push(line);
  }
  const mainResult = parseLines(sections.main);
  const sideResult = parseLines(sections.sideboard);
  const cmdResult = parseLines(sections.commander);

  // Merge: any SB:-prefixed cards from mainLines go to sideboard
  const mainboard = mainResult.cards;
  const sideboard = sideResult.cards;

  // Commander cards go into mainboard too (they're part of the deck)
  // but we also extract their names for display
  const commanders = [];

  // 1. Commanders from explicit "Commander" section header
  for (const [key, value] of cmdResult.cards) {
    commanders.push(value.displayName);
    if (mainboard.has(key)) {
      const existing = mainboard.get(key);
      existing.quantity += value.quantity;
      if (!existing.setCode && value.setCode) existing.setCode = value.setCode;
      if (!existing.collectorNumber && value.collectorNumber) existing.collectorNumber = value.collectorNumber;
      if (!existing.isFoil && value.isFoil) existing.isFoil = value.isFoil;
    } else {
      mainboard.set(key, value);
    }
  }

  // 2. Commanders from inline "(Commander)" tags (e.g. Deckcheck exports)
  //    These cards are already in mainboard from parseLines, just grab their names
  if (commanders.length === 0 && mainResult.inlineCommanders.length > 0) {
    commanders.push(...mainResult.inlineCommanders);
  }

  // Merge SB-prefixed cards from main section into sideboard
  for (const [key, value] of mainResult.sbCards) {
    if (sideboard.has(key)) {
      const existing = sideboard.get(key);
      existing.quantity += value.quantity;
      if (!existing.setCode && value.setCode) existing.setCode = value.setCode;
      if (!existing.collectorNumber && value.collectorNumber) existing.collectorNumber = value.collectorNumber;
      if (!existing.isFoil && value.isFoil) existing.isFoil = value.isFoil;
    } else {
      sideboard.set(key, value);
    }
  }

  // Also merge SB-prefixed cards from side section
  for (const [key, value] of sideResult.sbCards) {
    if (sideboard.has(key)) {
      const existing = sideboard.get(key);
      existing.quantity += value.quantity;
      if (!existing.setCode && value.setCode) existing.setCode = value.setCode;
      if (!existing.collectorNumber && value.collectorNumber) existing.collectorNumber = value.collectorNumber;
      if (!existing.isFoil && value.isFoil) existing.isFoil = value.isFoil;
    } else {
      sideboard.set(key, value);
    }
  }

  return { mainboard, sideboard, commanders, problems };
}
