import { describe, expect, it } from 'vitest';
import { batchSwapMessages } from './printSwapMessages.js';

const job = { id: '12345678-abcd', deckName: 'My deck' };
const card = (displayName, quantity = 1) => ({ displayName, quantity });
const swaps = { cardsIn: [], cardsOut: [], missing: [], extras: [], totalCopies: 0, includeSideboard: false };

describe('Discord copy for a saved batch', () => {
  it('shows named counts and keeps deck swaps distinct from the batch contents', () => {
    expect(batchSwapMessages(job, { ...swaps, cardsIn: [card('Blade', 2), card('Swamp')], cardsOut: [card('Island')],
      extras: [card('Blade')], missing: [card('Swamp')], totalCopies: 3, includeSideboard: true })).toEqual([
      '```text\nMy deck\nBatch 12345678 · 3 copies · Main deck + sideboard\n\nIn (3)\n+ 2 Blade\n+ 1 Swamp\n\nOut (1)\n- 1 Island\n\nOther copies in this batch (1)\n1 Blade\n\nIncoming copies to supply (1)\n1 Swamp\n```',
    ]);
  });

  it('keeps long comparisons in separate, complete code blocks without splitting ordinary card lines', () => {
    const cardsOut = Array.from({ length: 100 }, (_, index) => card(`Retired card number ${index}`));
    const messages = batchSwapMessages(job, { ...swaps, cardsOut });
    expect(messages.length).toBeGreaterThan(1);
    for (const message of messages) {
      expect(message.length).toBeLessThanOrEqual(2000);
      expect(message).toMatch(/^```text\n[\s\S]+\n```$/);
    }
    expect(messages[1]).toMatch(/^```text\nBatch 12345678\n\nOut \(100\)\n- 1 Retired/);
    const lines = messages.flatMap(message => message.slice(8, -4).split('\n'));
    expect(lines.filter(line => line.startsWith('- '))).toEqual(cardsOut.map(({ displayName }) => `- 1 ${displayName}`));
    expect(lines).toContain('In (0)');
  });

  it('retains very long custom names and keeps pasted Markdown inside its code block', () => {
    const name = '🃏'.repeat(2100) + '```';
    const blocks = batchSwapMessages({ ...job, deckName: 'A\n```\nB' }, { ...swaps, cardsIn: [card(name)] });
    const bodies = blocks.map(block => {
      expect(block.length).toBeLessThanOrEqual(2000);
      const body = block.slice(8, -4);
      expect(body).not.toContain('```');
      expect(body).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
      return body;
    });
    const cardText = bodies.map(body => body.slice(body.indexOf('In (1)\n') + 'In (1)\n'.length).split('\n\nOut (0)')[0]).join('');
    expect(cardText.replaceAll('\u200b', '')).toBe('+ 1 ' + name);
  });
});
