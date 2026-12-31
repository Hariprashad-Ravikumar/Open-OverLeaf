import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, del, get, patch, post, type Comment, type Member } from '../../api';
import { toast, toastError } from '../../components/ui';
import type { Change } from '../../../../shared/tracking';
import { settleAway } from './settle';
import { changeName, fromChanges, fromThreads, type Note } from './model';

interface Page {
  projectId: string;
  file: string | null;
  comments: Comment[];
  /** Suggestions in the open file, as the editor has them. */
  changes: Change[];
  members: Member[];
  /** The editor, when the file is open in it. */
  settleHere: ((ids: string[], accept: boolean) => void) | null;
  loadComments: () => Promise<unknown>;
  /** Ask again when this changes: a new PDF, another mode. */
  version: unknown;
  ready: boolean;
}

interface Answer {
  build: string | null;
  notes: Note[];
}

/**
 * Every comment and suggestion of the paper. The server knows where each one stands in the PDF; where it doesn't
 * answer, the threads and the open file's suggestions still show.
 */
export function useNotes({ projectId, file, comments, changes, members, settleHere, loadComments, version, ready }: Page) {
  const [paper, setPaper] = useState<Answer | null>(null);
  /** False when this server has no notes for the page. */
  const [onPage, setOnPage] = useState(true);
  const [elsewhere, setElsewhere] = useState<{ path: string; count: number }[]>([]);
  const base = `/api/projects/${projectId}`;
  const round = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++round.current;
    try {
      const answer = await get<Answer>(`${base}/notes?all=1`);
      if (mine === round.current) (setPaper(answer), setOnPage(true));
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 404) return;
      setOnPage(false);
      await get<{ path: string; count: number }[]>(`${base}/changes`).then(setElsewhere, () => {});
    }
  }, [base]);
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => void reload(), paper ? 400 : 0);
    return () => clearTimeout(t);
  }, [ready, reload, version, comments, changes.length, file]);

  /** The open file's notes, straight from the editor. */
  const here = useMemo(
    () => (file ? [...fromThreads(comments, members).filter((n) => n.file === file && !n.resolved), ...fromChanges(changes, file, members)] : []),
    [comments, changes, file, members],
  );
  const all = useMemo(() => {
    const threads = fromThreads(comments, members);
    if (!paper) return [...threads, ...(file ? fromChanges(changes, file, members) : [])];
    // Threads are always up to date here. The paper adds their places, and the suggestions of the other files.
    const known = new Map(paper.notes.map((n) => [n.id, n]));
    const order = new Map(paper.notes.map((n, i) => [n.id, i]));
    const placed = threads.map((t) => ({ ...known.get(t.id), ...t }));
    const mine = new Set(threads.map((t) => t.id));
    // A comment that was just written can be in one answer before it is in the other.
    const rest = paper.notes.filter((n) => (n.kind === 'comment' ? !mine.has(n.id) : !settleHere || n.file !== file));
    const own = settleHere && file ? fromChanges(changes, file, members).map((n) => ({ ...known.get(n.id), ...n })) : [];
    return [...placed, ...rest, ...own].sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
  }, [paper, comments, changes, file, members, !settleHere]);

  const others = elsewhere.reduce((n, c) => (c.path === file ? n : n + c.count), 0);
  const open = all.filter((n) => !n.resolved).length + (onPage ? 0 : others);

  const settle = (n: Note, accept: boolean) => {
    if (settleHere && n.file === file) return settleHere(n.ids!, accept);
    setPaper((p) => p && { ...p, notes: p.notes.filter((x) => x.id !== n.id) });
    settleAway(projectId, n.file!, n.ids!, accept).then(
      ({ undo, done }) => {
        void reload();
        toast(`${accept ? 'Accepted' : 'Rejected'} ${changeName(n)}`, 'success', 7000, {
          label: 'Undo',
          run: () => (undo(), setTimeout(() => void reload(), 600)),
          gone: done,
        });
      },
      (e) => (toastError(e), void reload()),
    );
  };
  const reply = (n: Note, body: string) =>
    post(`${base}/comments`, { body, threadId: n.id }).then(
      () => (void loadComments(), true),
      (e) => (toastError(e), false),
    );
  const edit = (id: string, body: string) =>
    patch(`${base}/comments/${id}`, { body }).then(
      async () => (await loadComments(), true),
      (e) => (toastError(e), false),
    );
  const resolve = (n: Note, on: boolean) => void post(`${base}/comments/${n.id}/resolve`, { resolved: on }).then(loadComments, toastError);
  const remove = (id: string) => {
    setPaper((p) => p && { ...p, notes: p.notes.filter((n) => n.id !== id) });
    void del(`${base}/comments/${id}`).then(loadComments, toastError);
  };

  return { here, all, open, onPage, elsewhere, reload, actions: { settle, reply, edit, resolve, remove } };
}
