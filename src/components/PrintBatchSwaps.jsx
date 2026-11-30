import { useEffect, useState } from 'react';
import { getPrintJobManifest } from '../lib/api';
import { getPrintBatchSwaps } from '../lib/printBatchSwaps';
import { batchSwapMessages, batchSwapSections } from '../lib/printSwapMessages';
import CopyButton from './CopyButton';

function SwapList({ job }) {
  const [swaps, setSwaps] = useState(undefined);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const { id, deckId } = job;

  useEffect(() => {
    const controller = new AbortController();
    getPrintJobManifest(deckId, id, controller.signal).then(manifest => {
      if (controller.signal.aborted) return;
      if (manifest?.jobId !== id) throw new Error('The batch details did not match this batch.');
      setSwaps(getPrintBatchSwaps(manifest));
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [id, deckId, attempt]);

  if (error) return <><p role="alert" className="print-panel-error">{error}</p>
    <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setError(''); setAttempt(attempt + 1); }}>Retry card swaps</button></>;
  if (swaps === undefined) return <p role="status">Loading card swaps…</p>;
  if (swaps === null) return <p>This batch has no saved before-and-after lists.</p>;
  const messages = batchSwapMessages(job, swaps);
  return <>
    <p className="print-panel-meta">{swaps.includeSideboard ? 'Main deck and sideboard combined' : 'Main deck'} · {swaps.totalCopies} {swaps.totalCopies === 1 ? 'copy' : 'copies'} in this batch</p>
    <div className="print-swap-copy">
      {messages.length > 1 && <p>Copy each part into a separate Discord message.</p>}
      {messages.map((message, index) => <CopyButton key={index} getText={() => message}
        label={messages.length === 1 ? 'Copy for Discord' : `Copy part ${index + 1} of ${messages.length}`} />)}
    </div>
    <div className="print-swap-lists">
      {batchSwapSections(swaps).map(({ label, cards, count }) => <section key={label} aria-label={label}>
        <h5>{label} ({count})</h5>
        {count ? <ul>{cards.map(card => <li key={card.displayName}><span className="print-swap-quantity">{card.quantity}×</span> {card.displayName}</li>)}</ul> : <p>None</p>}
      </section>)}
    </div>
  </>;
}

export default function PrintBatchSwaps({ job }) {
  const [open, setOpen] = useState(false);
  return <details className="print-batch-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Card swaps</summary>
    {open && <SwapList key={job.id} job={job} />}
  </details>;
}
