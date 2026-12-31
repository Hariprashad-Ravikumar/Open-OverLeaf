import { useEffect, useState } from 'react';
import type { DeskPaper } from '../../../shared/desk';
import { dayOf } from '../../../shared/outcome';
import { bareName } from '../../../shared/people';
import { sayNews } from '../../../shared/waiting';
import { get, patch, post, timeAgo, type User } from '../api';
import { Icon, Modal, Spinner, toast, toastError } from '../components/ui';
import { useWaiting, WaitingList } from '../components/WaitingList';
import { Link, navigate } from '../router';
import type { Session } from '../main';
import { AppHeader } from './AppHeader';
import { DEVICE_TITLE, DeviceLink } from './Device';
import { Part } from './Part';
import { Sheet } from './Sheet';

/** The first page of someone without an account: the projects their links opened, and the way to an account. */
export function GuestPage({ session }: { session: Session }) {
  const user = session.user!;
  const [projects, setProjects] = useState<DeskPaper[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(bareName(user.name));
  const { items: news } = useWaiting();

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
  const newsOf = (id: string) => sayNews((news ?? []).filter((i) => i.project.id === id));

  return (
    <div className="page">
      <AppHeader session={session} />
      <main className="narrow">
        <h1>Shared with you</h1>
        <WaitingList quiet />
        {error ? (
          <div className="banner error inline" role="alert">
            <Icon name="alert" />
            <span>Could not load your projects. {error}</span>
            <button className="small" onClick={load}>
              Try again
            </button>
          </div>
        ) : !open ? (
          <p className="muted" role="status">
            <Spinner /> Loading
          </p>
        ) : open.length === 0 ? (
          <p className="muted">No project is open to you any more. Ask the person who invited you for a new link.</p>
        ) : (
          <ul className="guest-projects">
            {open.map((p) => (
              <li key={p.id}>
                <Sheet p={p} />
                <div>
                  <Link to={`/project/${p.id}`} className="project-name">
                    {p.name}
                  </Link>
                  <span className="muted">
                    {p.owner}, changed {timeAgo(p.updatedAt)}
                  </span>
                  {p.finishedAt && <span className="muted">You finished on {dayOf(p.finishedAt)}</span>}
                  {newsOf(p.id) && <b className="guest-news">{newsOf(p.id)}</b>}
                </div>
              </li>
            ))}
          </ul>
        )}

        <Part title="Your name" lead="Others see it on your comments and suggestions.">
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault();
              await patch('/api/me', { name }).then(() => toast('Saved', 'success'), toastError);
              void session.refresh();
            }}
          >
            <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} aria-label="Your name" autoComplete="name" />
            <button disabled={!name.trim()}>Save name</button>
          </form>
        </Part>

        <Part title={DEVICE_TITLE} lead="This browser remembers you. On another device you would start as someone new, unless you open your own link there.">
          <DeviceLink />
        </Part>

        <Part title="Make an account" lead="With an account you can edit and start projects of your own. Your comments and the projects above stay yours.">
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
          <p className="muted">
            Have one already? <Link to="/login">Sign in</Link>
          </p>
        </Part>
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
  const [error, setError] = useState('');
  const set = (change: Partial<typeof form>) => (setForm({ ...form, ...change }), setError(''));
  // The server says one thing at a time, and names the password when that is it.
  const wrong = error && (/password/i.test(error) ? 'password' : 'username');
  const bad = (field: string) => ({ 'aria-invalid': wrong === field, 'aria-describedby': wrong === field ? 'account-error' : undefined });
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await send(form);
          await onDone();
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <div className="grid2">
        <label>
          Username
          <input autoComplete="username" value={form.username} onChange={(e) => set({ username: e.target.value })} required {...bad('username')} />
        </label>
        <label>
          Password, at least 8 characters
          <input
            type="password"
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => set({ password: e.target.value })}
            minLength={8}
            required
            {...bad('password')}
          />
        </label>
      </div>
      <p id="account-error" className={error ? 'field-error' : 'visually-hidden'} role="alert">
        {error}
      </p>
      <div className="row">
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
      <p className="muted">They keep their comments and projects. Tell them the username and password. They can change the password later.</p>
      <AccountForm action="Make the account" send={(form) => post(`/api/admin/users/${guest.id}/account`, form)} onDone={onDone} />
    </Modal>
  );
}
