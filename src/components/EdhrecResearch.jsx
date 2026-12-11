import { useEffect, useMemo, useRef, useState } from 'react';
import { loadEdhrecResearch } from '../lib/edhrecResearch';
import { normalizeCardName } from '../lib/cardIdentity';
import { parse } from '../lib/parser';
import CopyButton from './CopyButton';
import './EdhrecResearch.css';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const ratio = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function ResearchBlock({ block, referenceNames }) {
  return <div className="edhrec-block">
    <details>
      <summary>{block.label} <span>({block.count})</span></summary>
      <table>
        <thead><tr><th scope="col">Card</th><th scope="col">Inclusion</th><th scope="col">Lift</th></tr></thead>
        <tbody>{block.cards.map(card => <tr key={card.name}>
          <th scope="row">{card.name}{referenceNames.has(normalizeCardName(card.name)) &&
            <small>In reference</small>}</th>
          <td>{card.inclusion == null ? '—' : <>{percent.format(card.inclusion)}
            <meter className="edhrec-inclusion" min="0" max="1" value={card.inclusion} aria-hidden="true" /></>}
            {card.decks != null && card.eligibleDecks != null &&
              <small>{card.decks.toLocaleString()} / {card.eligibleDecks.toLocaleString()}</small>}</td>
          <td>{card.lift == null ? '—' : ratio.format(card.lift) + '×'}</td>
        </tr>)}</tbody>
      </table>
    </details>
    <CopyButton getText={() => block.text} ariaLabel={'Copy ' + block.label} />
  </div>;
}

export default function EdhrecResearch({ disabled, lastSaved, onSave }) {
  const [input, setInput] = useState('');
  const [bracket, setBracket] = useState('upgraded');
  const [budget, setBudget] = useState('expensive');
  const [theme, setTheme] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState('');
  const [variant, setVariant] = useState('heatmap');
  const active = useRef(null);
  const isLink = /^(?:https?:\/\/|(?:www\.)?edhrec\.com\/)/i.test(input.trim());
  useEffect(() => () => active.current?.abort(), []);

  const reference = variant === 'heatmap' ? result?.heatmapReference : result?.reference;
  const saved = !!reference && lastSaved?.deckText === reference.text && lastSaved.name === name.trim();
  const referenceNames = useMemo(() => {
    if (!reference) return new Set();
    return new Set([...parse(reference.text).mainboard.values()].map(card => normalizeCardName(card.displayName)));
  }, [reference]);

  function clearResults() {
    active.current?.abort();
    setResult(null);
    setError('');
    setLoading(false);
  }

  async function generate(event) {
    event.preventDefault();
    clearResults();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    try {
      const research = await loadEdhrecResearch(input.trim(), { bracket, budget, theme: theme.trim(), signal: controller.signal });
      if (controller.signal.aborted) return;
      setResult(research);
      setVariant('heatmap');
      setName(('Heatmap · ' + research.title).slice(0, 200));
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause.message || 'Could not load EDHREC research. Try again.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function changeVariant(value) {
    setVariant(value);
    setName(((value === 'heatmap' ? 'Heatmap · ' : 'EDHREC average · ') + result.title).slice(0, 200));
  }

  return <div className="edhrec-research">
    <form className="add-decks-form" onSubmit={generate}>
      <label>Commander name or EDHREC URL
        <input value={input} autoComplete="off" spellCheck={false} maxLength={2000} disabled={disabled} required
          placeholder="Giada, Font of Hope" onChange={event => { clearResults(); setInput(event.target.value); }} />
      </label>
      {isLink ? <p>Using the filters in your EDHREC link.</p> : <div className="edhrec-filters">
        <label>Commander bracket
          <select value={bracket} disabled={disabled} onChange={event => { clearResults(); setBracket(event.target.value); }}>
            <option value="core">2 · Core</option>
            <option value="upgraded">3 · Upgraded</option>
            <option value="optimized">4 · Optimized</option>
          </select>
        </label>
        <label>EDHREC budget
          <select value={budget} disabled={disabled} onChange={event => { clearResults(); setBudget(event.target.value); }}>
            <option value="">Any budget</option>
            <option value="budget">Budget</option>
            <option value="expensive">Expensive</option>
          </select>
        </label>
        <label className="edhrec-theme">EDHREC theme (optional)
          <input value={theme} maxLength={100} disabled={disabled} placeholder="Angels, Deserts, +1/+1 Counters…"
            onChange={event => { clearResults(); setTheme(event.target.value); }} />
        </label>
      </div>}
      <button className="btn btn-primary" type="submit" disabled={disabled || loading || !input.trim()}>Generate reference</button>
    </form>
    {loading && <p role="status">Loading the EDHREC deck and card rankings…</p>}
    {error && <p role="alert" className="add-decks-error">{error}</p>}
    {result && <>
      <section className="edhrec-reference">
        <h3>{result.title}</h3>
        <p className="edhrec-source">{result.deckCount != null && <>{result.deckCount.toLocaleString()} decks · </>}
          <a href={result.sourceUrl} target="_blank" rel="noreferrer">EDHREC recommendations</a> · <a href={result.averageUrl} target="_blank" rel="noreferrer">Average deck</a></p>
        {reference ? <>
          <label>Reference list
            <select value={variant} onChange={event => changeVariant(event.target.value)} disabled={disabled}>
              <option value="heatmap">CLC heatmap reference</option>
              <option value="average">EDHREC average deck</option>
            </select>
          </label>
          {variant === 'heatmap' && <div>
            {reference.changes.length
              ? <><p>Swaps from the EDHREC average</p>
                <ul className="edhrec-swaps">{reference.changes.map(swap => <li key={swap.out}>
                  {swap.out} → <strong>{swap.in}</strong>
                  <small>Inclusion {percent.format(swap.before.inclusion)} → {percent.format(swap.after.inclusion)} · Lift {ratio.format(swap.before.lift)}× → {ratio.format(swap.after.lift)}×</small>
                </li>)}</ul></>
              : <p>The average deck is the heatmap reference for this cohort. No swaps met the criteria.</p>}
            <details><summary>How cards are selected</summary>
              <p>CLC starts with the cohort’s average deck. Up to three Top Cards or High Lift cards can replace cards of the same type when more evidence supports them on both inclusion and lift. The comparison preserves lands, commanders and shared commander creature types, and caps each swap at the outgoing card’s mana value. This reference has no measured DTI.</p>
            </details>
          </div>}
          <details><summary>Preview 100-card reference</summary><pre>{reference.text}</pre></details>
          <label>Reference deck name<input value={name} maxLength={200} disabled={disabled || saved}
            onChange={event => setName(event.target.value)} /></label>
          <div className="edhrec-actions">
            <button className="btn btn-primary" type="button" disabled={disabled || saved || !name.trim()} onClick={() => onSave(name.trim(), reference.text)}>
              {saved ? 'Reference saved' : 'Save reference'}
            </button>
            <CopyButton getText={() => reference.text} label="Copy reference" />
          </div>
        </> : <p role="status">{result.referenceIssue}</p>}
      </section>
      {result.warnings.map(warning => <p key={warning} role="status">{warning}</p>)}
      <section className="edhrec-pool">
        <h3>Commander heatmap</h3>
        <p>{result.cardCount} unique candidates. Inclusion is the share of eligible decks playing a card. Lift compares inclusion with EDHREC’s baseline.</p>
        {result.blocks.map(block => <ResearchBlock key={block.label} block={block} referenceNames={referenceNames} />)}
      </section>
    </>}
  </div>;
}
