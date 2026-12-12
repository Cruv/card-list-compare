import { isArchidektExcluded, printingAnnotation } from '../../src/lib/cardIdentity.js';

export function formatDeckCardLine(quantity, name, setCode, collectorNumber, isFoil, printingId) {
  let line = `${quantity} ${name}`;
  if (setCode) line += ` (${setCode})`;
  if (collectorNumber) line += ` [${collectorNumber}]`;
  if (isFoil) line += ' *F*';
  return line + printingAnnotation(printingId);
}

// A missing field in a partial response leaves the previous cover alone.
// Archidekt's explicit nulls let the owner go back to the commander cover.
export function archidektCoverUrl(data) {
  if (!Object.hasOwn(data, 'customFeatured') && !Object.hasOwn(data, 'featured')) return undefined;
  for (const value of [data.customFeatured, data.featured]) {
    if (typeof value !== 'string' || value.length > 2048) continue;
    try {
      const url = new URL(value);
      if (['https://card-images.archidekt.com', 'https://cards.scryfall.io'].includes(url.origin)
          && !url.username && !url.password) return url.href;
    } catch { /* Try the provider's fallback image. */ }
  }
  return null;
}

export function archidektToText(data) {
  const mainLines = [];
  const sideLines = [];
  const commanderLines = [];
  const commanderNames = [];

  const cards = data.cards || [];

  for (const entry of cards) {
    const name = entry.card?.oracleCard?.name || entry.card?.name || 'Unknown';
    const qty = entry.quantity || 1;
    const setCode = entry.card?.edition?.editioncode || '';
    const collectorNumber = entry.card?.collectorNumber || '';
    const modifier = entry.modifier || 'Normal';
    const categories = (entry.categories || []).map((c) =>
      typeof c === 'string' ? c.toLowerCase() : (c.name || '').toLowerCase()
    );

    const line = formatDeckCardLine(qty, name, setCode, collectorNumber, modifier === 'Foil', entry.card?.uid);

    // Maybeboard/considering cards are skipped even when they also carry a
    // board category — must match the client (src/lib/fetcher.js) exactly.
    if (isArchidektExcluded(entry)) {
      continue;
    }

    if (categories.includes('commander') || categories.includes('commanders')) {
      commanderLines.push(line);
      commanderNames.push(name);
    } else if (categories.includes('sideboard')) {
      sideLines.push(line);
    } else {
      mainLines.push(line);
    }
  }

  let text = '';

  if (commanderLines.length > 0) {
    text += 'Commander\n' + commanderLines.join('\n') + '\n\n';
  }

  text += mainLines.join('\n');

  if (sideLines.length > 0) {
    text += '\n\nSideboard\n' + sideLines.join('\n');
  }

  return { text, commanders: commanderNames };
}
