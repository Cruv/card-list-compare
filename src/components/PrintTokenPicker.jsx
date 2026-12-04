import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalLayer } from '../lib/useModalLayer';
import { getSnapshot } from '../lib/api';
import { printTokenSourceCards } from '../lib/printTokenSelection';
import { canPairPrintTokens, editPrintTokenPair, suggestPrintTokenPairs } from '../lib/printTokenPairs';
import { relatedPrintTokens, searchPrintTokens } from '../lib/printTokens';
import './PrintArtPicker.css';

const COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };

async function relatedChoices(source, signal) {
  let cards = source.cards;
  if (!cards) {
    const text = source.deckId
      ? (await getSnapshot(source.deckId, source.snapshotId, signal)).snapshot.deck_text
      : source.text;
    cards = printTokenSourceCards(text, source.includeSideboard);
  }
  return { choices: await relatedPrintTokens(cards, { signal }), hasMore: false };
}

const tokenPrinting = token => `${token.setCode.toUpperCase()} #${token.collectorNumber}`;
const tokenLabel = token => `${token.faces[0].name} (${tokenPrinting(token)})`;

function TokenPairOptions({ pair, edit, tokens, onEdit }) {
  const front = tokenLabel(pair.front);
  const options = [...new Map([...tokens, ...(pair.back ? [pair.back] : [])].map(token => [token.id, token])).values()]
    .filter(token => canPairPrintTokens(pair.front, token));
  const back = pair.back ? tokenLabel(pair.back) : pair.nativeBack ? pair.front.faces[1].name : 'Single-sided';
  return <li>
    <strong>{pair.quantity}×</strong>
    <dl><div><dt>Front</dt><dd>{front}</dd></div><div><dt>Back</dt><dd>{back}</dd></div></dl>
    {!pair.back && !pair.nativeBack && <p>Search for a different token to add a back.</p>}
    {options.length > 0 && <label className="print-list-name">Choose back<select aria-label={`Back for ${front}`} value={edit?.back?.id || ''} onChange={event => {
      const replacement = options.find(token => token.id === event.target.value);
      onEdit(pair.key, replacement && { front: pair.front, back: replacement });
    }}><option value="">Use automatic pairing</option>
      {options.map(token => <option key={token.id} value={token.id}>{tokenLabel(token)}</option>)}
    </select></label>}
    {pair.back && <button type="button" className="btn btn-secondary btn-sm" aria-label={`Swap sides of ${front} and ${back}`}
      onClick={() => onEdit(pair.key, { front: pair.back, back: pair.front })}>Swap sides</button>}
  </li>;
}

export default function PrintTokenPicker({ source, tokensOnly = false, initialSelections = [], initialDoubleSided = true,
  initialPairEdits = {}, initialPairCandidates = [], onAdd, onClose }) {
  const panel = useRef(null);
  const heading = useId();
  useModalLayer(onClose, { containerRef: panel });
  const [query, setQuery] = useState('');
  const [allPrintings, setAllPrintings] = useState(false);
  const [request, setRequest] = useState(source ? { related: true } : null);
  const [response, setResponse] = useState(null);
  const [chosen, setChosen] = useState(() => new Map(initialSelections.map(selection => [selection.token.id, selection])));
  const [doubleSided, setDoubleSided] = useState(initialDoubleSided);
  const [pairEdits, setPairEdits] = useState(initialPairEdits);
  const [pairCandidates, setPairCandidates] = useState(() => new Map(initialPairCandidates.map(token => [token.id, token])));
  const [applyError, setApplyError] = useState('');
  const result = response?.request === request ? response : null;
  const shown = result?.choices || [];
  const selections = [...chosen.values()];
  const total = selections.reduce((sum, item) => sum + (item.quantity ?? 0), 0);
  const invalidQuantities = total > (doubleSided ? 500 : 250)
    || selections.some(item => !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 250);
  const suggestions = invalidQuantities ? [] : suggestPrintTokenPairs(selections, [...pairCandidates.values()], doubleSided);
  const pairs = suggestions.map(pair => doubleSided ? editPrintTokenPair(pair, pairEdits[pair.key]) : pair);
  const physicalCount = pairs.reduce((sum, pair) => sum + pair.quantity, 0);
  const invalid = invalidQuantities || physicalCount > 250;
  const pairChoices = [...selections.map(({ token }) => token), ...shown];
  const action = tokensOnly ? 'Review' : 'Add';

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => controller.abort(), 30000);
    const options = { signal: controller.signal, allPrintings: request.allPrintings };
    const lookup = request.related ? relatedChoices(source, controller.signal) : searchPrintTokens(request.query, request.page, options);
    lookup.then(data => {
      if (!active) return;
      setResponse({ request, ...data });
      setPairCandidates(previous => new Map([...previous, ...data.choices.map(token => [token.id, token])]));
    })
      .catch(error => {
        if (active) setResponse({ request, error: controller.signal.aborted ? 'Loading tokens timed out. Try again.' : error.message });
      }).finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [request, source]);

  function selectTokens(tokens, selected) {
    setApplyError('');
    setChosen(previous => {
      const next = new Map(previous);
      for (const token of tokens) {
        if (!selected) next.delete(token.id);
        else if (!next.has(token.id)) next.set(token.id, { token, quantity: 1 });
      }
      return next;
    });
  }

  function setQuantity(token, quantity) {
    setApplyError('');
    setChosen(previous => new Map(previous).set(token.id, { token, quantity: Number.isFinite(quantity) ? quantity : null }));
  }

  function search(event) {
    event.preventDefault();
    if (query.trim()) setRequest({ query: query.trim(), allPrintings, page: 1 });
  }

  function apply() {
    const savedEdits = Object.fromEntries(pairs.filter(pair => pairEdits[pair.key]).map(pair => [pair.key, pairEdits[pair.key]]));
    const savedCandidates = new Map(suggestions.filter(pair => pair.back && !chosen.has(pair.back.id)).map(pair => [pair.back.id, pair.back]));
    try { onAdd(selections, { doubleSided, pairs, pairEdits: savedEdits, pairCandidates: [...savedCandidates.values()] }); }
    catch (error) { setApplyError(error.message); }
  }

  function updatePair(key, value) {
    setApplyError('');
    setPairEdits(previous => {
      const next = { ...previous };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  }

  return createPortal(<div className="print-art-picker-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="print-art-picker print-token-picker" role="dialog" aria-modal="true" aria-labelledby={heading} tabIndex={-1} ref={panel}>
      <header><div><h2 id={heading}>{tokensOnly ? 'Print tokens only' : 'Add tokens'}</h2><p>Each selected printing starts at one copy.</p></div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>Cancel</button></header>
      <form className="print-token-search" onSubmit={search}>
        <label className="print-list-name">Search tokens<input type="search" value={query} maxLength={200} placeholder="Treasure, Soldier, Clue…" onChange={event => setQuery(event.target.value)} /></label>
        <button className="btn btn-secondary" disabled={!query.trim()}>Search</button>
        <label className="print-panel-check"><input type="checkbox" checked={allPrintings} onChange={event => {
          const checked = event.target.checked;
          setAllPrintings(checked);
          if (request?.query && request.query === query.trim()) setRequest({ query: request.query, page: 1, allPrintings: checked });
        }} />Show all printings</label>
      </form>
      <div className="print-art-picker-results print-token-results">
        {(source || request) && <div className="print-token-results-heading">
          <h3>{request?.related ? 'Related tokens' : 'Search results'}</h3>
          {source && !request?.related && <button className="print-text-button" type="button" onClick={() => setRequest({ related: true })}>Show related tokens</button>}
        </div>}
        {request && !result && <p role="status">Loading tokens…</p>}
        {result?.error && <div role="alert"><p>{result.error}</p><button className="btn btn-secondary btn-sm" type="button" onClick={() => setRequest({ ...request })}>Retry tokens</button></div>}
        {result?.choices?.length === 0 && <p role="status">{request.related ? 'No related tokens found. Search by token name.' : 'No matching token printings found.'}</p>}
        {shown.length > 0 && <div className="print-token-bulk-actions" role="group" aria-label="Select token results">
          <button type="button" className="btn btn-secondary btn-sm" disabled={shown.every(token => chosen.has(token.id))} onClick={() => selectTokens(shown, true)}>Select all shown</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={shown.every(token => !chosen.has(token.id))} onClick={() => selectTokens(shown, false)}>Clear shown</button>
        </div>}
        <ul>{shown.map(token => {
          const printing = tokenPrinting(token);
          const stats = token.power !== '' && token.toughness !== '' ? `${token.power}/${token.toughness}` : '';
          const selection = chosen.get(token.id);
          return <li key={token.id} className={selection ? 'print-token-choice-selected' : undefined}>
            <label className="print-panel-check print-token-choice"><input type="checkbox" checked={Boolean(selection)} aria-label={`Select ${token.name} (${printing})`}
              onChange={event => selectTokens([token], event.target.checked)} />Select</label>
            <div className="print-art-picker-faces">{token.faces.map(face => <figure key={face.face}><img loading="lazy" src={face.url} alt={`${face.name} · ${face.face} artwork`} /></figure>)}</div>
            <strong>{token.name}</strong>
            <p>{[token.colors.map(color => COLOR_NAMES[color] || color).join(' / ') || 'Colorless', stats, token.typeLine].filter(Boolean).join(' · ')}</p>
            {token.oracleText && <p>{token.oracleText}</p>}
            <p>{token.setName} · {printing}</p>
            {token.creators.length > 0 && <p>From {token.creators.join(', ')}</p>}
            {selection && <label className="print-list-name">Copies<input type="number" min="1" max="250" step="1" inputMode="numeric"
              aria-label={`Copies of ${token.name} (${printing})`} value={selection.quantity ?? ''}
              onChange={event => setQuantity(token, event.target.valueAsNumber)} /></label>}
          </li>;
        })}</ul>
        {result?.choices && (request.page > 1 || result.hasMore) && <nav aria-label="Token result pages">
          <button type="button" className="btn btn-secondary btn-sm" disabled={request.page <= 1} onClick={() => setRequest({ ...request, page: request.page - 1 })}>Previous page</button>
          <span>Page {request.page}</span>
          <button type="button" className="btn btn-secondary btn-sm" disabled={!result.hasMore} onClick={() => setRequest({ ...request, page: request.page + 1 })}>Next page</button>
        </nav>}
      </div>
      <footer>
        {selections.length > 0 && <details className="print-token-selected"><summary>Selected printings ({selections.length})</summary>
          <ul>{selections.map(({ token, quantity }) => <li key={token.id}>{quantity}{quantity != null && '× '} {token.name} ({token.setCode.toUpperCase()} #{token.collectorNumber}) <button type="button" className="print-text-button" onClick={() => selectTokens([token], false)} aria-label={`Remove ${token.name} (${token.setCode.toUpperCase()} #${token.collectorNumber})`}>Remove</button></li>)}</ul>
        </details>}
        <label className="print-panel-check"><input type="checkbox" checked={doubleSided} onChange={event => { setDoubleSided(event.target.checked); setApplyError(''); }} />Print tokens double-sided</label>
        {doubleSided && physicalCount > 0 && <details className="print-token-pairings">
          <summary>Customize fronts and backs <span>· {physicalCount} {physicalCount === 1 ? 'card' : 'cards'}</span></summary>
          <p>Pairs are assigned automatically. Choosing a different back replaces that side of the pair.</p>
          <ul>{pairs.map(pair => <TokenPairOptions key={pair.key} pair={pair} edit={pairEdits[pair.key]} tokens={pairChoices} onEdit={updatePair} />)}</ul>
        </details>}
        {invalid && <p role="alert">Choose positive whole quantities that fit on up to 250 physical cards.</p>}
        {applyError && <p role="alert">{applyError}</p>}
        <button type="button" className="btn btn-primary" disabled={invalid || !physicalCount} onClick={apply}>{physicalCount > 0 ? `${action} ${physicalCount} ${physicalCount === 1 ? 'token' : 'tokens'}` : `${action} selected tokens`}</button>
      </footer>
    </section>
  </div>, document.body);
}
