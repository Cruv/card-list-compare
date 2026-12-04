import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalLayer } from '../lib/useModalLayer';
import { getSnapshot } from '../lib/api';
import { printTokenSourceCards } from '../lib/printTokenSelection';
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

export default function PrintTokenPicker({ source, onAdd, onClose }) {
  const panel = useRef(null);
  const heading = useId();
  useModalLayer(onClose, { containerRef: panel });
  const [query, setQuery] = useState('');
  const [allPrintings, setAllPrintings] = useState(false);
  const [request, setRequest] = useState(source ? { related: true } : null);
  const [response, setResponse] = useState(null);
  const [chosen, setChosen] = useState(new Map());
  const [applyError, setApplyError] = useState('');
  const result = response?.request === request ? response : null;
  const selections = [...chosen.values()];
  const total = selections.reduce((sum, item) => sum + item.quantity, 0);
  const invalid = total > 250 || selections.some(item => !Number.isInteger(item.quantity) || item.quantity < 1);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => controller.abort(), 30000);
    const options = { signal: controller.signal, allPrintings: request.allPrintings };
    const lookup = request.related ? relatedChoices(source, controller.signal) : searchPrintTokens(request.query, request.page, options);
    lookup.then(data => { if (active) setResponse({ request, ...data }); })
      .catch(error => {
        if (active) setResponse({ request, error: controller.signal.aborted ? 'Loading tokens timed out. Try again.' : error.message });
      }).finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [request, source]);

  function setQuantity(token, quantity) {
    setApplyError('');
    setChosen(previous => {
      const next = new Map(previous);
      if (Number.isFinite(quantity) && quantity !== 0) next.set(token.id, { token, quantity });
      else next.delete(token.id);
      return next;
    });
  }

  function search(event) {
    event.preventDefault();
    if (query.trim()) setRequest({ query: query.trim(), allPrintings, page: 1 });
  }

  function apply() {
    try { onAdd(selections); }
    catch (error) { setApplyError(error.message); }
  }

  return createPortal(<div className="print-art-picker-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="print-art-picker print-token-picker" role="dialog" aria-modal="true" aria-labelledby={heading} tabIndex={-1} ref={panel}>
      <header><div><h2 id={heading}>Add tokens</h2><p>Set a copy count for each token printing you want.</p></div>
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
        <ul>{result?.choices?.map(token => {
          const printing = `${token.setCode.toUpperCase()} #${token.collectorNumber}`;
          const stats = token.power !== '' && token.toughness !== '' ? `${token.power}/${token.toughness}` : '';
          return <li key={token.id}>
            <div className="print-art-picker-faces">{token.faces.map(face => <figure key={face.face}><img loading="lazy" src={face.url} alt={`${face.name} · ${face.face} artwork`} /></figure>)}</div>
            <strong>{token.name}</strong>
            <p>{[token.colors.map(color => COLOR_NAMES[color] || color).join(' / ') || 'Colorless', stats, token.typeLine].filter(Boolean).join(' · ')}</p>
            {token.oracleText && <p>{token.oracleText}</p>}
            <p>{token.setName} · {printing}</p>
            {token.creators.length > 0 && <p>From {token.creators.join(', ')}</p>}
            <label className="print-list-name">Copies<input type="number" min="0" max="250" step="1" inputMode="numeric"
              aria-label={`Copies of ${token.name} (${printing})`} value={chosen.get(token.id)?.quantity ?? ''} placeholder="0"
              onChange={event => setQuantity(token, event.target.valueAsNumber)} /></label>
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
          <ul>{selections.map(({ token, quantity }) => <li key={token.id}>{quantity}× {token.name} ({token.setCode.toUpperCase()} #{token.collectorNumber}) <button type="button" className="print-text-button" onClick={() => setQuantity(token, 0)} aria-label={`Remove ${token.name} (${token.setCode.toUpperCase()} #${token.collectorNumber})`}>Remove</button></li>)}</ul>
        </details>}
        {invalid && <p role="alert">Choose positive whole quantities, up to 250 copies per batch.</p>}
        {applyError && <p role="alert">{applyError}</p>}
        <button type="button" className="btn btn-primary" disabled={invalid || !total} onClick={apply}>{total > 0 ? `Add ${total} ${total === 1 ? 'token' : 'tokens'}` : 'Add selected tokens'}</button>
      </footer>
    </section>
  </div>, document.body);
}
