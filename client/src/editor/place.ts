import { useEffect, useRef } from 'react';
import { navigate, place as placeNow, useLocation } from '../router';

/** Where in a project a link leads: a file, a comment thread in it, or something to open beside it. */
export interface Place {
  file: string | null;
  thread: string | null;
  open: 'chat' | 'suggestions' | 'share' | 'outcome' | null;
}

export function readPlace(loc: string): Place | null {
  const [path, query] = loc.split('?');
  if (!query || !path.startsWith('/project/')) return null;
  const q = new URLSearchParams(query);
  const open = q.get('open');
  const known = open === 'chat' || open === 'suggestions' || open === 'share' || open === 'outcome';
  const place: Place = { file: q.get('file'), thread: q.get('thread'), open: known ? open : null };
  return place.file || place.thread || place.open ? place : null;
}

/** The address without the place. The mode stays in it. */
export function withoutPlace(loc: string): string {
  const [path, query] = loc.split('?');
  const q = new URLSearchParams(query);
  for (const k of ['file', 'thread', 'open']) q.delete(k);
  return q.size ? `${path}?${q}` : path;
}

/** Goes to the place in the address once the project is there. The place leaves the address afterwards, so a reload stays put. */
export function usePlace(ready: boolean, go: (p: Place) => void) {
  const loc = useLocation();
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    const place = ready ? readPlace(loc) : null;
    if (!place) return;
    navigate(withoutPlace(placeNow()), true);
    goRef.current(place);
  }, [ready, loc]);
}
