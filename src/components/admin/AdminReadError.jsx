export default function AdminReadError({ label, error, retry }) {
  return <div role="alert">Could not load {label}. {error}{' '}
    <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>Retry</button>
  </div>;
}
