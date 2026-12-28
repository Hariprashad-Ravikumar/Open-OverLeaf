import { useEffect, useMemo, useState } from 'react';
import { api, get, post, timeAgo, type HistoryEntry } from '../api';
import { Icon, Spinner, toast, toastError } from '../components/ui';

interface Props {
  projectId: string;
  readOnly: boolean;
  onClose: () => void;
}

function dayLabel(ms: number) {
  const d = new Date(ms);
  const today = new Date();
  const y = new Date(Date.now() - 86400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
}

const STATUS: Record<string, string> = { A: 'added', M: 'edited', D: 'deleted' };

export function HistoryView({ projectId, readOnly, onClose }: Props) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [sel, setSel] = useState<HistoryEntry | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [mode, setMode] = useState<'change' | 'now'>('change');
  const [diff, setDiff] = useState<string | null>(null);

  const load = () =>
    get<HistoryEntry[]>(`/api/projects/${projectId}/history`)
      .then((h) => {
        setEntries(h);
        if (!sel && h[0]) {
          setSel(h[0]);
          setFile(h[0].files[0]?.path ?? null);
        }
      })
      .catch(toastError);

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!sel || !file) return setDiff(null);
    setDiff(null);
    const url =
      mode === 'change'
        ? `/api/projects/${projectId}/history/diff?${sel.parent ? `from=${sel.parent}&` : ''}to=${sel.sha}&path=${encodeURIComponent(file)}`
        : `/api/projects/${projectId}/history/diff?from=${sel.sha}&to=WORKTREE&path=${encodeURIComponent(file)}`;
    get<string>(url).then(setDiff).catch(toastError);
  }, [sel?.sha, file, mode]);

  const groups = useMemo(() => {
    const g: [string, HistoryEntry[]][] = [];
    for (const e of entries ?? []) {
      const label = dayLabel(e.time);
      if (!g.length || g[g.length - 1][0] !== label) g.push([label, []]);
      g[g.length - 1][1].push(e);
    }
    return g;
  }, [entries]);

  const restore = async (whole: boolean) => {
    if (!sel) return;
    const what = whole ? 'the whole project' : file;
    if (!confirm(`Restore ${what} to how it was ${timeAgo(sel.time)}? The current state is saved in history first, so you can undo this.`)) return;
    try {
      await post(`/api/projects/${projectId}/history/restore`, { sha: sel.sha, path: whole ? undefined : file });
      toast('Restored', 'success');
      load();
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="history-view">
      <div className="history-list">
        <div className="panel-head">
          <span>History</span>
          <button className="icon-btn" onClick={onClose} aria-label="Close history">
            <Icon name="close" />
          </button>
        </div>
        <p className="muted small pad">
          Open-OverLeaf saves a version every few minutes while people edit. Commits come from GitHub syncs and git pushes. Everything is kept.
        </p>
        {!entries && <Spinner />}
        {groups.map(([label, list]) => (
          <div key={label}>
            <div className="history-day">{label}</div>
            {list.map((e) => (
              <button
                key={e.sha}
                className={`history-item ${sel?.sha === e.sha ? 'active' : ''}`}
                onClick={() => {
                  setSel(e);
                  setFile(e.files.find((f) => f.path === file)?.path ?? e.files[0]?.path ?? null);
                }}
              >
                <div className="history-item-top">
                  <span className={`kind ${e.kind}`}>{e.kind === 'commit' ? 'commit' : 'saved'}</span>
                  <span className="time">{new Date(e.time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
                </div>
                {e.name && <div className="version-name">{e.name}</div>}
                <div className="history-msg">{e.message}</div>
                <div className="muted small">
                  {e.author} · {e.files.length} file{e.files.length === 1 ? '' : 's'}
                </div>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="history-detail">
        {sel ? (
          <>
            <div className="history-toolbar">
              <div className="seg">
                <button className={mode === 'change' ? 'active' : ''} onClick={() => setMode('change')}>
                  What changed here
                </button>
                <button className={mode === 'now' ? 'active' : ''} onClick={() => setMode('now')}>
                  This version vs now
                </button>
              </div>
              <div className="spacer" />
              {!readOnly && (
                <>
                  <button
                    onClick={async () => {
                      const name = prompt('Name this version, for example "Sent to the journal". Leave empty to remove the name.', sel.name ?? '');
                      if (name === null) return;
                      await api('PUT', `/api/projects/${projectId}/history/name`, { sha: sel.sha, name }).catch(toastError);
                      setSel({ ...sel, name: name.trim() || null });
                      load();
                    }}
                  >
                    <Icon name="edit" /> {sel.name ? 'Rename' : 'Name it'}
                  </button>
                  {file && (
                    <button onClick={() => restore(false)}>
                      <Icon name="restore" /> Restore this file
                    </button>
                  )}
                  <button onClick={() => restore(true)}>
                    <Icon name="history" /> Restore whole project
                  </button>
                </>
              )}
            </div>
            <div className="history-files">
              {sel.files.map((f) => (
                <button key={f.path} className={`chip ${f.path === file ? 'active' : ''}`} onClick={() => setFile(f.path)}>
                  <span className={`dot ${STATUS[f.status] ?? 'edited'}`} />
                  {f.path}
                </button>
              ))}
              {sel.files.length === 0 && <span className="muted small">No file changes in this entry.</span>}
            </div>
            {file && <DiffView text={diff} />}
          </>
        ) : (
          <div className="pdf-empty">Pick a version on the left.</div>
        )}
      </div>
    </div>
  );
}

function DiffView({ text }: { text: string | null }) {
  if (text === null)
    return (
      <div className="diff">
        <Spinner />
      </div>
    );
  if (!text.trim()) return <div className="diff muted pad">No differences in this file.</div>;
  if (/^Binary files/m.test(text)) return <div className="diff muted pad">This file is binary, so there is no line-by-line view.</div>;
  const lines = text.split('\n');
  let oldNo = 0;
  let newNo = 0;
  const rows: React.ReactNode[] = [];
  let started = false;
  lines.forEach((l, i) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(l);
    if (hunk) {
      started = true;
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      rows.push(
        <div key={i} className="diff-hunk">
          {hunk[3].trim() || '...'}
        </div>,
      );
      return;
    }
    if (!started || l.startsWith('\\ No newline')) return;
    if (l.startsWith('+')) rows.push(<DiffLine key={i} kind="add" a="" b={String(newNo++)} text={l.slice(1)} />);
    else if (l.startsWith('-')) rows.push(<DiffLine key={i} kind="del" a={String(oldNo++)} b="" text={l.slice(1)} />);
    else if (l.startsWith(' ')) rows.push(<DiffLine key={i} kind="ctx" a={String(oldNo++)} b={String(newNo++)} text={l.slice(1)} />);
  });
  return <div className="diff">{rows}</div>;
}

function DiffLine({ kind, a, b, text }: { kind: string; a: string; b: string; text: string }) {
  return (
    <div className={`diff-line ${kind}`}>
      <span className="ln">{a}</span>
      <span className="ln">{b}</span>
      <span className="sign">{kind === 'add' ? '+' : kind === 'del' ? '-' : ' '}</span>
      <code>{text || ' '}</code>
    </div>
  );
}
