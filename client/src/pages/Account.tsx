import { useEffect, useState } from 'react';
import { api, del, get, patch, post, timeAgo, type User } from '../api';
import { askFirst, askText, copyText, Icon, Spinner, toast, toastError } from '../components/ui';
import { AppHeader } from './Dashboard';
import { GiveAccountDialog } from './Guest';
import type { Session } from '../main';

export function AccountPage({ session }: { session: Session }) {
  const user = session.user!;
  const [profile, setProfile] = useState({ name: user.name, email: user.email });
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '' });

  useEffect(() => {
    document.title = 'Account · Open-OverLeaf';
  }, []);

  const saveProfile = async () => {
    try {
      await patch('/api/me', profile);
      await session.refresh();
      toast('Saved', 'success');
    } catch (e) {
      toastError(e);
    }
  };

  const saveToken = async () => {
    setBusy(true);
    try {
      const r = await api<{ user: User; suggestedEmail: string }>('PUT', '/api/me/github', { token });
      setToken('');
      await session.refresh();
      setProfile({ name: r.user.name, email: r.user.email });
      toast(`Connected as ${r.user.githubLogin}`, 'success');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <AppHeader session={session} />
      <main className="narrow">
        <h1>Account</h1>

        <section className="card">
          <h2>Profile</h2>
          <p className="muted">
            Your name and email go into the git commits you make from Open-OverLeaf. To have commits count on your GitHub profile, use an email that is on your
            GitHub account, or your GitHub no-reply address.
          </p>
          <div className="grid2">
            <label>
              Name
              <input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
            </label>
            <label>
              Email for commits
              <input value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} placeholder="you@example.com" />
            </label>
          </div>
          <div className="row end">
            <span className="muted small">Signed in as {user.username}</span>
            <button className="primary" onClick={saveProfile}>
              Save profile
            </button>
          </div>
        </section>

        <section className="card">
          <h2>
            <Icon name="github" /> GitHub
          </h2>
          {user.hasGithubToken ? (
            <div className="row">
              <span>
                Connected as <b>{user.githubLogin}</b>. Open-OverLeaf can push to and pull from the repositories this token can reach.
              </span>
              <button
                className="danger-outline"
                onClick={async () => {
                  await del('/api/me/github');
                  await session.refresh();
                  toast('Token removed');
                }}
              >
                Remove token
              </button>
            </div>
          ) : (
            <>
              <p>
                Open-OverLeaf talks to GitHub with a personal access token that you create. It is stored encrypted on this server and used only for your own
                syncs.
              </p>
              <ol className="steps">
                <li>
                  Open{' '}
                  <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
                    GitHub's fine-grained token page
                  </a>
                  .
                </li>
                <li>Pick the repositories Open-OverLeaf may use (or all of them).</li>
                <li>
                  Under <b>Repository permissions</b>, set <b>Contents</b> to <b>Read and write</b>. To create repositories from Open-OverLeaf, use a classic
                  token with the <code>repo</code> scope instead.
                </li>
                <li>Paste the token here.</li>
              </ol>
              <div className="row">
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="github_pat_..."
                  aria-label="GitHub token"
                  autoComplete="off"
                />
                <button className="primary" onClick={saveToken} disabled={!token.trim() || busy}>
                  {busy ? <Spinner /> : null} Connect
                </button>
              </div>
            </>
          )}
          <p className="muted small">
            Not on GitHub? Any git server works. Link a project with an SSH URL and Open-OverLeaf uses the SSH keys of the account it runs under.
          </p>
        </section>

        {!session.status.singleUser && (
          <section className="card">
            <h2>Password</h2>
            <div className="grid2">
              <label>
                Current password
                <input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
              </label>
              <label>
                New password
                <input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} minLength={8} />
              </label>
            </div>
            <div className="row end">
              <button
                onClick={async () => {
                  try {
                    await post('/api/me/password', pw);
                    setPw({ current: '', next: '' });
                    toast('Password changed', 'success');
                  } catch (e) {
                    toastError(e);
                  }
                }}
                disabled={!pw.current || pw.next.length < 8}
              >
                Change password
              </button>
            </div>
          </section>
        )}

        <TokenSection />
        {user.isAdmin && <AiSection />}
        {user.isAdmin && !session.status.singleUser && <AdminSection session={session} />}

        <section className="card">
          <h2>About this server</h2>
          <p className="muted small">
            Open-OverLeaf {session.status.version}. {session.status.tex.version ?? 'TeX not found.'} Engines:{' '}
            {Object.entries(session.status.tex.engines)
              .filter(([, ok]) => ok)
              .map(([e]) => e)
              .join(', ') || 'none'}
            .
          </p>
          <p className="muted small">
            {session.status.sandboxed
              ? 'Each compile is confined to its own project: a document cannot read other projects or server files.'
              : 'Compiles are not confined on this system, so share this server only with people you trust.'}
          </p>
          <p className="muted small">
            Open-OverLeaf is an open-source project and is not affiliated with or endorsed by Overleaf. Overleaf is a trademark of its owner.
          </p>
        </section>
      </main>
    </div>
  );
}

interface Token {
  id: string;
  name: string;
  createdAt: number;
  lastUsed: number | null;
}

function TokenSection() {
  const [list, setList] = useState<Token[]>([]);
  const [fresh, setFresh] = useState<string | null>(null);
  const load = () => get<Token[]>('/api/me/tokens').then(setList).catch(toastError);
  useEffect(() => void load(), []);
  return (
    <section className="card">
      <h2>
        <Icon name="terminal" /> Access tokens
      </h2>
      <p className="muted">
        A token lets git or an AI assistant in as you, without your password. Make one for each, so you can delete one and keep the others. The addresses are in
        a project's menu, under "Work in your own tools".
      </p>
      {fresh && (
        <div className="banner ok inline">
          <div>
            Copy it now; it is not shown again.
            <div className="row">
              <code className="token">{fresh}</code>
              <button className="icon-btn" title="Copy" onClick={() => copyText(fresh)}>
                <Icon name="copy" />
              </button>
            </div>
          </div>
        </div>
      )}
      {list.map((t) => (
        <div key={t.id} className="member-row">
          <div>
            <b>{t.name}</b>
            <div className="muted small">
              Made {timeAgo(t.createdAt)}, {t.lastUsed ? `used ${timeAgo(t.lastUsed)}` : 'never used'}
            </div>
          </div>
          <div className="spacer" />
          <button className="small" onClick={() => del(`/api/me/tokens/${t.id}`).then(load, toastError)}>
            Delete
          </button>
        </div>
      ))}
      <div className="row end">
        <button
          onClick={async () => {
            const name = await askText({
              title: 'Make a token',
              body: 'The name shows here, and on suggestions that an assistant makes with it.',
              label: 'What is it for?',
              value: '',
              placeholder: 'Git on my laptop',
              action: 'Make it',
            });
            if (name !== null)
              await post<{ token: string }>('/api/me/tokens', { name: name.trim() || 'Access token' }).then((r) => (setFresh(r.token), load()), toastError);
          }}
        >
          <Icon name="plus" /> Make a token
        </button>
      </div>
    </section>
  );
}

function AiSection() {
  const [s, setS] = useState<{ url: string; model: string; hasKey: boolean; enabled: boolean } | null>(null);
  const [key, setKey] = useState('');
  useEffect(() => {
    get('/api/admin/ai').then(setS).catch(toastError);
  }, []);
  if (!s) return null;
  const save = async (body: Record<string, string>) => {
    try {
      setS(await api('PUT', '/api/admin/ai', body));
      setKey('');
      toast('Saved', 'success');
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <section className="card">
      <h2>
        <Icon name="wand" /> Writing help {s.enabled ? <span className="tag live">on</span> : <span className="tag">off</span>}
      </h2>
      <p className="muted">
        Optional. Explains errors and rewrites passages with a model you choose: one running on your own machine, such as Ollama, or a service with your own
        key. Text is sent only when someone presses a button, and only to this address. The answers arrive as suggestions.
      </p>
      <div className="grid2">
        <label>
          Address
          <input value={s.url} onChange={(e) => setS({ ...s, url: e.target.value })} placeholder="http://localhost:11434/v1" />
        </label>
        <label>
          Model
          <input value={s.model} onChange={(e) => setS({ ...s, model: e.target.value })} placeholder="qwen3:8b" />
        </label>
      </div>
      <label>
        Key {s.hasKey && <span className="muted small">(one is saved)</span>}
        <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Not needed for Ollama" autoComplete="off" />
      </label>
      <div className="row end">
        {s.enabled && <button onClick={() => save({ url: '', model: '', key: '' })}>Turn off</button>}
        <button className="primary" onClick={() => save({ url: s.url, model: s.model, ...(key ? { key } : {}) })}>
          Save
        </button>
      </div>
    </section>
  );
}

function AdminSection({ session }: { session: Session }) {
  const [users, setUsers] = useState<(User & { createdAt: number })[]>([]);
  const [form, setForm] = useState({ username: '', name: '', password: '' });
  const [allow, setAllow] = useState({ allowSignup: session.status.allowSignup, guests: !!session.status.guests });
  const [giving, setGiving] = useState<User | null>(null);
  const save = (change: Partial<typeof allow>) =>
    patch<typeof allow>('/api/admin/settings', change).then((now) => {
      setAllow(now);
      if (change.guests && !now.guests) toast('OPEN_OVERLEAF_GUESTS=0 is set where the server runs, so this stays off.', 'error', 8000);
    }, toastError);
  const load = () => get('/api/admin/users').then(setUsers).catch(toastError);
  useEffect(() => {
    load();
  }, []);
  return (
    <section className="card">
      <h2>People on this server</h2>
      <label className="check">
        <input type="checkbox" checked={allow.allowSignup} onChange={(e) => save({ allowSignup: e.target.checked })} />
        Anyone who can reach this server may create an account
      </label>
      <label className="check">
        <input type="checkbox" checked={allow.guests} onChange={(e) => save({ guests: e.target.checked })} />
        Owners may make links that need no account. Guests can read, comment and suggest in that one project. Turning this off ends their access.
      </label>
      <table className="simple-table">
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>
                <b>{u.name}</b> {!u.guest && <span className="muted">@{u.username}</span>} {u.isAdmin && <span className="tag">admin</span>}
              </td>
              <td className="row-actions">
                {u.guest && (
                  <button className="small" onClick={() => setGiving(u)}>
                    Give an account
                  </button>
                )}{' '}
                {u.id !== session.user!.id && (
                  <button
                    className="icon-btn danger"
                    title={u.guest ? 'Remove guest' : 'Delete account'}
                    aria-label={u.guest ? `Remove ${u.name}` : `Delete ${u.name}'s account`}
                    onClick={async () => {
                      const ok = await askFirst({
                        title: u.guest ? `Remove ${u.name}?` : `Delete ${u.name}'s account?`,
                        body: u.guest ? 'Their comments and chat messages are deleted too.' : 'Every project they own is deleted too.',
                        action: u.guest ? 'Remove guest' : 'Delete account',
                        danger: true,
                      });
                      if (!ok) return;
                      await del(`/api/admin/users/${u.id}`).catch(toastError);
                      load();
                    }}
                  >
                    <Icon name="trash" />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {giving && (
        <GiveAccountDialog guest={giving} onClose={() => setGiving(null)} onDone={() => (setGiving(null), toast('Account made', 'success'), load())} />
      )}
      <h3>Add an account</h3>
      <div className="grid3">
        <input placeholder="username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
        <input placeholder="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input placeholder="temporary password" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
      </div>
      <div className="row end">
        <button
          className="primary"
          onClick={async () => {
            try {
              await post('/api/admin/users', form);
              setForm({ username: '', name: '', password: '' });
              toast('Account created', 'success');
              load();
            } catch (e) {
              toastError(e);
            }
          }}
        >
          Add account
        </button>
      </div>
    </section>
  );
}
