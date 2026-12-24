import { get, run, transaction } from '../db.js';
import { printError } from './printQueuePlan.js';
import { cardTextChoices, TEXT_PROFILES } from './printPaper.js';

// A deck prints at most 250 cards at once. Keep choices for earlier printings, too.
const MAX_SAVED_CHOICES = 1000;
const SAVED_VALUES = ['standard', ...TEXT_PROFILES];

function savedChoices(value) {
  try { return cardTextChoices(JSON.parse(value || '[]'), SAVED_VALUES, MAX_SAVED_CHOICES); }
  catch { return []; } // Unreadable choices must not block printing.
}

function ownedDeck(userId, deckId) {
  const deck = get('SELECT print_text_choices FROM tracked_decks WHERE id = ? AND user_id = ?', [deckId, userId]);
  if (!deck) throw printError('Deck not found', 404);
  return deck;
}

export const savedPrintTextChoices = (userId, deckId) => savedChoices(ownedDeck(userId, deckId).print_text_choices);

/** Each save names only the cards it changes, so another tab's choices for other cards stay. */
export function savePrintTextChoices(userId, deckId, { choices } = {}) {
  const changes = cardTextChoices(choices, SAVED_VALUES);
  if (!changes.length) throw printError('Choose the white text setting for at least one card');
  return transaction(() => {
    const saved = new Map(savedChoices(ownedDeck(userId, deckId).print_text_choices).map(choice => [choice.scryfallId, choice]));
    for (const choice of changes) {
      saved.delete(choice.scryfallId);
      saved.set(choice.scryfallId, choice); // The newest choices are last and outlive the limit.
    }
    const kept = [...saved.values()].slice(-MAX_SAVED_CHOICES);
    run('UPDATE tracked_decks SET print_text_choices = ? WHERE id = ? AND user_id = ?', [JSON.stringify(kept), deckId, userId]);
    return kept;
  });
}
