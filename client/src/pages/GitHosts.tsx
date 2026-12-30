import { useEffect, useRef, useState } from 'react';
import { KNOWN_HOSTS, nameOf, typedOrigin, type HostKind, type HostLogin } from '../../../shared/githosts';
import { api, del, get } from '../api';
import { hostIcon } from '../components/hosts';
import { askFirst, Icon, Spinner, toast, toastError } from '../components/ui';
import type { Session } from '../main';
import { Part } from './Part';

const OTHER = 'other';

/** The address of a server as far as it is typed, or null. */
function whole(address: string): string | null {
  try {
    return typedOrigin(address);
  } catch {
    return null;
  }
}

function Out({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** The shortest way to a token that is good enough. */
function Steps({ kind, origin }: { kind: HostKind; origin: string | null }) {
  const at = origin ? nameOf(origin) : 'the server';
  const page = (path: string, name: string) => (origin ? <Out href={origin + path}>{name}</Out> : <>{name}</>);
  return (
    <ol className="steps">
      {kind === 'github' ? (
        <>
          <li>Open {page('/settings/personal-access-tokens/new', 'the page for new tokens on GitHub')}.</li>
          <li>Pick the repositories Open-OverLeaf may use, or all of them.</li>
          <li>
            Under <b>Repository permissions</b>, set <b>Contents</b> to <b>Read and write</b>. To make new repositories from here, use a classic token with the{' '}
            <code>repo</code> scope.
          </li>
        </>
      ) : kind === 'gitlab' ? (
        <>
          <li>Open {page('/-/user_settings/personal_access_tokens?name=Open-OverLeaf&scopes=api', `the page for personal access tokens on ${at}`)}.</li>
          <li>
            Choose a legacy token if it asks for the type, and tick the scope <code>api</code>. If you don't want to make new repositories from here,{' '}
            <code>read_api</code> and <code>write_repository</code> are enough.
          </li>
          <li>Generate the token and copy it. It is shown once.</li>
        </>
      ) : (
        <>
          <li>Open {page('/user/settings/applications', `the page for access tokens on ${at}`)}.</li>
          <li>
            Give the token a name. Under the permissions, set <b>repository</b> and <b>user</b> to <b>Read and write</b>. If you don't want to make new
            repositories from here, <b>Read</b> is enough for <b>user</b>.
          </li>
          <li>Generate the token and copy it. It is shown once.</li>
        </>
      )}
      <li>Paste the token here.</li>
    </ol>
  );
}

function Connect({ connected, onDone }: { connected: HostLogin[]; onDone: (now: HostLogin[]) => void }) {
  const free = KNOWN_HOSTS.filter((h) => !connected.some((c) => c.origin === h.origin));
  const [which, setWhich] = useState(free[0]?.origin ?? OTHER);
  const [kind, setKind] = useState<'gitlab' | 'forgejo'>('forgejo');
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const known = KNOWN_HOSTS.find((h) => h.origin === which);
  const of = known?.kind ?? kind;
  const origin = known?.origin ?? whole(address);
  // A token is for one host, so it does not stay in the field when that changes.
  const change = (fn: () => void) => (fn(), setToken(''), setError(''));
  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      const now = await api<HostLogin[]>('PUT', '/api/me/hosts', { kind: of, origin: known?.origin ?? address, token });
      setToken('');
      toast(`Connected ${origin ? nameOf(origin) : ''}`.trim(), 'success');
      onDone(now);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => (e.preventDefault(), void (busy || connect()))}>
      <label>
        Git host
        <select value={which} onChange={(e) => change(() => setWhich(e.target.value))}>
          {free.map((h) => (
            <option key={h.origin} value={h.origin}>
              {h.name}
            </option>
          ))}
          <option value={OTHER}>Another server</option>
        </select>
      </label>
      {!known && (
        <div className="grid2">
          <label>
            Address of the server
            <input
              value={address}
              onChange={(e) => change(() => setAddress(e.target.value))}
              placeholder="https://git.example.org"
              autoComplete="off"
              inputMode="url"
            />
          </label>
          <label>
            What runs there
            <select value={kind} onChange={(e) => change(() => setKind(e.target.value as typeof kind))}>
              <option value="forgejo">Forgejo or Gitea</option>
              <option value="gitlab">GitLab</option>
            </select>
          </label>
        </div>
      )}
      <Steps kind={of} origin={origin} />
      <label>
        {known ? `${known.name} token` : 'Token'}
        <input
          type="password"
          value={token}
          onChange={(e) => (setToken(e.target.value), setError(''))}
          placeholder={{ github: 'github_pat_...', gitlab: 'glpat-...', forgejo: '' }[of]}
          autoComplete="off"
          aria-invalid={!!error}
          aria-describedby="host-error"
        />
      </label>
      <p id="host-error" className={error ? 'field-error' : 'visually-hidden'} role="alert">
        {error}
      </p>
      <div className="row">
        <button disabled={!token.trim() || (!known && !address.trim())} aria-disabled={busy || undefined}>
          {busy && <Spinner />} Connect
        </button>
      </div>
    </form>
  );
}

/** Where someone's repositories are, each with a token of its own. */
export function GitHostsPart({ session }: { session: Session }) {
  const [hosts, setHosts] = useState<HostLogin[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const next = useRef<HTMLDivElement>(null);
  const changed = useRef(false);
  const load = () => {
    setError('');
    get<HostLogin[]>('/api/me/hosts').then(setHosts, (e: Error) => setError(e.message));
  };
  useEffect(load, []);
  // What had the focus is gone, and this is what came in its place.
  useEffect(() => {
    if (changed.current) next.current?.querySelector<HTMLElement>('select, button')?.focus();
    changed.current = false;
  }, [hosts, adding]);
  const now = (list: HostLogin[]) => {
    changed.current = true;
    setHosts(list);
    setAdding(false);
    // GitHub can fill in a name and an email.
    void session.refresh();
  };
  const remove = async (h: HostLogin) => {
    const ok = await askFirst({
      title: `Remove the token for ${h.name}?`,
      body: `Projects that sync with it stay linked. To make the token useless everywhere, delete it on ${h.name} as well.`,
      action: 'Remove token',
    });
    if (ok) await del<HostLogin[]>(`/api/me/hosts?origin=${encodeURIComponent(h.origin)}`).then((l) => (now(l), toast('Token removed', 'success')), toastError);
  };
  return (
    <Part title="Git hosts" lead="Push projects to repositories and pull what co-authors changed there.">
      <p>
        Open-OverLeaf signs in with an access token that you make at the host. It is stored encrypted on this server and used only for your own syncs with that
        host.
      </p>
      {error ? (
        <p role="alert">
          Could not load this. {error}{' '}
          <button className="small" onClick={load}>
            Try again
          </button>
        </p>
      ) : !hosts ? (
        <p className="muted" role="status">
          <Spinner /> Loading
        </p>
      ) : (
        <>
          {hosts.map((h) => (
            <div key={h.origin} className="member-row">
              <div>
                <Icon name={hostIcon(h)} className="inline-icon" /> <b>{h.name}</b>
                <div className="muted">Connected as {h.login}, for the repositories this token can reach</div>
              </div>
              <div className="spacer" />
              <button className="small" aria-label={`Remove the token for ${h.name}`} onClick={() => void remove(h)}>
                Remove token
              </button>
            </div>
          ))}
          <div ref={next}>
            {!hosts.length || adding ? (
              <Connect key={hosts.length} connected={hosts} onDone={now} />
            ) : (
              <div className="row">
                <button onClick={() => ((changed.current = true), setAdding(true))}>
                  <Icon name="plus" /> Connect another git host
                </button>
              </div>
            )}
          </div>
        </>
      )}
      <p className="muted">Any other git server works with an SSH address. Open-OverLeaf then uses the SSH keys of the account that this server runs under.</p>
    </Part>
  );
}
