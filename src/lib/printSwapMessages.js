// Keep the screen and the Discord messages in the same order, with copy counts for each group.
export function batchSwapSections({ cardsIn, cardsOut, extras, missing }) {
  const sections = [
    { label: 'In', prefix: '+ ', cards: cardsIn },
    { label: 'Out', prefix: '- ', cards: cardsOut },
  ];
  if (extras.length) sections.push({ label: 'Other copies in this batch', prefix: '', cards: extras });
  if (missing.length) sections.push({ label: 'Incoming copies to supply', prefix: '', cards: missing });
  return sections.map(section => ({ ...section, count: section.cards.reduce((sum, card) => sum + card.quantity, 0) }));
}

const OPEN_BLOCK = '```text\n';
const CLOSE_BLOCK = '\n```';
const MAX_CONTENT = 2000 - OPEN_BLOCK.length - CLOSE_BLOCK.length;

function discordLine(text) {
  // Keep pasted names inside the code block, including names containing Markdown fences.
  return text.replace(/[\r\n]+/g, ' ').replace(/`(?=`)/g, '`\u200b');
}

export function batchSwapMessages(job, swaps) {
  const scope = swaps.includeSideboard ? 'Main deck + sideboard' : 'Main deck';
  const batch = `Batch ${job.id.slice(0, 8)}`;
  const title = Array.from(discordLine(job.deckName || 'Print batch'));
  const name = title.length > 200 ? title.slice(0, 200).join('') + '…' : title.join('');
  const firstHeader = `${name}\n${batch} · ${swaps.totalCopies} ${swaps.totalCopies === 1 ? 'copy' : 'copies'} · ${scope}`;
  const messages = [];
  let body = firstHeader;

  for (const { label, prefix, cards, count } of batchSwapSections(swaps)) {
    const heading = `\n\n${label} (${count})`;
    const lines = cards.length ? cards.map(card => `\n${prefix}${card.quantity} ${discordLine(card.displayName)}`) : [''];
    for (const [index, line] of lines.entries()) {
      let row = line;
      const sectionStart = index === 0 ? heading : '';
      if (body !== firstHeader && body.length + sectionStart.length + row.length > MAX_CONTENT) {
        messages.push(OPEN_BLOCK + body + CLOSE_BLOCK);
        body = batch + heading;
      } else {
        body += sectionStart;
      }
      // Ordinary card lines stay together. An oversized custom name can span several messages.
      while (body.length + row.length > MAX_CONTENT) {
        let end = MAX_CONTENT - body.length;
        if (/[\uD800-\uDBFF]/.test(row[end - 1])) end--;
        messages.push(OPEN_BLOCK + body + row.slice(0, end) + CLOSE_BLOCK);
        row = '\n' + row.slice(end);
        body = batch + heading;
      }
      body += row;
    }
  }
  messages.push(OPEN_BLOCK + body + CLOSE_BLOCK);
  return messages;
}
