import { textProfileLabel } from '../lib/printPaper';

const STRENGTHS = { 'light-v1': 'Light', 'medium-v1': 'Medium' };

/** One printing's white text setting. The strength appears only after it is turned on. */
export function PrintCardTextToggle({ printing, paired, cardText, disabled }) {
  const value = cardText.byCard[printing.key], on = cardText.available.includes(value);
  const name = paired ? `${printing.name} (${printing.face})` : printing.name;
  return <div className="print-card-text">
    <label><input type="checkbox" checked={on} disabled={disabled} aria-label={`Thicken white text on ${name}`}
      onChange={event => cardText.onChange([printing.key], event.target.checked ? cardText.available[0] : 'standard')} />Thicken white text{paired && ` · ${printing.face}`}</label>
    {on && cardText.available.length > 1 && <select value={value} disabled={disabled} aria-label={`White text strength for ${name}`}
      onChange={event => cardText.onChange([printing.key], event.target.value)}>
      {cardText.available.map(profile => <option key={profile} value={profile}>{STRENGTHS[profile] ?? textProfileLabel(profile)}</option>)}
    </select>}
  </div>;
}

/** Names cards likely to print faint until the owner decides about them. */
export function ThinWhiteTextNotice({ cards, cardText, disabled }) {
  if (!cards.length) return null;
  // Card names contain commas, so semicolons separate them.
  const names = cards.slice(0, 3).map(card => card.name), more = cards.length - names.length;
  const keys = cards.map(card => card.key);
  return <div className="print-thin-text" role="status">
    <p><strong>Thin white text</strong> may be hard to read in print on {names.join('; ')}{more > 0 && `; and ${more} more`}.</p>
    <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => cardText.onChange(keys, cardText.available[0])}>Thicken {cards.length === 1 ? 'it' : `all ${cards.length}`}</button>
    <button type="button" className="print-text-button" disabled={disabled} onClick={() => cardText.onChange(keys, 'standard')}>Leave as is</button>
  </div>;
}
