import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GITHUB, KNOWN_HOSTS, onGitHub, type HostLogin, type HostName, type Repo, type Repos } from '../../../shared/githosts';
import { get } from '../api';
import { Link } from '../router';
import { Spinner } from './ui';

/** What the button for git says. The address of a server of one's own is too long for it. */
export const shortHost = (host: HostName | null | undefined) => KNOWN_HOSTS.find((h) => h.origin === host?.origin)?.name ?? 'Git';
export const hostIcon = (host: Pick<HostName, 'kind'> | null | undefined) => (host?.kind === 'github' ? 'github' : 'git');
/** The host in the address of a repository's page, if everybody knows it. */
export const knownAt = (web: string) => KNOWN_HOSTS.find((h) => web.startsWith(`${h.origin}/`));

/** The git hosts this person has connected. Null while they are on their way. */
export function useHosts() {
  const [hosts, setHosts] = useState<HostLogin[] | null>(null);
  useEffect(() => {
    get<HostLogin[]>('/api/me/hosts').then(setHosts, () => setHosts([]));
  }, []);
  return hosts;
}

/** Which of the connected hosts. With one there is nothing to choose. */
export function HostChoice({ hosts, origin, onChange }: { hosts: HostLogin[]; origin: string; onChange: (origin: string) => void }) {
  if (hosts.length < 2) return null;
  return (
    <label>
      Git host
      <select value={origin} onChange={(e) => onChange(e.target.value)}>
        {hosts.map((h) => (
          <option key={h.origin} value={h.origin}>
            {h.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** What an address in the field above stands for. The short form is always GitHub's, whichever host is chosen below. */
export function AddressHint({ id, value }: { id: string; value: string }) {
  const short = onGitHub(value);
  return (
    <p className="field-hint" id={id}>
      {short ? (
        <>
          This is <b>github.com/{short}</b>. For a repository on another host, enter its whole address.
        </>
      ) : (
        'owner/repo is short for GitHub. For any other host, enter the whole address.'
      )}
    </p>
  );
}

/** With more repositories than this there is a field to search them. */
const FEW = 8;

/** The repositories at a host, to pick one by pressing it. The list is one stop for the Tab key, and the arrow keys move in it. */
export function RepoList({ host, picked, onPick }: { host: HostLogin; picked: string; onPick: (address: string, r: Repo) => void }) {
  const [found, setFound] = useState<(Repos & { origin: string; error?: string }) | null>(null);
  const [tries, setTries] = useState(0);
  const [find, setFind] = useState('');
  const [stop, setStop] = useState('');
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let on = true;
    setFound(null);
    setFind('');
    get<Repos>(`/api/hosts/repos?origin=${encodeURIComponent(host.origin)}`).then(
      (r) => on && setFound({ ...r, origin: host.origin }),
      (e: Error) => on && setFound({ origin: host.origin, repos: [], more: false, error: e.message }),
    );
    return () => void (on = false);
  }, [host.origin, tries]);
  if (!found || found.origin !== host.origin)
    return (
      <p className="muted" role="status">
        <Spinner /> Loading your repositories
      </p>
    );
  if (found.error)
    return (
      <p className="muted" role="status">
        Your repositories did not load. {found.error}{' '}
        <button type="button" className="small" onClick={() => setTries(tries + 1)}>
          Try again
        </button>
      </p>
    );
  if (!found.repos.length) return <p className="muted">This token reaches no repositories on {host.name} yet.</p>;

  // The short form is GitHub's.
  const addressOf = (r: Repo) => (host.origin === GITHUB ? r.fullName : r.cloneUrl);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? found.repos.filter((r) => words.every((w) => r.fullName.toLowerCase().includes(w))) : found.repos;
  const tab = shown.find((r) => r.fullName === stop) ?? shown.find((r) => addressOf(r) === picked) ?? shown[0];
  const go = (to: number) => list.current?.querySelectorAll<HTMLElement>('[role=option]')[Math.max(0, Math.min(shown.length - 1, to))]?.focus();
  const onKey = (e: KeyboardEvent) => {
    const at = shown.indexOf(tab);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + 5, PageUp: at - 5, Home: 0, End: shown.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to);
  };
  return (
    <div className="repo-pick">
      {found.repos.length > FEW && (
        <>
          <label>
            Find a repository on {host.name}
            <input
              type="search"
              value={find}
              autoComplete="off"
              onChange={(e) => setFind(e.target.value)}
              onKeyDown={(e) => e.key === 'ArrowDown' && tab && (e.preventDefault(), go(shown.indexOf(tab)))}
            />
          </label>
          <p className="visually-hidden" role="status">
            {words.length && shown.length ? `${shown.length} ${shown.length === 1 ? 'repository' : 'repositories'} found` : ''}
          </p>
        </>
      )}
      {shown.length > 0 && (
        <div className="repo-list" role="listbox" aria-label={`Your repositories on ${host.name}`} ref={list} onKeyDown={onKey}>
          {shown.map((r) => {
            const on = picked === addressOf(r);
            return (
              <button
                type="button"
                role="option"
                key={r.fullName}
                className={on ? 'active' : ''}
                aria-selected={on}
                tabIndex={r === tab ? 0 : -1}
                onFocus={() => setStop(r.fullName)}
                onClick={() => onPick(addressOf(r), r)}
              >
                {r.fullName} {r.private && <span className="muted small">private</span>}
              </button>
            );
          })}
        </div>
      )}
      <p className="muted small" role={shown.length ? undefined : 'status'}>
        {!shown.length && 'No repository in this list has that in its name. '}
        {found.more
          ? `These are ${found.repos.length} of your repositories on ${host.name}. If yours isn't here, type its address above.`
          : !shown.length && 'You can also type its address above.'}
      </p>
    </div>
  );
}

export const TokenHint = () => (
  <p className="note">
    Public repositories can be pulled without a token. To push, or to use private repositories, connect GitHub, GitLab, Codeberg or a server of your own in{' '}
    <Link to="/account">your account settings</Link>.
  </p>
);
