import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, get } from '../../api';
import { outlineOf, type OutlineEntry } from '../outline';

/**
 * The contents of the paper through all its files. Until the server has answered, or when it can't,
 * they are those of the open file.
 */
export function useOutline(projectId: string, file: string | null, text: string, version: number, build: string | null): OutlineEntry[] {
  const [paper, setPaper] = useState<OutlineEntry[] | null>(null);
  const missing = useRef(false);
  useEffect(() => {
    if (missing.current) return;
    const stop = new AbortController();
    // The first time at once, later after a pause in the typing.
    const t = setTimeout(
      () =>
        get<OutlineEntry[]>(`/api/projects/${projectId}/outline`, stop.signal).then(
          (list) => setPaper(Array.isArray(list) ? list : null),
          (e) => {
            if (e instanceof ApiError && e.status === 404) missing.current = true;
          },
        ),
      paper ? 1200 : 0,
    );
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [projectId, text, version, build]);
  const own = useMemo(() => (file && /\.(tex|ltx)$/i.test(file) ? outlineOf(text, file) : []), [text, file]);
  return paper?.length ? paper : own;
}
