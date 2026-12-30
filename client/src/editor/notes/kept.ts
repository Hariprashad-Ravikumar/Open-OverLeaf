import { useCallback, useState } from 'react';

/** What someone has typed and not sent, kept for this tab, so that a reload or a closed card doesn't lose it. */
export function readKept<T>(key: string): T | null {
  try {
    const s = sessionStorage.getItem(`ool.kept.${key}`);
    return s === null ? null : (JSON.parse(s) as T);
  } catch {
    return null;
  }
}
/** Null forgets it. */
export function keep(key: string, value: unknown) {
  try {
    if (value === null) sessionStorage.removeItem(`ool.kept.${key}`);
    else sessionStorage.setItem(`ool.kept.${key}`, JSON.stringify(value));
  } catch {
    /* Storage is full or off. The words still stand on the page. */
  }
}

/** State like that. Without a key nothing is kept. What counts as empty is not worth keeping. */
export function useKept<T>(key: string | undefined, initial: T, empty: (v: T) => boolean): [T, (v: T) => void] {
  const [value, set] = useState<T>(() => (key ? readKept<T>(key) : null) ?? initial);
  const change = useCallback(
    (v: T) => {
      set(v);
      if (key) keep(key, empty(v) ? null : v);
    },
    [key],
  );
  return [value, change];
}
