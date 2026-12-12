import { useEffect, useMemo, useRef, useState } from 'react';
import { loadEdhrecResearch } from '../lib/edhrecResearch';
import { normalizeCardName } from '../lib/cardIdentity';
import { parse } from '../lib/parser';
import CopyButton from './CopyButton';
import './EdhrecResearch.css';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const ratio = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const comparisonRoles = {
  earlyRamp: 'Ramp at mana value 0–2', draw: 'Card draw and access', interaction: 'Targeted interaction',
  wipe: 'Board wipes', shieldsOthers: 'Protects other permanents', recursion: 'Graveyard recursion',
};

function CardChanges({ title, changes, incoming }) {
  return <section>
    <h4>{title}</h4>
    <ul>{changes.map(change => {
      const name = incoming ? change.in : change.out;
      const evidence = incoming ? change.after : change.before;
      const query = '!' + JSON.stringify(name);
      return <li key={name}>
        <a href={'https://scryfall.com/search?q=' + encodeURIComponent(query)} target="_blank" rel="noreferrer">{name}</a>
        {evidence?.inclusion != null && <small>
          {percent.format(evidence.inclusion)} inclusion{evidence.lift != null && <> · {ratio.format(evidence.lift)}× lift</>}
        </small>}
      </li>;
    })}</ul>
  </section>;
}

function HeatmapSummary({ reference }) {
  const { changes, stats } = reference;
  return <div className="edhrec-summary">
    <p>Bracket {stats.bracket} · {stats.eligibleCount} eligible candidates from {stats.candidateCount} heatmap cards
      {' · '}{stats.landCount} lands{stats.landBackCount > 0 && <> + {stats.landBackCount} spell{stats.landBackCount === 1 ? '' : 's'} with a land back</>}
      {' · '}{stats.gameChangers} Game Changer{stats.gameChangers === 1 ? '' : 's'}{Number.isFinite(stats.gameChangerLimit) && <> of {stats.gameChangerLimit} allowed</>}
    </p>
    {changes.length ? <details>
      <summary>{changes.length} library slot{changes.length === 1 ? '' : 's'} differ{changes.length === 1 ? 's' : ''} from the EDHREC average</summary>
      <div className="edhrec-diff">
        <CardChanges title="In the heatmap reference" changes={changes} incoming />
        <CardChanges title="Only in the average" changes={changes} />
      </div>
    </details> : <p>The full heatmap selection matches the EDHREC average card for card.</p>}
    <details><summary>How cards are selected</summary>
      <p>Every section of this commander’s heatmap contributes candidates. CLC weighs inclusion, lift and the number of decks behind each card. The cohort’s mana curve, land base and card roles guide the choices for the full library.</p>
      <table className="edhrec-roles">
        <caption>Library roles estimated from card text. A card can serve several roles.</caption>
        <thead><tr><th scope="col">Role</th><th scope="col">Heatmap</th><th scope="col">Average</th></tr></thead>
        <tbody>{Object.entries(comparisonRoles).map(([key, label]) => <tr key={key}>
          <th scope="row">{label}</th><td>{stats.roles[key] || 0}</td><td>{stats.averageRoles[key] || 0}</td>
        </tr>)}</tbody>
      </table>
      <p>Review early combos, chained extra turns and how soon the deck can win when judging its bracket at your table. The reference has no measured DTI.</p>
    </details>
  </div>;
}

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
        {(result.reference || result.heatmapReference) && <label>Reference list
          <select value={variant} onChange={event => changeVariant(event.target.value)} disabled={disabled}>
            <option value="heatmap">CLC heatmap reference</option>
            <option value="average" disabled={!result.reference}>EDHREC average deck</option>
          </select>
        </label>}
        {reference ? <>
          {variant === 'heatmap' && <HeatmapSummary reference={reference} />}
          <details><summary>Preview 100-card reference</summary><pre>{reference.text}</pre></details>
          <label>Reference deck name<input value={name} maxLength={200} disabled={disabled || saved}
            onChange={event => setName(event.target.value)} /></label>
          <div className="edhrec-actions">
            <button className="btn btn-primary" type="button" disabled={disabled || saved || !name.trim()} onClick={() => onSave(name.trim(), reference.text)}>
              {saved ? 'Reference saved' : 'Save reference'}
            </button>
            <CopyButton getText={() => reference.text} label="Copy reference" />
          </div>
        </> : <p role="status">{(variant === 'heatmap' && result.heatmapIssue) || result.referenceIssue}</p>}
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
