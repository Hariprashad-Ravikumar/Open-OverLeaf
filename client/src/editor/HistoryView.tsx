import { useEffect, useMemo, useState } from 'react';
import { api, get, post, saveFile, timeAgo, type HistoryEntry } from '../api';
import { askFirst, askText, Icon, Spinner, toast, toastError } from '../components/ui';

interface Props {
  projectId: string;
  readOnly: boolean;
  /** Whether latexdiff is there to make a PDF of the changes. */
  marked: boolean;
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

export function HistoryView({ projectId, readOnly, marked, onClose }: Props) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [sel, setSel] = useState<HistoryEntry | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [mode, setMode] = useState<'change' | 'now'>('change');
  const [diff, setDiff] = useState<string | null>(null);
  const [making, setMaking] = useState(false);

  const [limit, setLimit] = useState(200);
  /** Files that differ between the chosen version and now. */
  const [since, setSince] = useState<HistoryEntry['files'] | null>(null);

  const load = () =>
    get<HistoryEntry[]>(`/api/projects/${projectId}/history?limit=${limit}`)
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
  }, [limit]);

  useEffect(() => {
    if (mode !== 'now' || !sel) return setSince(null);
    let off = false;
    get<HistoryEntry['files']>(`/api/projects/${projectId}/history/changed?from=${sel.sha}`)
      .then((list) => {
        if (off) return;
        setSince(list);
        setFile((f) => (list.some((x) => x.path === f) ? f : (list[0]?.path ?? null)));
      })
      .catch(toastError);
    return () => void (off = true);
  }, [mode, sel?.sha]);
  const files = mode === 'now' ? since : sel?.files;
  const choose = (next: typeof mode) => {
    setMode(next);
    if (next === 'change' && sel) setFile((f) => sel.files.find((x) => x.path === f)?.path ?? sel.files[0]?.path ?? null);
  };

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

  const markedPdf = async () => {
    if (!sel) return;
    setMaking(true);
    try {
      const [from, to] = mode === 'now' ? [sel.sha, 'WORKTREE'] : [sel.parent, sel.sha];
      const name = await saveFile(`/api/projects/${projectId}/history/marked.pdf?from=${from}&to=${to}`);
      toast(`Saved ${name}`, 'success');
    } catch (e) {
      toastError(e);
    } finally {
      setMaking(false);
    }
  };

  const restore = async (whole: boolean) => {
    if (!sel) return;
    const what = whole ? 'the whole project' : file;
    const ok = await askFirst({
      title: `Restore ${what}?`,
      body: `It goes back to how it was ${timeAgo(sel.time)}. The current state is saved in the history first, so you can undo this.`,
      action: 'Restore',
    });
    if (!ok) return;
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
      <aside className="pane history-list" aria-label="Versions">
        <div className="panel-head">
          <h2>History</h2>
          <button className="icon-btn" onClick={onClose} title="Back to the editor" aria-label="Close history">
            <Icon name="close" />
          </button>
        </div>
        <div className="history-scroll">
          {!entries && (
            <div className="center-pad">
              <Spinner />
            </div>
          )}
          {entries?.length === 0 && (
            <div className="empty small-empty">
              <Icon name="history" size={26} />
              <p>No versions yet. One is saved every few minutes while people edit, and all of them are kept.</p>
            </div>
          )}
          {groups.map(([label, list]) => (
            <div key={label}>
              <div className="history-day">{label}</div>
              {list.map((e) => (
                <button
                  key={e.sha}
                  className={`history-item ${sel?.sha === e.sha ? 'active' : ''}`}
                  aria-pressed={sel?.sha === e.sha}
                  onClick={() => {
                    setSel(e);
                    setFile(e.files.find((f) => f.path === file)?.path ?? e.files[0]?.path ?? null);
                  }}
                >
                  <div className="history-item-top">
                    <span className="time">{new Date(e.time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
                    {e.kind === 'commit' && <span className="tag kind">commit</span>}
                  </div>
                  {e.name && <div className="version-name">{e.name}</div>}
                  {e.kind === 'commit' && <div className="history-msg">{e.message}</div>}
                  <div className="muted small">
                    {e.author}, {e.files.length === 1 ? e.files[0].path.split('/').pop() : `${e.files.length} files`}
                  </div>
                </button>
              ))}
            </div>
          ))}
          {entries && entries.length >= limit && (
            <button className="ghost small" onClick={() => setLimit(limit * 5)}>
              Show older versions
            </button>
          )}
        </div>
      </aside>
      <section className="pane history-detail" aria-label="What changed">
        {sel ? (
          <>
            <div className="history-toolbar">
              <div className="seg small">
                <button className={mode === 'change' ? 'active' : ''} aria-pressed={mode === 'change'} onClick={() => choose('change')}>
                  Changes in this version
                </button>
                <button className={mode === 'now' ? 'active' : ''} aria-pressed={mode === 'now'} onClick={() => choose('now')}>
                  Compared with now
                </button>
              </div>
              <div className="spacer" />
              {marked && (mode === 'now' || sel.parent) && (
                <button className="small" onClick={markedPdf} disabled={making} title="A PDF with what went out struck and what came in underlined">
                  {making ? <Spinner size={13} /> : <Icon name="pdf" size={14} />} PDF with changes marked
                </button>
              )}
              {!readOnly && (
                <>
                  <button
                    className="small"
                    onClick={async () => {
                      const name = await askText({
                        title: 'Name this version',
                        body: 'A named version is easy to find later. Leave this empty for no name.',
                        label: 'Name',
                        value: sel.name ?? '',
                        placeholder: 'Sent to the journal',
                        action: 'Save',
                      });
                      if (name === null) return;
                      await api('PUT', `/api/projects/${projectId}/history/name`, { sha: sel.sha, name }).catch(toastError);
                      setSel({ ...sel, name: name.trim() || null });
                      load();
                    }}
                  >
                    <Icon name="edit" size={14} /> {sel.name ? 'Rename' : 'Name it'}
                  </button>
                  {file && (
                    <button className="small" onClick={() => restore(false)}>
                      <Icon name="restore" size={14} /> Restore this file
                    </button>
                  )}
                  <button className="small" onClick={() => restore(true)}>
                    <Icon name="history" size={14} /> Restore whole project
                  </button>
                </>
              )}
            </div>
            <div className="history-files">
              {files?.map((f) => (
                <button
                  key={f.path}
                  className={`chip ${f.path === file ? 'active' : ''}`}
                  aria-pressed={f.path === file}
                  title={STATUS[f.status] ?? 'edited'}
                  onClick={() => setFile(f.path)}
                >
                  <span className={`dot ${STATUS[f.status] ?? 'edited'}`} />
                  {f.path}
                  <span className="visually-hidden">, {STATUS[f.status] ?? 'edited'}</span>
                </button>
              ))}
              {files?.length === 0 && (
                <span className="muted small">{mode === 'now' ? 'Nothing has changed since then.' : 'No file changes in this entry.'}</span>
              )}
            </div>
            {file && <DiffView text={diff} />}
          </>
        ) : (
          <div className="empty">
            <Icon name="diff" size={34} />
            <b>Pick a version to see what changed</b>
          </div>
        )}
      </section>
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
  if (/^Binary files/m.test(text)) return <div className="diff muted pad">This is not a text file, so there are no lines to compare.</div>;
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
      if (oldNo <= 1 && newNo <= 1) return;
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
