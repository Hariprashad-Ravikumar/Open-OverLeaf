import { useCallback, useEffect, useRef, useState } from 'react';
import type { PagesAge } from '../../../../shared/notes';
import { dayOf } from '../../../../shared/outcome';
import { get } from '../../api';
import type { Compiling } from '../shell/useCompile';

const EVERY = 60_000;
/** While someone reads, pages that are a moment old are no news: the next ones are on their way. */
const YOUNG = 90_000;

/** "23 December", or the hour for pages from today. */
function fromWhen(at: number, now: number): string {
  if (new Date(at).toDateString() !== new Date(now).toDateString()) return dayOf(at, now);
  return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
/** What stands above pages that are older than the text. */
export function sayAge(at: number, state: 'making' | 'failed' | 'waiting', now = Date.now()): string {
  const more = { making: ', and new pages are being made.', failed: ', and TeX could not make new pages from it.', waiting: '.' };
  return `These pages are from ${fromWhen(at, now)}. The text has changed since${more[state]}`;
}

/**
 * Whoever opens the pages reads the text as it is now: when it is newer than the pages, the whole paper is made again. Until
 * then, and when it changes later, the answer says so in a sentence.
 */
export function useAge(projectId: string, c: Compiling): string | null {
  const [age, setAge] = useState<PagesAge | null>(null);
  /** Pages were made once since these were opened. */
  const made = useRef(false);
  const [opening, setOpening] = useState(true);
  const ask = useCallback(
    () =>
      void get<PagesAge>(`/api/projects/${projectId}/pages`).then(
        (a) => setAge(a?.at ? a : null),
        () => {},
      ),
    [projectId],
  );
  // A preview of one chapter belongs to Write.
  useEffect(() => {
    if (c.pdf?.mine && !c.running) void c.whole(false);
  }, [c.pdf?.mine, c.running]);
  const build = c.pdf?.mine ? null : c.pdf?.build;
  useEffect(() => {
    if (!build || c.running) return;
    ask();
    const look = () => document.visibilityState === 'visible' && ask();
    const timer = setInterval(look, EVERY);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [build, c.running, ask]);
  useEffect(() => {
    if (!age || c.running) return;
    if (!age.old || made.current) return setOpening(false);
    made.current = true;
    void c.whole(true);
  }, [age, c.running]);
  if (!age?.old || !age.at) return null;
  if (c.running) return sayAge(age.at, 'making');
  const failed = made.current && !opening && (c.result?.status === 'error' || c.result?.status === 'timeout');
  if (failed) return sayAge(age.at, 'failed');
  return opening || Date.now() - age.at > YOUNG ? sayAge(age.at, 'waiting') : null;
}

/** What someone had read before, when the text has changed since. This device remembers when they last looked, for those who never say that they are done. */
export function useSince(projectId: string, on: boolean, version: unknown): { version: string; at: number } | null {
  const [since, setSince] = useState<{ version: string; at: number } | null>(null);
  const key = `ool.read.${projectId}`;
  const [last] = useState(() => localStorage.getItem(key) ?? '');
  useEffect(() => {
    if (!on) return;
    const keep = () => localStorage.setItem(key, String(Date.now()));
    const hide = () => document.visibilityState === 'hidden' && keep();
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      keep();
    };
  }, [on, key]);
  useEffect(() => {
    if (!on) return;
    get<{ version: string; at: number } | null>(`/api/projects/${projectId}/since?at=${last}`).then(setSince, () => {});
  }, [on, projectId, version]);
  return on ? since : null;
}
