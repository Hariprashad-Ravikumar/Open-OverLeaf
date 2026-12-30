import { useCallback, useEffect, useState } from 'react';
import { api, del, get, patch, post, timeAgo, type User } from '../api';
import { askFirst, askText, copyText, Icon, Spinner, toast, toastError } from '../components/ui';
import type { Session } from '../main';
import { AppHeader } from './AppHeader';
import { GiveAccountDialog } from './Guest';
import { Part } from './Part';

/** Something the server knows, with what to show until it is here and when it does not come. */
function useLoaded<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      get<T>(url).then(
        (d) => (setData(d), setError(null)),
        (e: Error) => setError(e.message),
      ),
    [url],
  );
  useEffect(() => void load(), [load]);
  const wait = error ? (
    <p role="alert">
      Could not load this. {error}{' '}
      <button className="small" onClick={() => void load()}>
        Try again
      </button>
    </p>
  ) : data === null ? (
    <p className="muted" role="status">
      <Spinner /> Loading
    </p>
  ) : null;
  return { data, setData, load, wait };
}

/** Runs one request and says how it went. */
async function save(fn: () => Promise<unknown>, done: string): Promise<boolean> {
  try {
    await fn();
    toast(done, 'success');
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

export function AccountPage({ session }: { session: Session }) {
  const user = session.user!;
  const { status } = session;
  useEffect(() => {
    document.title = 'Account · Open-OverLeaf';
  }, []);
  return (
    <div className="page">
      <AppHeader session={session} />
      <main className="narrow">
        <h1>Account</h1>
        <Profile session={session} />
        <GitHub session={session} />
        {!status.singleUser && <Password />}
        <Tokens />
        {user.isAdmin && <WritingHelp />}
        {user.isAdmin && !status.singleUser && <People session={session} />}
        <Part title="About this server">
          <dl className="facts">
            <dt>Version</dt>
            <dd>Open-OverLeaf {status.version}</dd>
            <dt>LaTeX</dt>
            <dd>
              {status.tex.version ?? 'TeX was not found.'}{' '}
              {Object.entries(status.tex.engines)
                .filter(([, ok]) => ok)
                .map(([e]) => e)
                .join(', ')}
            </dd>
            {user.isAdmin && !!status.tex.missing?.length && (
              <>
                <dt>Not installed</dt>
                <dd>
                  {status.tex.missing.map((m) => (
                    <div key={m.name}>
                      <code>{m.name}</code>, for {m.for}
                    </div>
                  ))}
                </dd>
              </>
            )}
            <dt>Compiles</dt>
            <dd>
              {status.sandboxed
                ? 'Each one is confined to its own project. A document cannot read other projects or files of the server.'
                : 'They are not confined on this system, so share this server only with people you trust.'}
            </dd>
          </dl>
          <p className="muted">
            Open-OverLeaf is an open-source project and is not affiliated with or endorsed by Overleaf. Overleaf is a trademark of its owner.
          </p>
        </Part>
      </main>
    </div>
  );
}

function Profile({ session }: { session: Session }) {
  const user = session.user!;
  const [profile, setProfile] = useState({ name: user.name, email: user.email });
  // Linking GitHub can fill in an email.
  useEffect(() => setProfile({ name: user.name, email: user.email }), [user.name, user.email]);
  return (
    <Part title="Profile" lead={<>You are signed in as {user.username}. Your name and email go into the git commits you make here.</>}>
      <form onSubmit={(e) => (e.preventDefault(), void save(() => patch('/api/me', profile).then(session.refresh), 'Saved'))}>
        <div className="grid2">
          <label>
            Name
            <input autoComplete="name" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
          </label>
          <label>
            Email for commits
            <input
              type="email"
              autoComplete="email"
              value={profile.email}
              onChange={(e) => setProfile({ ...profile, email: e.target.value })}
              placeholder="you@example.com"
            />
          </label>
        </div>
        <p className="muted">
          For commits to count on your GitHub profile, use an email that is on your GitHub account, or the no-reply address that GitHub gave you.
        </p>
        <div className="row">
          <button>Save profile</button>
        </div>
      </form>
    </Part>
  );
}

function GitHub({ session }: { session: Session }) {
  const user = session.user!;
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const connect = async () => {
    setBusy(true);
    try {
      const r = await api<{ user: User }>('PUT', '/api/me/github', { token });
      setToken('');
      await session.refresh();
      toast(`Connected as ${r.user.githubLogin}`, 'success');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Part title="GitHub" lead="Push projects to repositories and pull what co-authors changed there.">
      {user.hasGithubToken ? (
        <div className="row wrap">
          <span>
            <Icon name="github" className="inline-icon" /> Connected as <b>{user.githubLogin}</b>, for the repositories this token can reach.
          </span>
          <button className="danger-outline" onClick={() => void save(() => del('/api/me/github').then(session.refresh), 'Token removed')}>
            Remove token
          </button>
        </div>
      ) : (
        <>
          <p>It works with a personal access token that you make on GitHub. The token is stored encrypted on this server and only used for your own syncs.</p>
          <ol className="steps">
            <li>
              Open{' '}
              <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
                the page for new tokens on GitHub
              </a>
              .
            </li>
            <li>Pick the repositories Open-OverLeaf may use, or all of them.</li>
            <li>
              Under <b>Repository permissions</b>, set <b>Contents</b> to <b>Read and write</b>. To make new repositories from here, use a classic token with
              the <code>repo</code> scope.
            </li>
            <li>Paste the token here.</li>
          </ol>
          <form className="row" onSubmit={(e) => (e.preventDefault(), void connect())}>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="github_pat_..."
              aria-label="GitHub token"
              autoComplete="off"
            />
            <button disabled={!token.trim() || busy}>{busy && <Spinner />} Connect</button>
          </form>
        </>
      )}
      <p className="muted">
        Any other git server works too. Link a project with an SSH address, and Open-OverLeaf uses the SSH keys of the account that this server runs under.
      </p>
    </Part>
  );
}

function Password() {
  const [pw, setPw] = useState({ current: '', next: '' });
  return (
    <Part title="Password">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (await save(() => post('/api/me/password', pw), 'Password changed')) setPw({ current: '', next: '' });
        }}
      >
        <div className="grid2">
          <label>
            Current password
            <input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          </label>
          <label>
            New password, at least 8 characters
            <input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} minLength={8} />
          </label>
        </div>
        <div className="row">
          <button disabled={!pw.current || pw.next.length < 8}>Change password</button>
        </div>
      </form>
    </Part>
  );
}

interface Token {
  id: string;
  name: string;
  createdAt: number;
  lastUsed: number | null;
}

function Tokens() {
  const { data: list, load, wait } = useLoaded<Token[]>('/api/me/tokens');
  const [fresh, setFresh] = useState<string | null>(null);
  const make = async () => {
    const name = await askText({
      title: 'Make a token',
      body: 'The name shows here, and on suggestions that an assistant makes with it.',
      label: 'What is it for?',
      value: '',
      placeholder: 'Git on my laptop',
      action: 'Make it',
    });
    if (name !== null)
      await post<{ token: string }>('/api/me/tokens', { name: name.trim() || 'Access token' }).then((r) => (setFresh(r.token), void load()), toastError);
  };
  return (
    <Part
      title="Access tokens"
      lead="A token lets git or an AI assistant in as you, without your password. Make one for each, so you can delete one and keep the others."
    >
      {fresh && (
        <div className="banner ok inline">
          <div>
            Copy it now. It is not shown again.
            <div className="row">
              <code className="token">{fresh}</code>
              <button className="icon-btn" title="Copy" aria-label="Copy the token" onClick={() => copyText(fresh)}>
                <Icon name="copy" />
              </button>
            </div>
          </div>
        </div>
      )}
      {wait}
      {list?.length === 0 && !fresh && <p className="muted">You have none yet.</p>}
      {list?.map((t) => (
        <div key={t.id} className="member-row">
          <div>
            <b>{t.name}</b>
            <div className="muted">
              Made {timeAgo(t.createdAt)}, {t.lastUsed ? `used ${timeAgo(t.lastUsed)}` : 'never used'}
            </div>
          </div>
          <div className="spacer" />
          <button
            className="small"
            aria-label={`Delete the token ${t.name}`}
            onClick={() => void save(() => del(`/api/me/tokens/${t.id}`).then(load), 'Token deleted')}
          >
            Delete
          </button>
        </div>
      ))}
      <div className="row">
        <button onClick={() => void make()}>
          <Icon name="plus" /> Make a token
        </button>
      </div>
      <p className="muted">The addresses to use it with are in a project's menu, under "Work in your own tools".</p>
    </Part>
  );
}

interface Help {
  url: string;
  model: string;
  hasKey: boolean;
  enabled: boolean;
}

function WritingHelp() {
  const { data: s, setData, wait } = useLoaded<Help>('/api/admin/ai');
  const [key, setKey] = useState('');
  const send = async (body: Record<string, string>, done: string) => {
    if (await save(async () => setData(await api<Help>('PUT', '/api/admin/ai', body)), done)) setKey('');
  };
  return (
    <Part
      title="Writing help"
      lead={<>Explains errors and rewrites passages with a model you choose. {s && (s.enabled ? 'It is on.' : 'It is off, and nothing needs it.')}</>}
    >
      <p>
        The model can run on your own machine, for example with Ollama, or at a service with your own key. Text is sent only when someone presses a button, and
        only to this address. The answers arrive as suggestions.
      </p>
      {wait}
      {s && (
        <form onSubmit={(e) => (e.preventDefault(), void send({ url: s.url, model: s.model, ...(key ? { key } : {}) }, 'Saved'))}>
          <div className="grid2">
            <label>
              Address
              <input value={s.url} onChange={(e) => setData({ ...s, url: e.target.value })} placeholder="http://localhost:11434/v1" />
            </label>
            <label>
              Model
              <input value={s.model} onChange={(e) => setData({ ...s, model: e.target.value })} placeholder="qwen3:8b" />
            </label>
          </div>
          <label>
            Key {s.hasKey && <span className="hint">One is saved. Leave this empty to keep it.</span>}
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Not needed for Ollama" autoComplete="off" />
          </label>
          <div className="row">
            <button>Save writing help</button>
            {s.enabled && (
              <button type="button" className="ghost" onClick={() => void send({ url: '', model: '', key: '' }, 'Writing help is off')}>
                Turn off
              </button>
            )}
          </div>
        </form>
      )}
    </Part>
  );
}

function People({ session }: { session: Session }) {
  const { data: users, load, wait } = useLoaded<(User & { createdAt: number })[]>('/api/admin/users');
  const [form, setForm] = useState({ username: '', name: '', password: '' });
  const [allow, setAllow] = useState({ allowSignup: session.status.allowSignup, guests: !!session.status.guests });
  const [giving, setGiving] = useState<User | null>(null);
  const change = (what: Partial<typeof allow>) =>
    patch<typeof allow>('/api/admin/settings', what).then((now) => {
      setAllow(now);
      if (what.guests && !now.guests) toast('OPEN_OVERLEAF_GUESTS=0 is set where the server runs, so this stays off.', 'error', 8000);
    }, toastError);
  const remove = async (u: User) => {
    const ok = await askFirst({
      title: u.guest ? `Remove ${u.name}?` : `Delete ${u.name}'s account?`,
      body: u.guest ? 'Their comments and chat messages are deleted too.' : 'Every project they own is deleted too.',
      action: u.guest ? 'Remove guest' : 'Delete account',
      danger: true,
    });
    if (!ok) return;
    await del(`/api/admin/users/${u.id}`).catch(toastError);
    void load();
  };
  return (
    <Part title="People on this server" lead="Who can sign in, and how new people get here.">
      <label className="check">
        <input type="checkbox" checked={allow.allowSignup} onChange={(e) => void change({ allowSignup: e.target.checked })} />
        Anyone who can reach this server may create an account
      </label>
      <label className="check">
        <input type="checkbox" checked={allow.guests} onChange={(e) => void change({ guests: e.target.checked })} />
        Owners may make links that need no account. Guests can read, comment, suggest or edit in that one project, as the link says. Turning this off ends their
        access.
      </label>
      {wait}
      {users && (
        <ul className="people-list" aria-label="People">
          {users.map((u) => (
            <li key={u.id}>
              <span>
                <b>{u.name}</b> {!u.guest && <span className="muted">@{u.username}</span>} {u.isAdmin && <span className="tag">admin</span>}
              </span>
              {u.guest && (
                <button className="small" onClick={() => setGiving(u)}>
                  Give an account
                </button>
              )}
              {u.id !== session.user!.id && (
                <button
                  className="icon-btn danger"
                  title={u.guest ? 'Remove guest' : 'Delete account'}
                  aria-label={u.guest ? `Remove ${u.name}` : `Delete ${u.name}'s account`}
                  onClick={() => void remove(u)}
                >
                  <Icon name="trash" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {giving && (
        <GiveAccountDialog guest={giving} onClose={() => setGiving(null)} onDone={() => (setGiving(null), toast('Account made', 'success'), void load())} />
      )}
      <form
        className="add-account"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!(await save(() => post('/api/admin/users', form), 'Account created'))) return;
          setForm({ username: '', name: '', password: '' });
          void load();
        }}
      >
        <h3>Add an account</h3>
        <div className="grid3">
          <label>
            Username
            <input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoComplete="off" required />
          </label>
          <label>
            Name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="off" />
          </label>
          <label>
            Password for the start
            <input
              type="password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              autoComplete="new-password"
              minLength={8}
              required
            />
          </label>
        </div>
        <p className="muted">They can change the password on this page after they sign in.</p>
        <div className="row">
          <button>Add account</button>
        </div>
      </form>
    </Part>
  );
}
