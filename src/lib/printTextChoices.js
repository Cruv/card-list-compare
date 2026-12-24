import { isDahlePrintPreset, isTextProfile } from './printPaper';
import { textChoicePrinting } from './printSelection';

const PRINTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The printings on a card that can be thickened. A token paired with another one has two. */
export function textChoicePrintings(card) {
  const printings = new Map();
  for (const face of card.faces || []) {
    const key = textChoicePrinting(card, face);
    if (!key) continue;
    if (!printings.has(key)) printings.set(key, { key, face: face.face, name: face.sourceFace && face.name || card.displayName, pictures: [] });
    if (face.thumbnailUrl) printings.get(key).pictures.push(face.thumbnailUrl);
  }
  return [...printings.values()];
}

export const textChoicesByCard = (choices = []) => Object.fromEntries(choices.map(({ scryfallId, textProfile }) => [scryfallId, textProfile]));

/** The thickened cards of this batch, in the order the server saves them. */
export function printTextChoices(plan, byCard, available) {
  const keys = new Set((plan?.resolvedCards || []).flatMap(textChoicePrintings).map(printing => printing.key));
  return [...keys].filter(key => available.includes(byCard[key])).sort()
    .map(scryfallId => ({ scryfallId, textProfile: byCard[scryfallId] }));
}

export function validTextChoices({ textChoices, textProfile, printPreset, queueOnReady }) {
  return textChoices === undefined || (isDahlePrintPreset(printPreset) && textProfile === undefined && queueOnReady !== true
    && Array.isArray(textChoices) && textChoices.length > 0 && textChoices.length <= 250
    && textChoices.every(choice => PRINTING_ID.test(choice?.scryfallId) && isTextProfile(choice.textProfile)));
}

export const sameTextChoices = (left = [], right = []) => left.length === right.length
  && left.every(({ scryfallId, textProfile }, index) => scryfallId === right[index].scryfallId && textProfile === right[index].textProfile);
