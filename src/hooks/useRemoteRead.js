import { useCallback, useEffect, useState } from 'react';

/** Show results only for the current request and refresh attempt. Paged reads can clamp an empty final page. */
export default function useRemoteRead(read, page, setPage, limit) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    read(controller.signal).then(data => {
      if (controller.signal.aborted) return;
      const lastPage = limit && Math.max(1, Math.ceil(data.total / limit));
      if (lastPage && page > lastPage) setPage(lastPage);
      else setResult({ read, attempt, data, loadedAt: Date.now() });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ read, attempt, error: error.message || 'Request failed' });
    });
    return () => controller.abort();
  }, [read, page, setPage, limit, attempt]);

  const current = result?.read === read && result.attempt === attempt ? result : null;
  return { data: current?.data, error: current?.error, loading: !current, loadedAt: current?.loadedAt,
    refresh };
}
