import { useEffect, useState } from 'react';
import { textChoicePrintings } from './printTextChoices';
import { hasThinWhiteText } from './thinWhiteText';

const AT_ONCE = 3;

/** Printings in this review whose white text is thin enough to print faint. Fills in as pictures are read. */
export function useThinWhiteText(cards, enabled) {
  const [thin, setThin] = useState(() => new Set());
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const pictures = new Map(cards.flatMap(textChoicePrintings).flatMap(({ key, pictures }) => pictures.map(url => [url, key])));
    const waiting = [...pictures];
    async function check() {
      while (waiting.length && !signal.aborted) {
        const [url, key] = waiting.shift();
        const found = await hasThinWhiteText(url, signal);
        if (found && !signal.aborted) setThin(previous => previous.has(key) ? previous : new Set(previous).add(key));
      }
    }
    for (let i = 0; i < AT_ONCE; i++) void check();
    return () => controller.abort();
  }, [cards, enabled]);
  return thin;
}
