import { useEffect, useMemo, useRef, useState } from 'react';
import { api, post } from '../api';
import { askFirst, Icon, Spinner, toast, toastError } from '../components/ui';
import { usePersisted } from './hooks';

export interface SearchHit {
  file: string;
  line: number;
  /** Where the match starts in the line, and how long it is. */
  column: number;
  length: number;
  /** The line, or the part of a long one around the match, which starts at `at`. */
  text: string;
  at: number;
}
interface Answer {
  hits: SearchHit[];
  total: number;
  files: number;
  /** True when there were too many to list. */
  cut: boolean;
}

interface Props {
  projectId: string;
  readOnly: boolean;
  /** Replacing makes suggestions instead of edits. */
  suggesting: boolean;
  /** Changes when the text of the project may have changed. */
  version: unknown;
  /** The open file as it reads now. */
  text: string;
  /** Goes up each time someone asks for the search. */
  asked: number;
  onOpen: (hit: SearchHit) => void;
  onClose: () => void;
}

/** Search and replace across every text file in the project. */
export function SearchPanel({ projectId, readOnly, suggesting, version, text, asked, onOpen, onClose }: Props) {
  const [query, setQuery] = usePersisted(`ool.search.${projectId}`, '');
  const [replacing, setReplacing] = useState(false);
  const [replacement, setReplacement] = useState('');
  const [opts, setOpts] = usePersisted('ool.searchOpts', { matchCase: false, word: false, regex: false });
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);

  const run = async (signal?: AbortSignal) => {
    if (!query) return (setAnswer(null), setError(''));
    setBusy(true);
    try {
      setAnswer(await api<Answer>('POST', `/api/projects/${projectId}/search`, { query, ...opts }, { signal }));
      setError('');
    } catch (e) {
      if (signal?.aborted) return;
      setError((e as Error).message);
      setAnswer(null);
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  };
  useEffect(() => {
    const stop = new AbortController();
    const t = setTimeout(() => void run(stop.signal), 220);
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [query, opts, version, text, projectId]);
  // Again each time someone asks for the search.
  useEffect(() => input.current?.select(), [asked]);

  const groups = useMemo(() => {
    const g = new Map<string, SearchHit[]>();
    for (const h of answer?.hits ?? []) g.set(h.file, [...(g.get(h.file) ?? []), h]);
    return [...g];
  }, [answer]);

  const replaceAll = async () => {
    if (!answer?.total) return;
    const n = `${answer.total} place${answer.total === 1 ? '' : 's'}`;
    const files = `${answer.files} file${answer.files === 1 ? '' : 's'}`;
    const ok = await askFirst({
      title: `Replace ${n} in ${files}?`,
      body: suggesting ? 'Each change arrives as a suggestion that an editor can accept or reject.' : 'The version before this is kept in History.',
      action: suggesting ? 'Suggest changes' : 'Replace all',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await post<{ replaced: number; files: number }>(`/api/projects/${projectId}/replace`, { query, ...opts, replacement, suggest: suggesting });
      toast(`${suggesting ? 'Suggested' : 'Replaced'} in ${r.replaced} place${r.replaced === 1 ? '' : 's'}`, 'success');
      setTimeout(() => void run(), 300);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const option = (id: keyof typeof opts, label: string, title: string) => (
    <button
      className={`opt ${opts[id] ? 'on' : ''}`}
      aria-pressed={opts[id]}
      title={title}
      aria-label={title}
      onClick={() => setOpts({ ...opts, [id]: !opts[id] })}
    >
      {label}
    </button>
  );

  return (
    <>
      <div className="panel-head">
        <h2>Search</h2>
        <div className="panel-actions">
          {!readOnly && (
            <button
              className={`icon-btn ${replacing ? 'on' : ''}`}
              onClick={() => setReplacing(!replacing)}
              title="Replace"
              aria-label="Replace"
              aria-pressed={replacing}
            >
              <Icon name="replace" />
            </button>
          )}
          <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close search">
            <Icon name="close" />
          </button>
        </div>
      </div>
      <div className="find-form">
        <div className="search small">
          <input
            ref={input}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find in all files"
            aria-label="Find in all files"
          />
          {option('matchCase', 'Aa', 'Match capitals')}
          {option('word', 'ab', 'Whole words')}
          {option('regex', '.*', 'Regular expression')}
        </div>
        {replacing && (
          <div className="find-replace">
            <input
              className="small"
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              placeholder="Replace with"
              aria-label="Replace with"
            />
            <button className="small" disabled={!answer?.total || busy} onClick={replaceAll}>
              {suggesting ? 'Suggest all' : 'Replace all'}
            </button>
          </div>
        )}
        <div className="find-sum small" role="status">
          {error ? (
            <span className="danger-text">{error}</span>
          ) : busy && !answer ? (
            <Spinner />
          ) : answer && query ? (
            answer.total ? (
              `${answer.total} result${answer.total === 1 ? '' : 's'} in ${answer.files} file${answer.files === 1 ? '' : 's'}${answer.cut ? '. The first 500 are listed.' : ''}`
            ) : (
              'No results'
            )
          ) : null}
        </div>
      </div>
      <div className="panel-body find-list">
        {!query && (
          <div className="empty small-empty">
            <Icon name="search" size={26} />
            <p>Look for a word, a label or a command in every file of the project.</p>
          </div>
        )}
        {groups.map(([file, hits]) => (
          <section key={file}>
            <button
              className="find-file"
              aria-expanded={!closed.has(file)}
              onClick={() => setClosed((s) => (s.has(file) ? (s.delete(file), new Set(s)) : new Set(s).add(file)))}
            >
              <Icon name={closed.has(file) ? 'chevronRight' : 'chevronDown'} size={12} />
              <span title={file}>{file}</span>
              <span className="count quiet">{hits.length}</span>
            </button>
            {!closed.has(file) &&
              hits.map((h, i) => {
                // Long lines are shown around the match.
                const from = Math.max(0, h.at - 12);
                return (
                  <button key={i} className="find-hit" onClick={() => onOpen(h)} title={`${file}, line ${h.line}`}>
                    <span className="ln">{h.line}</span>
                    <span className="find-text">
                      {from > 0 && '…'}
                      {h.text.slice(from, h.at)}
                      <mark>{h.text.slice(h.at, h.at + h.length)}</mark>
                      {h.text.slice(h.at + h.length, h.at + h.length + 80)}
                    </span>
                  </button>
                );
              })}
          </section>
        ))}
      </div>
    </>
  );
}
