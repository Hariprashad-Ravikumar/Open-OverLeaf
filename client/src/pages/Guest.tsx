import { useEffect, useState } from 'react';
import { bareName } from '../../../shared/people';
import { get, patch, post, timeAgo, type User } from '../api';
import { Icon, Modal, Spinner, toast, toastError } from '../components/ui';
import { WaitingList } from '../components/WaitingList';
import { Link, navigate } from '../router';
import type { Session } from '../main';
import { AppHeader } from './Dashboard';

/** The first page of someone without an account: the projects their links opened, and the way to an account. */
export function GuestPage({ session }: { session: Session }) {
  const user = session.user!;
  const [projects, setProjects] = useState<{ id: string; name: string; owner: string; updatedAt: number; trashed: boolean }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(bareName(user.name));

  const load = () =>
    get('/api/projects').then(
      (p) => (setProjects(p), setError(null)),
      (e) => setError(e.message),
    );
  useEffect(() => {
    document.title = 'Shared with you · Open-OverLeaf';
    void load();
  }, []);
  const open = projects?.filter((p) => !p.trashed);

  return (
    <div className="page">
      <AppHeader session={session} />
      <main className="narrow">
        <h1>Shared with you</h1>
        <WaitingList quiet />
        <section className="card">
          {error ? (
            <p role="alert">
              Could not load your projects. {error}{' '}
              <button className="small" onClick={load}>
                Try again
              </button>
            </p>
          ) : !open ? (
            <p className="muted">
              <Spinner /> Loading
            </p>
          ) : open.length === 0 ? (
            <p className="muted">No project is open to you any more. Ask the person who invited you for a new link.</p>
          ) : (
            <ul className="guest-projects">
              {open.map((p) => (
                <li key={p.id}>
                  <Icon name="file" />
                  <Link to={`/project/${p.id}`}>{p.name}</Link>
                  <span className="muted small">
                    {p.owner}, {timeAgo(p.updatedAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <h2>Your name</h2>
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault();
              await patch('/api/me', { name }).then(() => toast('Saved', 'success'), toastError);
              void session.refresh();
            }}
          >
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} aria-label="Your name" autoComplete="name" />
            <button disabled={!name.trim()}>Save</button>
          </form>
        </section>

        <section className="card">
          <h2>Make an account</h2>
          <p className="muted">
            With an account you can edit, start your own projects and come back from any computer. Your comments and the projects above stay yours.
          </p>
          {session.status.allowSignup ? (
            <AccountForm
              action="Make my account"
              send={(form) => post('/api/me/account', form)}
              onDone={async () => {
                await session.refresh();
                toast('You have an account now', 'success');
                navigate('/');
              }}
            />
          ) : (
            <p className="note">Sign-up is closed on this server. Ask its admin to give you an account. They find you in the list of people.</p>
          )}
          <p className="muted small">
            Have one already? <Link to="/login">Sign in</Link>
          </p>
        </section>
      </main>
    </div>
  );
}

function AccountForm({
  action,
  send,
  onDone,
}: {
  action: string;
  send: (form: { username: string; password: string }) => Promise<unknown>;
  onDone: () => void | Promise<void>;
}) {
  const [form, setForm] = useState({ username: '', password: '' });
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await send(form);
          await onDone();
        } catch (err) {
          toastError(err);
          setBusy(false);
        }
      }}
    >
      <div className="grid2">
        <label>
          Username
          <input autoComplete="username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required />
        </label>
        <label>
          Password <span className="muted">(at least 8 characters)</span>
          <input
            type="password"
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            minLength={8}
            required
          />
        </label>
      </div>
      <div className="row end">
        <button className="primary" disabled={busy}>
          {busy && <Spinner />} {action}
        </button>
      </div>
    </form>
  );
}

/** The admin's way to turn a guest into an account. */
export function GiveAccountDialog({ guest, onClose, onDone }: { guest: User; onClose: () => void; onDone: () => void }) {
  return (
    <Modal title={`An account for ${bareName(guest.name)}`} onClose={onClose}>
      <p className="muted">They keep their comments and projects. Tell them the username and password, and they can change the password later.</p>
      <AccountForm action="Make the account" send={(form) => post(`/api/admin/users/${guest.id}/account`, form)} onDone={onDone} />
    </Modal>
  );
}
