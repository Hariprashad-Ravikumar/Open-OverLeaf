import { useEffect, useMemo, useRef, useState } from 'react';
import { get } from '../api';
import { Icon, Spinner, toast } from '../components/ui';
import { PdfPages } from './PdfPages';
import { changeRows, folded, type Row } from './versions';

export interface Pair {
  from: string | null;
  to: string;
}

const PICTURE = /\.(png|jpe?g|gif|webp)$/i;
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** One file as text, with the words marked that went out and came in. */
export function TextDiff({ projectId, pair, path, status }: { projectId: string; pair: Pair; path: string; status: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  const [open, setOpen] = useState<number[]>([]);
  useEffect(() => {
    const stop = new AbortController();
    setText(null);
    setError('');
    setOpen([]);
    const from = pair.from ? `from=${pair.from}&` : '';
    // Someone who holds an arrow key down passes many versions.
    const wait = setTimeout(
      () =>
        get<string>(`/api/projects/${projectId}/history/diff?${from}to=${pair.to}&whole=1&path=${encodeURIComponent(path)}`, stop.signal).then(
          setText,
          (e) => stop.signal.aborted || setError((e as Error).message),
        ),
      60,
    );
    return () => {
      clearTimeout(wait);
      stop.abort();
    };
  }, [projectId, pair.from, pair.to, path, round]);
  const rows = useMemo(() => (text === null ? null : changeRows(text)), [text]);
  const folds = useMemo(() => folded(rows ?? []), [rows]);

  if (error) return <Trouble title="The comparison could not be read" text={error} onRetry={() => setRound(round + 1)} />;
  if (text === null)
    return (
      <p className="history-wait muted" role="status">
        <Spinner /> Comparing
      </p>
    );
  if (!rows && PICTURE.test(path)) return <Pictures projectId={projectId} pair={pair} path={path} status={status} />;
  if (!rows) return <p className="diff muted pad">This is not a text file, so there are no words to compare.</p>;
  if (!rows.some((r) => r.kind === 'changed')) return <p className="diff muted pad">This file is the same in both versions.</p>;
  return (
    <div className="diff" tabIndex={0} role="region" aria-label={`Changes in ${path}`}>
      {folds.map((f, i) =>
        f.fold && !open.includes(i) ? (
          <button key={i} className="diff-fold" onClick={() => setOpen([...open, i])}>
            Show {f.fold === 'same' ? count(f.rows.length, 'unchanged line') : `${count(f.rows.length, 'more changed line')}`}
            {f.section && f.fold === 'same' && <span className="diff-section">{f.section}</span>}
          </button>
        ) : (
          f.rows.map((r, n) => <Line key={`${i}:${n}`} row={r} />)
        ),
      )}
    </div>
  );
}

function Line({ row }: { row: Row }) {
  const ops = row.pieces.map(([op]) => op);
  // A line that is new or gone from end to end has a sign, and needs no line under every word.
  const all = row.kind === 'changed' && !!ops.length && ops.every((op) => op === ops[0]) ? ops[0] : 0;
  const gone = row.kind === 'changed' && !ops.length && row.line === null;
  return (
    <div className={`diff-line ${row.kind} ${all > 0 ? 'in' : all < 0 || gone ? 'out' : ''}`}>
      <span className="ln">{row.line}</span>
      <span className="sign">{all > 0 ? '+' : all < 0 || gone ? '−' : ''}</span>
      <code>{row.pieces.length ? row.pieces.map(([op, t], i) => (op < 0 ? <del key={i}>{t}</del> : op > 0 ? <ins key={i}>{t}</ins> : t)) : ' '}</code>
    </div>
  );
}

function Pictures({ projectId, pair, path, status }: { projectId: string; pair: Pair; path: string; status: string }) {
  const old = pair.from && status !== 'A' ? pair.from : null;
  return (
    <div className="diff-pictures">
      {old && <Picture projectId={projectId} sha={old} path={path} label="Before" />}
      {status !== 'D' && <Picture projectId={projectId} sha={pair.to} path={path} label={old ? 'After' : 'New'} />}
    </div>
  );
}

function Picture({ projectId, sha, path, label }: { projectId: string; sha: string; path: string; label: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const at = `path=${encodeURIComponent(path)}`;
  const url = sha === 'WORKTREE' ? `/api/projects/${projectId}/raw?${at}` : `/api/projects/${projectId}/history/file?sha=${sha}&${at}`;
  useEffect(() => {
    let off = false;
    let mine = '';
    setSrc('');
    setFailed(false);
    fetch(url)
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const type = `image/${path.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg')}`;
        mine = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type }));
        if (off) URL.revokeObjectURL(mine);
        else setSrc(mine);
      })
      .catch(() => off || setFailed(true));
    return () => {
      off = true;
      if (mine) URL.revokeObjectURL(mine);
    };
  }, [url]);
  return (
    <figure>
      <figcaption>{label}</figcaption>
      {failed ? <p className="muted small">The picture could not be read.</p> : src ? <img src={src} alt={`${path}, ${label.toLowerCase()}`} /> : <Spinner />}
    </figure>
  );
}

/** Pages that were made once stay, because making them takes a compile. */
const made = new Map<string, Blob>();

/** The whole paper as a PDF with the changes marked in it. */
export function PageDiff({ projectId, pair }: { projectId: string; pair: Pair }) {
  const key = `${projectId}:${pair.from}:${pair.to}`;
  const [pdf, setPdf] = useState<Blob | null>(made.get(key) ?? null);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const known = made.get(key);
    setPdf(known ?? null);
    setError('');
    if (known || !pair.from) return;
    let off = false;
    // Each PDF is a compile on the server, so it waits until someone stays on a version.
    const wait = setTimeout(async () => {
      try {
        const r = await fetch(markedUrl(projectId, pair));
        if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? 'The server gave no PDF.');
        const blob = await r.blob();
        const unmarked = r.headers.get('x-unmarked');
        if (unmarked && !off) toast(`These files could not be compared and show no marks: ${decodeURIComponent(unmarked)}`);
        if (pair.to !== 'WORKTREE') {
          made.set(key, blob);
          if (made.size > 6) made.delete(made.keys().next().value!);
        }
        if (!off) setPdf(blob);
      } catch (e) {
        if (!off) setError((e as Error).message);
      }
    }, 400);
    return () => {
      off = true;
      clearTimeout(wait);
    };
  }, [key, round]);
  useEffect(() => top.current?.scrollTo(0, 0), [pdf]);

  if (!pair.from)
    return (
      <div className="empty">
        <Icon name="pdf" size={28} />
        <b>This is the first version</b>
        <p>There is nothing before it to compare with. Choose another version above.</p>
      </div>
    );
  if (error) return <Trouble title="There is no marked page for this" text={error} onRetry={() => setRound(round + 1)} />;
  if (!pdf)
    return (
      <div className="empty" role="status">
        <Spinner size={22} />
        <b>Marking the changes on the page</b>
        <p>This takes about as long as a compile.</p>
      </div>
    );
  return (
    <div className="history-pages" ref={top} tabIndex={0} role="region" aria-label="The paper with its changes marked">
      <PdfPages data={pdf} />
    </div>
  );
}

export const markedUrl = (projectId: string, pair: Pair) => `/api/projects/${projectId}/history/marked.pdf?from=${pair.from}&to=${pair.to}`;

function Trouble({ title, text, onRetry }: { title: string; text: string; onRetry: () => void }) {
  return (
    <div className="empty" role="alert">
      <Icon name="alert" size={28} />
      <b>{title}</b>
      <p>{text}</p>
      <button onClick={onRetry}>Try again</button>
    </div>
  );
}
