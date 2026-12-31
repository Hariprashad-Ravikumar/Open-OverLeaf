import { useCallback, useEffect, useState } from 'react';
import { get } from '../api';
import { Spinner, toast, toastError } from '../components/ui';

/** Something the server knows, with what to show until it is here and when it does not come. */
export function useLoaded<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      get<T>(url).then(
        (d) => (setData(d), setError(null)),
        (e: Error) => setError(e.message),
      ),
    [url],
  );
  useEffect(() => void load(), [load]);
  const wait = error ? (
    <p role="alert">
      Could not load this. {error}{' '}
      <button className="small" onClick={() => void load()}>
        Try again
      </button>
    </p>
  ) : data === null ? (
    <p className="muted" role="status">
      <Spinner /> Loading
    </p>
  ) : null;
  return { data, setData, load, wait };
}

/** Runs one request and says how it went. */
export async function save(fn: () => Promise<unknown>, done: string): Promise<boolean> {
  try {
    await fn();
    toast(done, 'success');
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}
