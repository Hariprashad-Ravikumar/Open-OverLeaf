import { useCallback, useEffect, useRef, useState } from 'react';
import { del, get, isOffline, post, type CompileResult, type ProjectInfo } from '../../api';
import { toastError } from '../../components/ui';
import { usePersisted } from '../hooks';
import type { News } from './useEvents';

/** Makes the PDF: when someone asks, and by itself after a pause in the typing. */
export function useCompile(projectId: string, file: string | null, online = true) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<CompileResult | null>(null);
  /** The PDF on screen. `mine` is a preview for this person: one chapter, or without pictures. */
  const [pdf, setPdf] = useState<{ build: string; mine: boolean } | null>(null);
  const [logs, setLogs] = useState(false);
  /** The text changed since the last compile began. */
  const [stale, setStale] = useState(false);
  const [auto, setAuto] = usePersisted('ool.autoCompile', true);
  const [stopOnError, setStopOnError] = usePersisted('ool.stopOnError', false);
  const [only, setOnly] = usePersisted(`ool.only.${projectId}`, false);
  const [draft, setDraft] = usePersisted(`ool.draft.${projectId}`, false);
  /** Goes up when a person asks for a compile, who wants to hear how it went. */
  const [asked, setAsked] = useState(0);
  const now = useRef({ file, auto, only, draft, stopOnError, online });
  now.current = { file, auto, only, draft, stopOnError, online };
  const busy = useRef(false);
  const changed = useRef(false);
  const lastEdit = useRef(0);
  const lastDuration = useRef(0);
  const timer = useRef(0);

  const compile = useCallback(
    async (byItself = false, whole = false) => {
      if (busy.current) return;
      busy.current = true;
      changed.current = false;
      setStale(false);
      setRunning(true);
      try {
        const { file, stopOnError } = now.current;
        const [only, draft] = whole ? [false, false] : [now.current.only, now.current.draft];
        const chapter = only && file && /\.(tex|ltx)$/i.test(file) ? file : undefined;
        const r = await post<CompileResult>(`/api/projects/${projectId}/compile`, { stopOnError, only: chapter, draft });
        setResult(r);
        lastDuration.current = r.durationMs;
        if (r.pdf) setPdf({ build: r.buildId, mine: !!r.part || !!r.draft });
        // With no PDF to show, the log is the useful thing to look at.
        if (r.status === 'error' || r.status === 'timeout') setLogs(true);
        else if (r.status === 'success' && !r.entries.some((e) => e.severity === 'error')) setLogs(false);
      } catch (e) {
        // What nobody asked for fails quietly, and is made up for when the connection is back.
        changed.current ||= isOffline(e);
        setStale(changed.current);
        if (!byItself || !isOffline(e)) toastError(e);
      } finally {
        busy.current = false;
        setRunning(false);
        if (changed.current && now.current.auto) soon();
      }
    },
    [projectId],
  );

  const soon = () => {
    clearTimeout(timer.current);
    if (!now.current.online) return;
    // A document that compiles quickly can follow the typing more closely.
    const wait = lastDuration.current && lastDuration.current < 2500 ? 700 : 1500;
    timer.current = window.setTimeout(() => (Date.now() - lastEdit.current >= wait - 100 ? void compile(true) : soon()), wait);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!online) clearTimeout(timer.current);
    else if (changed.current && now.current.auto && !busy.current) soon();
  }, [online]);

  const edited = useCallback(() => {
    lastEdit.current = Date.now();
    changed.current = true;
    setStale(true);
    if (now.current.auto && !busy.current) soon();
  }, []);

  const latest = useCallback(
    () =>
      get<CompileResult | null>(`/api/projects/${projectId}/compile`).then((r) => {
        if (!r) return false;
        setResult(r);
        if (r.pdf) setPdf({ build: r.buildId, mine: false });
        return true;
      }),
    [projectId],
  );
  /** Shows the last PDF when the project opens, or makes the first one. */
  const start = (p: ProjectInfo) =>
    latest().then(
      (there) => {
        if (there) return;
        if (p.lastCompile?.pdf) setPdf({ build: p.lastCompile.buildId, mine: false });
        else void compile();
      },
      () => {},
    );
  /** Someone else's compile refreshes the pages here too, unless this person looks at a preview of their own. */
  const heard = (ev: News) => {
    if (ev.part) return;
    if (ev.state === 'partial') setPdf({ build: ev.buildId, mine: false });
    else if (ev.state === 'running') setRunning(true);
    else {
      setRunning(false);
      if (!busy.current && !now.current.only && !now.current.draft) latest().catch(() => {});
    }
  };
  /** The connection is back. The end of a compile that began before may have been missed, and only one's own still counts. */
  const back = () => {
    if (busy.current) return;
    setRunning(false);
    if (!now.current.only && !now.current.draft) latest().catch(() => {});
  };
  /** The pages of the whole paper, for whoever reads it: new ones, or the last ones in place of a preview of one chapter. */
  const whole = (make: boolean) =>
    make
      ? compile(true, true)
      : latest().then(
          (there) => (there ? undefined : compile(true, true)),
          () => {},
        );
  const byHand = () => {
    setAsked((n) => n + 1);
    return compile();
  };
  const again =
    <T>(ref: 'only' | 'draft' | 'stopOnError', set: (v: T) => void) =>
    (v: T) => {
      set(v);
      now.current = { ...now.current, [ref]: v };
      void byHand();
    };

  return {
    running,
    result,
    pdf,
    logs,
    setLogs,
    stale,
    auto,
    setAuto,
    stopOnError,
    setStopOnError,
    only,
    setOnly: again<boolean>('only', setOnly),
    draft,
    setDraft: again<boolean>('draft', setDraft),
    asked,
    compile: byHand,
    whole,
    stop: () => void post(`/api/projects/${projectId}/compile/stop`).catch(toastError),
    clean: async () => {
      await del(`/api/projects/${projectId}/cache`).catch(toastError);
      void byHand();
    },
    edited,
    start,
    heard,
    back,
  };
}
export type Compiling = ReturnType<typeof useCompile>;
