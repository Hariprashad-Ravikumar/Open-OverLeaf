import { useEffect, useState } from 'react';
import { get, post, timeAgo, type HistoryEntry } from '../api';
import { Icon, Modal, Spinner } from '../components/ui';
import type { SearchHit } from '../editor/SearchPanel';
import { paragraphAt, type Passage, type PointLink } from '../../../shared/reply';
import { sameLink } from './desk';

type Kind = PointLink['kind'];
const TABS: [Kind, string][] = [
  ['place', 'Find a passage'],
  ['change', 'Suggestions'],
  ['version', 'Changes since a version'],
];

interface Props {
  projectId: string;
  /** The point that gets the links. */
  title: string;
  onPick: (links: PointLink[]) => void;
  onClose: () => void;
}

/** Picks the places in the paper that show what was done about a point. */
export function LinkPicker({ projectId, title, onPick, onClose }: Props) {
  const [kind, setKind] = useState<Kind>('place');
  const [picked, setPicked] = useState<PointLink[]>([]);
  const toggle = (l: PointLink) => setPicked((list) => (list.some((x) => sameLink(x, l)) ? list.filter((x) => !sameLink(x, l)) : [...list, l]));
  const is = (l: PointLink) => picked.some((x) => sameLink(x, l));
  return (
    <Modal
      title="Link to the paper"
      onClose={onClose}
      wide
      className="link-picker"
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!picked.length} onClick={() => onPick(picked)}>
            {picked.length > 1 ? `Link ${picked.length} passages` : 'Link the passage'}
          </button>
        </>
      }
    >
      <p className="muted small">{title}. The letter quotes what you pick below the answer.</p>
      <div className="seg" role="group" aria-label="What to link">
        {TABS.map(([k, label]) => (
          <button key={k} className={kind === k ? 'active' : ''} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {label}
          </button>
        ))}
      </div>
      {kind === 'place' && <Places projectId={projectId} is={is} toggle={toggle} />}
      {kind === 'change' && <Suggestions projectId={projectId} is={is} toggle={toggle} />}
      {kind === 'version' && <Since projectId={projectId} is={is} toggle={toggle} />}
    </Modal>
  );
}

interface Lists {
  projectId: string;
  is: (l: PointLink) => boolean;
  toggle: (l: PointLink) => void;
}

function Choice({ link, on, note, onClick }: { link: PointLink; on: boolean; note?: string; onClick: () => void }) {
  return (
    <button className={`choice ${on ? 'active' : ''}`} aria-pressed={on} onClick={onClick}>
      <span className="choice-at">
        <Icon name={on ? 'check' : 'plus'} size={13} /> {link.file}
        {link.line ? `, line ${link.line}` : ''}
        {note && `, ${note}`}
      </span>
      {link.was && <span className="was">{link.was}</span>}
      {link.quote && <span className={link.kind === 'place' ? '' : 'now'}>{link.quote}</span>}
    </button>
  );
}

const Waiting = () => (
  <div className="center-pad" role="status">
    <Spinner /> <span className="visually-hidden">Looking for passages</span>
  </div>
);

/** Searches the text and quotes the paragraph of each match. */
function Places({ projectId, is, toggle }: Lists) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<PointLink[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    if (query.trim().length < 2) return setFound(null);
    let off = false;
    const timer = setTimeout(async () => {
      try {
        const { hits } = await post<{ hits: SearchHit[] }>(`/api/projects/${projectId}/search`, { query: query.trim() });
        const texts = new Map<string, string>();
        const out: PointLink[] = [];
        for (const h of hits.filter((x) => /\.(tex|ltx|bib)$/i.test(x.file)).slice(0, 40)) {
          if (!texts.has(h.file)) texts.set(h.file, await get<string>(`/api/projects/${projectId}/raw?path=${encodeURIComponent(h.file)}`));
          const link: PointLink = { kind: 'place', file: h.file, ...paragraphAt(texts.get(h.file)!, h.line) };
          if (link.quote && !out.some((x) => sameLink(x, link))) out.push(link);
        }
        if (!off) setFound(out);
      } catch (e) {
        if (!off) setError((e as Error).message);
      }
    }, 250);
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [query, projectId]);
  return (
    <>
      <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Words from the passage" aria-label="Words from the passage" />
      <div className="choices">
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {found?.map((l) => (
          <Choice key={`${l.file}:${l.line}`} link={l} on={is(l)} onClick={() => toggle(l)} />
        ))}
        {found?.length === 0 && <p className="muted">Nothing in the paper matches.</p>}
        {!found && !error && <p className="muted">Type a few words to find the passage.</p>}
      </div>
    </>
  );
}

function Suggestions({ projectId, is, toggle }: Lists) {
  const [list, setList] = useState<(Passage & { by: string })[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    get<(Passage & { by: string })[]>(`/api/projects/${projectId}/reply/changes`).then(setList, (e) => setError((e as Error).message));
  }, [projectId]);
  if (error)
    return (
      <p className="field-error" role="alert">
        {error}
      </p>
    );
  if (!list) return <Waiting />;
  return (
    <div className="choices">
      {list.map(({ by, ...c }, i) => {
        const link: PointLink = { kind: 'change', ...c };
        return <Choice key={i} link={link} on={is(link)} note={by} onClick={() => toggle(link)} />;
      })}
      {!list.length && <p className="muted">No suggestion waits for a decision.</p>}
    </div>
  );
}

const label = (v: HistoryEntry) => v.name ?? timeAgo(v.time);

function Since({ projectId, is, toggle }: Lists) {
  const [versions, setVersions] = useState<HistoryEntry[] | null>(null);
  const [sha, setSha] = useState('');
  const [list, setList] = useState<Passage[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    get<HistoryEntry[]>(`/api/projects/${projectId}/history?limit=200`).then(
      (all) => {
        // The version that went to the journal usually has a name.
        const sorted = [...all.filter((v) => v.name), ...all.filter((v) => !v.name)];
        setVersions(sorted);
        setSha((sorted.find((v) => v.name) ?? all[all.length - 1])?.sha ?? '');
      },
      (e) => setError((e as Error).message),
    );
  }, [projectId]);
  useEffect(() => {
    setList(null);
    if (!sha) return;
    let off = false;
    get<Passage[]>(`/api/projects/${projectId}/reply/passages?from=${sha}`).then(
      (l) => off || (setError(''), setList(l)),
      (e) => off || setError((e as Error).message),
    );
    return () => void (off = true);
  }, [sha, projectId]);
  if (error && !versions)
    return (
      <p className="field-error" role="alert">
        {error}
      </p>
    );
  if (!versions) return <Waiting />;
  const from = versions.find((v) => v.sha === sha);
  return (
    <>
      <label>
        The version the reviewers read
        <select value={sha} onChange={(e) => setSha(e.target.value)}>
          {versions.map((v) => (
            <option key={v.sha} value={v.sha}>
              {v.name ? `${v.name}, ` : ''}
              {new Date(v.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
            </option>
          ))}
        </select>
      </label>
      <div className="choices">
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {!list && !error && <Waiting />}
        {list?.map((c, i) => {
          const link: PointLink = { kind: 'version', ...c, since: from && label(from) };
          return <Choice key={i} link={link} on={is(link)} onClick={() => toggle(link)} />;
        })}
        {list?.length === 0 && <p className="muted">The text has not changed since then.</p>}
      </div>
    </>
  );
}
