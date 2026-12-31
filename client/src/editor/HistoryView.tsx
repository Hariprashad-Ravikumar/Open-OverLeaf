import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { api, get, post, saveFile, type HistoryEntry } from '../api';
import { askFirst, askText, Icon, Menu, Spinner, toast, toastError } from '../components/ui';
import { useMedia } from './hooks';
import { PageDiff, TextDiff, markedUrl } from './VersionDiff';
import { about, byDay, chosen, clock, gathered, moment, nameOf, pairOf } from './versions';

interface Props {
  projectId: string;
  readOnly: boolean;
  /** Whether latexdiff is there to mark the changes on the page. */
  marked: boolean;
  /** The version that someone had read, to start with what changed since. */
  since?: string | null;
  onClose?: () => void;
}

type Files = HistoryEntry['files'];
const STATUS: Record<string, string> = { A: 'new', D: 'deleted' };
const KEPT = 'The paper as it is now is kept in History first, so nothing is lost.';

/** Every version of the paper, and what changed between any two of them. */
export function HistoryView({ projectId, readOnly, marked, since, onClose }: Props) {
  const url = `/api/projects/${projectId}/history`;
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(200);
  const [sha, setSha] = useState('');
  /** What the version is compared with: "before", "now" or the id of another one. */
  const [other, setOther] = useState(since ?? 'before');
  const [named, setNamed] = useState(false);
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'text' | 'page'>(since && marked ? 'page' : 'text');
  /** A phone shows the list or a version. */
  const [reading, setReading] = useState(!!since);
  const alone = useMedia('(max-width: 720px)');
  const box = useRef<HTMLDivElement>(null);
  const turned = useRef(false);
  useEffect(() => {
    // The other half goes away with the focus in it.
    if (alone && turned.current) box.current?.querySelector<HTMLElement>(reading ? '.history-what h2' : '.history-item[aria-selected="true"]')?.focus();
    turned.current = true;
  }, [reading]);

  const load = async (then?: (list: HistoryEntry[]) => void) => {
    try {
      const list = await get<HistoryEntry[]>(`${url}?limit=${limit}`);
      setEntries(list);
      setError('');
      // One from long ago is further down than the list goes at first.
      if (since && limit < 20_000 && list.length >= limit && !list.some((e) => e.sha === since)) setLimit(20_000);
      then?.(list);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => void load(), [projectId, limit]);

  const sel = entries?.find((e) => e.sha === sha) ?? entries?.[0];
  const newest = entries?.[0];
  const shown = useMemo(() => chosen(entries ?? [], named, query), [entries, named, query]);
  const pair = sel && pairOf(sel, other, entries!);
  const pick = (e: HistoryEntry) => {
    setSha(e.sha);
    if (e.sha === other || (other === 'now' && e === newest)) setOther('before');
  };

  const rename = async () => {
    const name = await askText({
      title: 'Name this version',
      body: 'A named version stands out in the list and is easy to find later. Leave it empty for no name.',
      label: 'Name',
      value: sel!.name ?? '',
      placeholder: 'Sent to the journal',
      action: 'Save the name',
    });
    if (name === null) return;
    await api('PUT', `${url}/name`, { sha: sel!.sha, name }).then(() => load(), toastError);
  };
  /** Brings back a whole version, or one file of it. */
  const goBack = async (from: HistoryEntry, path?: string) => {
    const file = path?.split('/').pop();
    const ok = await askFirst({
      title: path ? `Bring back ${file}?` : 'Go back to this version?',
      body: path
        ? `${path} becomes what it was in the version "${nameOf(from)}". The other files stay as they are. ${KEPT}`
        : `All files become what they were in the version "${nameOf(from)}". Files that were added since then leave the project. ${KEPT}`,
      action: path ? 'Bring this file back' : 'Go back to this version',
    });
    if (!ok) return;
    try {
      await post(`${url}/restore`, { sha: from.sha, path });
      setOther('before');
      await load((list) => setSha(list[0].sha));
      toast(path ? `${file} is back` : `The paper is back at "${nameOf(from)}"`, 'success');
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className={`history ${reading ? 'reading' : ''}`} ref={box}>
      <aside className="history-side" aria-label="Versions" tabIndex={-1} data-region-start>
        <div className="history-find">
          {onClose && (
            <button className="ghost small history-close" onClick={onClose}>
              <Icon name="arrowLeft" size={14} /> Back to the paper
            </button>
          )}
          <div className="search">
            <Icon name="search" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Person, name or file" aria-label="Search the versions" />
          </div>
          <label className="check">
            <input type="checkbox" checked={named} onChange={(e) => setNamed(e.target.checked)} /> Named only
          </label>
        </div>
        <Timeline
          shown={shown}
          all={entries}
          error={error}
          named={named}
          sel={sel?.sha}
          other={other}
          onPick={pick}
          onRead={() => setReading(true)}
          onRetry={() => void load()}
          older={entries && entries.length >= limit ? () => setLimit(limit * 5) : undefined}
        />
      </aside>
      <section className="history-main" aria-label="What changed">
        {sel && pair && (
          <>
            <header className="history-head">
              <button className="ghost small history-back" onClick={() => setReading(false)}>
                <Icon name="arrowLeft" size={14} /> All versions
              </button>
              <div className="history-what">
                <h2 tabIndex={-1}>{nameOf(sel)}</h2>
                <p className="muted small">
                  {sel.name && `${moment(sel)}. `}
                  {about(sel).says}
                  {sel === newest && '. This is the paper as it is now.'}
                </p>
              </div>
              <div className="history-acts">
                {!readOnly && <button onClick={() => void rename()}>{sel.name ? 'Change the name' : 'Name this version'}</button>}
                <Menu
                  align="right"
                  trigger={(open, on) => (
                    <button onClick={open} aria-haspopup="menu" aria-expanded={on}>
                      Download <Icon name="chevronDown" size={13} />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      <button onClick={() => (close(), void save(`${url}/version.zip?sha=${sel.sha}`))}>
                        <Icon name="download" /> This version (.zip)
                      </button>
                      {marked && pair.from && (
                        <button onClick={() => (close(), void save(markedUrl(projectId, pair)))}>
                          <Icon name="pdf" /> PDF with the changes marked
                        </button>
                      )}
                    </>
                  )}
                </Menu>
                {!readOnly && sel !== newest && (
                  <button className="primary" onClick={() => void goBack(sel)}>
                    Go back to this version
                  </button>
                )}
              </div>
            </header>
            <div className="history-bar">
              <label className="inline">
                Compared with
                <select value={other} onChange={(e) => setOther(e.target.value)}>
                  <option value="before">the version before it</option>
                  {sel !== newest && <option value="now">the paper as it is now</option>}
                  <Choices label="Named versions" list={entries!.filter((e) => e.name && e !== sel)} />
                  <Choices label="Other versions" list={entries!.filter((e) => !e.name && e !== sel)} />
                </select>
              </label>
              <span className="spacer" />
              {marked && (
                <div className="seg small" role="group" aria-label="How to show the changes">
                  <button className={view === 'text' ? 'active' : ''} aria-pressed={view === 'text'} onClick={() => setView('text')}>
                    Text
                  </button>
                  <button className={view === 'page' ? 'active' : ''} aria-pressed={view === 'page'} onClick={() => setView('page')}>
                    On the page
                  </button>
                </div>
              )}
            </div>
            {view === 'page' && marked ? (
              <PageDiff projectId={projectId} pair={pair} />
            ) : (
              <Changes
                projectId={projectId}
                pair={pair}
                known={other === 'before' ? sel.files : undefined}
                bringBack={(f) => {
                  if (readOnly) return undefined;
                  // A file that is gone comes from the older of the two, and any other one from the version on screen.
                  const from = f.status === 'D' ? entries!.find((e) => e.sha === pair.from) : sel;
                  const isThere = f.status === 'D' || pair.to === sel.sha || f.status !== 'A';
                  return from && from !== newest && isThere ? () => void goBack(from, f.path) : undefined;
                }}
              />
            )}
          </>
        )}
      </section>
    </div>
  );
}

const save = (url: string) => saveFile(url).then((name) => toast(`Saved ${name}`, 'success'), toastError);

function Choices({ label, list }: { label: string; list: HistoryEntry[] }) {
  if (!list.length) return null;
  return (
    <optgroup label={label}>
      {list.map((e) => (
        <option key={e.sha} value={e.sha}>
          {e.name ? `${e.name} (${moment(e)})` : `${moment(e)}, ${about(e).who}`}
        </option>
      ))}
    </optgroup>
  );
}

interface TimelineProps {
  shown: HistoryEntry[];
  all: HistoryEntry[] | null;
  error: string;
  named: boolean;
  sel: string | undefined;
  other: string;
  onPick: (e: HistoryEntry) => void;
  /** Someone pressed a version, and did not only pass it with the arrow keys. */
  onRead: () => void;
  onRetry: () => void;
  older?: () => void;
}

/** The versions by day. The arrow keys go from one to the next. */
function Timeline({ shown: found, all, error, named, sel, other, onPick, onRead, onRetry, older }: TimelineProps) {
  const list = useRef<HTMLDivElement>(null);
  /** One version of each run that someone has opened. */
  const [opened, setOpened] = useState<string[]>([]);
  const rows = gathered(found, (e) => e.sha === sel || e.sha === other || opened.includes(e.sha) || found.length !== all?.length);
  const shown = rows.map((r) => r.entry);
  const between = new Map(rows.map((r) => [r.entry.sha, r.more]));
  const at = shown.findIndex((e) => e.sha === sel);
  const onKey = (e: KeyboardEvent) => {
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: shown.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = shown[Math.max(0, Math.min(shown.length - 1, to))];
    if (!next) return;
    onPick(next);
    list.current?.querySelector<HTMLElement>(`[data-sha="${next.sha}"]`)?.focus();
  };
  if (error)
    return (
      <div className="empty small-empty" role="alert">
        <Icon name="alert" size={26} />
        <b>The versions could not be read</b>
        <p>{error}</p>
        <button onClick={onRetry}>Try again</button>
      </div>
    );
  if (!all)
    return (
      <p className="history-wait muted" role="status">
        <Spinner /> Reading the versions
      </p>
    );
  if (!all.length)
    return (
      <div className="empty small-empty">
        <Icon name="history" size={26} />
        <b>No versions yet</b>
        <p>One is kept every few minutes while people write, and none is ever thrown away.</p>
      </div>
    );
  return (
    <div className="history-scroll">
      {!shown.length && (
        <div className="empty small-empty">
          <b>{named && !all.some((e) => e.name) ? 'No version has a name yet' : 'No version matches'}</b>
          <p>{named && !all.some((e) => e.name) ? 'Open a version and press "Name this version".' : 'Try fewer words, or show older versions.'}</p>
        </div>
      )}
      <div role="listbox" aria-label="Versions" ref={list} onKeyDown={onKey}>
        {byDay(shown).map(([day, entries]) => (
          <div key={day} role="group" aria-label={day}>
            <div className="history-day" aria-hidden>
              {day}
            </div>
            {entries.map((e) => {
              const { who, what, says } = about(e);
              const more = between.get(e.sha)!;
              return [
                <button
                  key={e.sha}
                  data-sha={e.sha}
                  role="option"
                  className="history-item"
                  aria-selected={e.sha === sel}
                  tabIndex={e.sha === sel || (at < 0 && e === shown[0]) ? 0 : -1}
                  onClick={() => (onPick(e), onRead())}
                >
                  {e.name && <span className="version-name">{e.name}</span>}
                  <span className="history-line" title={says}>
                    <span className="time">{clock(e.time)}</span>
                    {what}
                  </span>
                  {e.kind === 'commit' && <span className="kind">Git</span>}
                  {e.sha === other && <span className="kind">compared</span>}
                  <span className="history-who">{who}</span>
                </button>,
                more.length > 0 && (
                  <button
                    key={`${e.sha} more`}
                    role="option"
                    aria-selected={false}
                    className="history-item history-more"
                    onClick={() => {
                      flushSync(() => setOpened([...opened, more[0].sha]));
                      list.current?.querySelector<HTMLElement>(`[data-sha="${more[0].sha}"]`)?.focus();
                    }}
                  >
                    {more.length} more from the folder
                  </button>
                ),
              ];
            })}
          </div>
        ))}
      </div>
      {older && (
        <button className="ghost small history-older" onClick={older}>
          Show older
        </button>
      )}
    </div>
  );
}

interface ChangesProps {
  projectId: string;
  pair: { from: string | null; to: string };
  /** The files, when the list of versions has them already. */
  known?: Files;
  /** What to do to bring a file back, when there is something to bring back. */
  bringBack: (f: Files[number]) => (() => void) | undefined;
}

/** The files that changed and the text of one of them. */
function Changes({ projectId, pair, known, bringBack }: ChangesProps) {
  const [found, setFound] = useState<Files | null>(null);
  const [path, setPath] = useState('');
  useEffect(() => {
    if (known) return;
    let off = false;
    setFound(null);
    get<Files>(`/api/projects/${projectId}/history/changed?from=${pair.from}&to=${pair.to}`).then(
      (l) => off || setFound(l),
      (e) => off || (setFound([]), toastError(e)),
    );
    return () => void (off = true);
  }, [projectId, pair.from, pair.to, !known]);
  const files = known ?? found;
  if (!files)
    return (
      <p className="history-wait muted" role="status">
        <Spinner /> Comparing
      </p>
    );
  const file = files.find((f) => f.path === path) ?? files.find((f) => /\.tex$/i.test(f.path)) ?? files[0];
  if (!file)
    return (
      <div className="empty">
        <Icon name="check" size={28} />
        <b>Nothing changed</b>
        <p>All files are the same in both versions.</p>
      </div>
    );
  const back = bringBack(file);
  return (
    <div className="history-changes">
      {files.length > 1 && (
        <nav className="history-files" aria-label="Files that changed">
          {files.map((f) => (
            <button key={f.path} aria-current={f === file} title={f.path} onClick={() => setPath(f.path)}>
              <span>{f.path}</span>
              {STATUS[f.status] && <em>{STATUS[f.status]}</em>}
            </button>
          ))}
        </nav>
      )}
      <div className="history-file">
        <div className="history-file-head">
          <h3>{file.path}</h3>
          {STATUS[file.status] && <span className="muted small">{STATUS[file.status]}</span>}
          <span className="spacer" />
          {back && (
            <button className="small" onClick={back}>
              Bring this file back
            </button>
          )}
        </div>
        <TextDiff projectId={projectId} pair={pair} path={file.path} status={file.status} />
      </div>
    </div>
  );
}
