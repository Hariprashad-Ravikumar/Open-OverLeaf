import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { filesInOrder } from '../../../../shared/outline';
import { parseBib, plain } from '../../../../shared/bibtex';
import { languageName } from '../../../../shared/spelling';
import { get, type ProjectInfo, type TreeEntry } from '../../api';
import { keys, toast } from '../../components/ui';
import type { CodeEditorHandle } from '../CodeEditor';
import { usePersisted } from '../hooks';
import type { Command } from '../Palette';
import { Checker, type CheckerState } from './checker';
import type { PaperMark } from './lint';
import { proseIn, type PlacedMark, type ProseHost } from './marks';

/** How someone wants their writing checked. It stays in their browser. */
export interface ProsePrefs {
  on: boolean;
  passive?: boolean;
  /** On unless someone turned it off. */
  long?: boolean;
  /** What was put away: the rule and the words. */
  off?: string[];
}
export const NO_PROSE: ProsePrefs = { on: false };

interface Page {
  project: ProjectInfo | null;
  projectId: string;
  file: string | null;
  tree: TreeEntry[];
  /** Another one when files changed that nobody typed in here. */
  version: string;
  prefs: ProsePrefs;
  setPrefs: (p: ProsePrefs) => void;
  editor: RefObject<CodeEditorHandle | null>;
  inText: (act: (ed: CodeEditorHandle) => void, path?: string | null) => void;
  /** Opens the list. */
  onPanel: () => void;
  /** Missing when no model is set up, or for people who only read. */
  onRewrite?: (from: number, to: number) => void;
}
/** A mark in some file. Those of the open file have what can be done about them. */
export type ListedMark = PaperMark & { file: string; acts?: PlacedMark['acts'] };

const isTex = (p: string) => /\.(tex|ltx)$/i.test(p);
/** More files than this are no paper, and nobody waits until they have all come. */
const MOST = 400;

const keyOf = (m: PaperMark) => `${m.rule} ${(m.rule === 'Long' ? m.said + m.after : m.said).toLowerCase().trim()}`;
/** A word without what makes it several or somebody's. */
const stem = (w: string) => w.toLowerCase().replace(/['’]s?$/, '');

export interface Prose {
  prefs: ProsePrefs;
  setPrefs: (p: ProsePrefs) => void;
  state: CheckerState;
  /** The name of the language when it is one that the checker can't read. */
  foreign: string | null;
  /** For the editor. Null while there is nothing to draw. */
  host: ProseHost | null;
  /** The files of the paper, in the order someone reads them. */
  files: string[];
  marks: ListedMark[];
  words: string[];
  setWords: (words: string[]) => void;
  putAway: (m: PaperMark) => void;
  go: (m: ListedMark) => void;
  retry: () => void;
  commands: Command[];
}

/** Joins the writing checker to the page: which files it reads, what it is told about them, and what is left out of its answers. */
export function useProse(page: Page): Prose {
  const { project, projectId, file, prefs } = page;
  const now = useRef(page);
  now.current = page;
  const checker = useMemo(() => new Checker(), [projectId]);
  const state = useSyncExternalStore(checker.watch, checker.now);
  const [words, setWords] = usePersisted<string[]>('ool.words', []);
  const [files, setFiles] = useState<string[]>([]);
  const [here, setHere] = useState<PlacedMark[]>([]);

  const set = project && (project.spelling && project.spelling !== 'off' ? project.spelling : project.language);
  const wrong = set && !/^en\b/.test(set) ? languageName(set) : null;
  const on = prefs.on && !!project && !wrong;

  useEffect(() => {
    if (on) checker.start();
    else checker.stop();
  }, [checker, on]);
  useEffect(() => () => checker.stop(), [checker]);
  useEffect(() => {
    if (on) checker.options({ language: set || null, passive: !!prefs.passive, long: prefs.long !== false });
  }, [checker, on, set, prefs.passive, prefs.long]);

  // The whole paper, because what an abbreviation means may stand in another file.
  const texts = page.tree
    .filter((e) => e.text && /\.(tex|ltx|bib)$/i.test(e.path))
    .map((e) => e.path)
    .slice(0, MOST)
    .join('\n');
  const main = project?.mainFile;
  useEffect(() => {
    if (!on || !main) return;
    let off = false;
    const t = setTimeout(async () => {
      const list = texts.split('\n').filter(Boolean);
      const got = new Map<string, string>();
      const take = async () => {
        for (let p = list.shift(); p && !off; p = list.shift()) {
          const text = await get<string>(`/api/projects/${projectId}/raw?path=${encodeURIComponent(p)}`).catch(() => null);
          if (typeof text === 'string') got.set(p, text);
        }
      };
      await Promise.all(Array.from({ length: 6 }, take));
      if (off || !got.size) return;
      const order = filesInOrder(main, (p) => got.get(p) ?? null).filter(isTex);
      const names = new Set<string>();
      for (const [p, text] of got)
        if (/\.bib$/i.test(p))
          for (const e of parseBib(text))
            for (const who of `${e.fields.author ?? ''} and ${e.fields.editor ?? ''}`.split(/\s+and\s+/)) {
              const name = plain(who);
              const family = name.includes(',') ? name.split(',')[0] : name.split(' ').at(-1);
              if (family) names.add(family);
            }
      setFiles(order);
      checker.files(
        order.map((p) => [p, got.get(p)!]),
        [...names],
      );
    }, 50);
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [checker, on, projectId, main, texts, page.version]);

  const learned = useMemo(() => new Set(words.map(stem)), [words]);
  const away = useMemo(() => new Set(prefs.off ?? []), [prefs.off]);
  const wants = useCallback(
    (m: PaperMark) => {
      if (away.has(keyOf(m))) return false;
      if (m.area !== 'spelling') return true;
      const w = stem(m.said);
      return !learned.has(w) && !learned.has(w.replace(/s$/, '')) && !learned.has(w.replace(/es$/, ''));
    },
    [learned, away],
  );
  const learn = (word: string) => {
    const w = word.replace(/['’]s?$/, '');
    setWords((list) => (list.some((x) => stem(x) === stem(w)) ? list : [...list, w].sort((a, b) => a.localeCompare(b))));
  };
  const putAway = (m: PaperMark) => {
    const { prefs, setPrefs } = now.current;
    setPrefs({ ...prefs, off: [...(prefs.off ?? []).filter((k) => k !== keyOf(m)).slice(-999), keyOf(m)] });
  };
  const tools = useRef({ learn, putAway });
  tools.current = { learn, putAway };

  const reads = on && state.stage !== 'failed' && state.english;
  const rewrites = !!page.onRewrite;
  const host = useMemo<ProseHost | null>(
    () =>
      !reads
        ? null
        : {
            checker,
            version: wants,
            wants,
            learn: (w) => tools.current.learn(w),
            putAway: (m) => tools.current.putAway(m),
            rewrite: rewrites ? (from, to) => now.current.onRewrite?.(from, to) : undefined,
            marked() {
              const s = now.current.editor.current?.view()?.state;
              setHere(s ? proseIn(s) : []);
            },
          },
    [checker, reads, wants, rewrites],
  );
  useEffect(() => setHere([]), [file, reads]);

  const open = !!file && isTex(file) && !!now.current.editor.current?.view();
  const marks = useMemo<ListedMark[]>(() => {
    if (!reads) return [];
    const order = file && isTex(file) && !files.includes(file) ? [...files, file] : files;
    return order.flatMap((f): ListedMark[] =>
      f === file && open ? here.map((m) => ({ ...m, file: f })) : (state.marks.get(f) ?? []).filter(wants).map((m) => ({ ...m, file: f })),
    );
  }, [reads, files, file, here, state.marks, wants, open]);

  const go = (m: ListedMark) =>
    page.inText((ed) => {
      let { from, to } = m;
      const text = ed.text();
      // The file may have changed since it was read. The nearest place with the same words is the best guess.
      if (!m.acts && !readsAs(text.slice(from, to), m.said)) {
        const at = nearest(text, m.said, from);
        if (at >= 0) [from, to] = [at, at + m.said.length];
      }
      ed.selectRange(from, to);
      ed.say(`${m.message} ${keys('Shift+F10')} shows what to do.`);
    }, m.file);

  const next = () => {
    if (!prefs.on) return page.onPanel();
    const view = page.editor.current?.view();
    if (!view) return;
    const list = proseIn(view.state);
    const { to } = view.state.selection.main;
    const m = list.find((x) => x.from >= to && x.to > to) ?? list[0];
    if (m && file) go({ ...m, file });
    else toast(state.stage === 'loading' || state.done < 1 ? 'The writing checker is still reading' : 'There is nothing to look at in this file');
  };

  const commands: Command[] = [
    { id: 'writing', group: 'Commands', icon: 'check', label: 'Check my writing', words: 'grammar spelling style proofread english words', run: page.onPanel },
    ...(prefs.on && file && isTex(file)
      ? [{ id: 'next-writing', group: 'Commands', icon: 'check', label: 'Next writing mark', words: 'grammar spelling style', run: next }]
      : []),
  ];

  return {
    prefs,
    setPrefs: page.setPrefs,
    state,
    foreign: wrong ?? (on && !state.english ? '' : null),
    host,
    files,
    marks,
    words,
    setWords,
    putAway,
    go,
    retry: () => checker.start(),
    commands,
  };
}

const readsAs = (source: string, said: string) => source === said || (source.length > 0 && !/^[\p{L} ]*$/u.test(source));
function nearest(text: string, words: string, near: number): number {
  const before = text.lastIndexOf(words, near);
  const after = text.indexOf(words, near);
  return before < 0 ? after : after < 0 || near - before < after - near ? before : after;
}
