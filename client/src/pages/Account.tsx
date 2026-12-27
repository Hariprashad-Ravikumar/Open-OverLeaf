import { useEffect, useState } from 'react';
import { api, del, get, patch, post, type User } from '../api';
import { Icon, Spinner, toast, toastError } from '../components/ui';
import { AppHeader } from './Dashboard';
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
            Open-OverLeaf is an open-source project and is not affiliated with or endorsed by Overleaf. Overleaf is a trademark of its owner.
          </p>
        </section>
      </main>
    </div>
  );
}

function AdminSection({ session }: { session: Session }) {
  const [users, setUsers] = useState<(User & { createdAt: number })[]>([]);
  const [form, setForm] = useState({ username: '', name: '', password: '' });
  const [signup, setSignup] = useState(session.status.allowSignup);
  const load = () => get('/api/admin/users').then(setUsers).catch(toastError);
  useEffect(() => {
    load();
  }, []);
  return (
    <section className="card">
      <h2>People on this server</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={signup}
          onChange={async (e) => {
            const r = await patch<{ allowSignup: boolean }>('/api/admin/settings', { allowSignup: e.target.checked });
            setSignup(r.allowSignup);
          }}
        />
        Anyone who can reach this server may create an account
      </label>
      <table className="simple-table">
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>
                <b>{u.name}</b> <span className="muted">@{u.username}</span> {u.isAdmin && <span className="tag">admin</span>}
              </td>
              <td className="row-actions">
                {u.id !== session.user!.id && (
                  <button
                    className="icon-btn danger"
                    title="Delete account"
                    onClick={async () => {
                      if (!confirm(`Delete ${u.username} and every project they own?`)) return;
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
