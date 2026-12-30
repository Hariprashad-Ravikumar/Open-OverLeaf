import { useCallback, useEffect, useRef, useState } from 'react';
import { countWords, type WordCount, type WordGoal } from '../../../shared/words';
import { get, patch } from '../api';
import { Modal, Spinner, toastError } from '../components/ui';
import { textNow, watchText } from './opentext';

type Paper = WordCount & { files: string[]; each: Record<string, WordCount> };
interface Counts {
  /** The open file, when it is LaTeX. */
  file: WordCount | null;
  /** The paper with everything it brings in, and the open file as it is this moment. */
  paper: WordCount | null;
  /** Null when nothing is selected. */
  selection: WordCount | null;
  path: string | null;
  inPaper: boolean;
}

const all = (c: WordCount) => c.words + c.headers + c.captions;
const add = (a: WordCount, b: WordCount): WordCount => ({
  words: a.words + b.words,
  headers: a.headers + b.headers,
  captions: a.captions + b.captions,
  math: a.math + b.math,
});
const zero: WordCount = { words: 0, headers: 0, captions: 0, math: 0 };
/** Counting waits for a break in the typing. */
const PAUSE = 300;
const AGAIN = 60_000;

/** Word counts that follow the typing. The other files come from the server now and then. */
export function useCounts(projectId: string): Counts {
  const [paper, setPaper] = useState<Paper | null>(null);
  const [open, setOpen] = useState<Pick<Counts, 'file' | 'selection' | 'path'>>({ file: null, selection: null, path: null });
  const load = useCallback(
    () =>
      void get<Paper>(`/api/projects/${projectId}/wordcount`).then(setPaper, () => {
        // The count of the open file still works, and the next try is a minute away.
      }),
    [projectId],
  );
  useEffect(() => {
    let timer = 0;
    let path: string | null = null;
    let counted: { doc: unknown; count: WordCount } | null = null;
    const count = () => {
      const now = textNow();
      if (!now || !/\.(tex|ltx)$/i.test(now.path)) return setOpen({ file: null, selection: null, path: now?.path ?? null });
      if (counted?.doc !== now.doc) counted = { doc: now.doc, count: countWords(now.doc.toString()) };
      setOpen({ file: counted.count, path: now.path, selection: now.to > now.from ? countWords(now.doc.sliceString(now.from, now.to)) : null });
    };
    const follow = () => {
      clearTimeout(timer);
      timer = window.setTimeout(count, PAUSE);
      const next = textNow()?.path ?? null;
      // What was typed in the file before this one is in the server's count now.
      if (next && next !== path) load();
      if (next) path = next;
    };
    follow();
    const off = watchText(follow);
    const again = setInterval(() => document.visibilityState === 'visible' && load(), AGAIN);
    return () => {
      clearTimeout(timer);
      clearInterval(again);
      off();
    };
  }, [load]);
  const inPaper = !!(paper && open.path && Object.hasOwn(paper.each, open.path));
  const total = paper && Object.entries(paper.each).reduce((sum, [f, c]) => add(sum, f === open.path && open.file ? open.file : c), zero);
  return { ...open, paper: total, inPaper };
}

const n = (x: number) => x.toLocaleString('en-US');
const words = (x: number) => `${n(x)} ${x === 1 ? 'word' : 'words'}`;

/** One line about how long the text is, and how far it is from the goal. */
export function sayCount(total: number, selected: number | null, goal: WordGoal | null): { text: string; over: boolean } {
  if (selected !== null) return { text: `${n(selected)} of ${words(total)}`, over: false };
  if (!goal) return { text: words(total), over: false };
  if (goal.kind === 'limit' && total > goal.words) return { text: `${words(total)}, ${n(total - goal.words)} over the limit`, over: true };
  return { text: `${n(total)} of ${words(goal.words)}`, over: false };
}

interface Props {
  projectId: string;
  goal: WordGoal | null;
  /** People who can only read or suggest see the goal and can't change it. */
  canEdit: boolean;
  /** Called when the goal changed. */
  onSaved: () => void;
}

/** The number of words, for the line under the text. It opens the details. */
export function WritingCount(props: Props) {
  const counts = useCounts(props.projectId);
  const [open, setOpen] = useState(false);
  const total = counts.paper ?? counts.file;
  if (!total) return null;
  const { text, over } = sayCount(all(total), counts.selection && all(counts.selection), props.goal);
  return (
    <>
      <button className={`foot-btn writing-count ${over ? 'over' : ''}`} onClick={() => setOpen(true)} title="Show the word count and set a goal">
        {text}
        {props.goal && <Meter total={all(total)} goal={props.goal} />}
      </button>
      {open && <WordCountDialog {...props} counts={counts} onClose={() => setOpen(false)} />}
    </>
  );
}

function Meter({ total, goal }: { total: number; goal: WordGoal }) {
  return (
    <span className="count-meter" aria-hidden>
      <span style={{ width: `${Math.min(100, (total / goal.words) * 100)}%` }} />
    </span>
  );
}

/** The same, for places that open the details without the line under the text. */
export function WordCountWindow(props: Props & { onClose: () => void }) {
  return <WordCountDialog {...props} counts={useCounts(props.projectId)} />;
}

function WordCountDialog({ projectId, goal, canEdit, onSaved, counts, onClose }: Props & { counts: Counts; onClose: () => void }) {
  const [number, setNumber] = useState(goal ? String(goal.words) : '');
  const [kind, setKind] = useState<WordGoal['kind']>(goal?.kind ?? 'limit');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const wanted = Number(number.replace(/[\s,.']/g, ''));
  const valid = Number.isInteger(wanted) && wanted > 0 && wanted <= 10_000_000;
  const save = async (next: WordGoal | null) => {
    setBusy(true);
    try {
      await patch(`/api/projects/${projectId}`, { wordGoal: next });
      if (!next) setNumber('');
      onSaved();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const row = (label: string, c: WordCount | null) =>
    c && (
      <tr>
        <th scope="row">{label}</th>
        <td className="count-total">{n(all(c))}</td>
        <td>{n(c.words)}</td>
        <td>{n(c.headers)}</td>
        <td>{n(c.captions)}</td>
        <td>{n(c.math)}</td>
      </tr>
    );
  const total = counts.paper ?? counts.file;
  return (
    <Modal title="Word count" onClose={onClose}>
      {!total ? (
        <p className="muted" role="status">
          <Spinner /> Counting the words
        </p>
      ) : (
        <>
          <div className="count-scroll">
            <table className="count-table">
              <thead>
                <tr>
                  <td />
                  <th scope="col">Words</th>
                  <th scope="col">Text</th>
                  <th scope="col">Headings</th>
                  <th scope="col">Captions and notes</th>
                  <th scope="col">Formulas</th>
                </tr>
              </thead>
              <tbody>
                {row('Whole paper', counts.paper)}
                {row('This file', counts.file)}
                {row('Selection', counts.selection)}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            Commands, comments, tables, formulas and references are not words.
            {counts.path && counts.file && counts.paper && !counts.inPaper && ` ${counts.path} is not part of the paper.`}
          </p>
          {canEdit ? (
            <form
              className="count-goal"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid) void save({ words: wanted, kind });
              }}
            >
              <label>
                <span>This paper</span>
                <select value={kind} onChange={(e) => setKind(e.target.value as WordGoal['kind'])}>
                  <option value="limit">may have at most</option>
                  <option value="goal">should reach</option>
                </select>
              </label>
              <label>
                <span className="visually-hidden">Number of words</span>
                <input
                  ref={field}
                  inputMode="numeric"
                  placeholder="4,000"
                  value={number}
                  aria-invalid={!!number && !valid}
                  onChange={(e) => setNumber(e.target.value)}
                />{' '}
                words
              </label>
              <button className="primary" disabled={!valid || busy || (wanted === goal?.words && kind === goal.kind)}>
                Save
              </button>
              {goal && (
                <button type="button" disabled={busy} onClick={() => void save(null)}>
                  Remove
                </button>
              )}
              {number && !valid && <p className="muted small">Type a number between 1 and 10,000,000.</p>}
            </form>
          ) : (
            goal && <p>{goal.kind === 'limit' ? `The limit is ${words(goal.words)}.` : `The goal is ${words(goal.words)}.`}</p>
          )}
        </>
      )}
    </Modal>
  );
}
