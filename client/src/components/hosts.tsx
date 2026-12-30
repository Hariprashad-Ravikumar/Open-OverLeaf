import { useEffect, useState } from 'react';
import { GITHUB, KNOWN_HOSTS, type HostLogin, type HostName, type Repo } from '../../../shared/githosts';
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

/** The repositories at a host, to pick one by pressing it. */
export function RepoList({ host, picked, onPick }: { host: HostLogin; picked: string; onPick: (address: string, r: Repo) => void }) {
  const [found, setFound] = useState<{ origin: string; repos: Repo[]; error?: string } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let on = true;
    setFound(null);
    get<Repo[]>(`/api/hosts/repos?origin=${encodeURIComponent(host.origin)}`).then(
      (repos) => on && setFound({ origin: host.origin, repos }),
      (e: Error) => on && setFound({ origin: host.origin, repos: [], error: e.message }),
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
  return (
    <div className="repo-list" role="group" aria-label={`Your repositories on ${host.name}`}>
      {found.repos.map((r) => {
        // The short form is GitHub's.
        const address = host.origin === GITHUB ? r.fullName : r.cloneUrl;
        return (
          <button
            type="button"
            key={r.fullName}
            className={picked === address ? 'active' : ''}
            aria-pressed={picked === address}
            onClick={() => onPick(address, r)}
          >
            {r.fullName} {r.private && <span className="muted small">private</span>}
          </button>
        );
      })}
    </div>
  );
}

export const TokenHint = () => (
  <p className="note">
    Public repositories can be pulled without a token. To push, or to use private repositories, connect GitHub, GitLab, Codeberg or a server of your own in{' '}
    <Link to="/account">your account settings</Link>.
  </p>
);
