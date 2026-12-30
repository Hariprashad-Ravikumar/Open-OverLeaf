import { useEffect, useState } from 'react';
import { get, post, type Role } from '../api';
import { Icon, Logo, Spinner } from '../components/ui';
import { Link, navigate } from '../router';
import type { Session } from '../main';

interface Invitation {
  guests: boolean;
  project: string;
  by: string;
  role: Role;
}

/** Someone opened an invite link. People who are signed in join at once, and others give a name if the link takes guests. */
export function JoinPage({ token, session }: { token: string; session: Session }) {
  const [error, setError] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const user = session.user;
  const signIn = `/login?next=${encodeURIComponent(`/join/${token}`)}`;

  useEffect(() => {
    document.title = 'Invitation · Open-OverLeaf';
    // After someone has given a name, the form below takes them on.
    if (invitation) return;
    if (user)
      post<{ id: string }>(`/api/join/${token}`)
        .then(({ id }) => navigate(`/project/${id}`, true))
        .catch((e) => setError(e.message));
    else
      get<Invitation>(`/api/join/${token}`)
        .then((i) => (i.guests ? setInvitation(i) : navigate(signIn, true)))
        .catch((e) => setError(e.message));
  }, [token, user?.id]);

  if (error)
    return (
      <div className="center-page">
        <div className="empty">
          <Icon name="link" size={34} />
          <b>This invite link did not work</b>
          <p>{error}</p>
          {user && <button onClick={() => navigate('/')}>Go to your projects</button>}
          {(!user || user.guest) && <button onClick={() => navigate(signIn)}>Sign in</button>}
        </div>
      </div>
    );
  if (!invitation)
    return (
      <div className="center-page">
        <Spinner size={22} />
      </div>
    );
  return <GuestForm token={token} invitation={invitation} session={session} signIn={signIn} />;
}

function GuestForm({ token, invitation, session, signIn }: { token: string; invitation: Invitation; session: Session; signIn: string }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { id } = await post<{ id: string }>(`/api/join/${token}/guest`, { name });
      await session.refresh();
      navigate(`/project/${id}`, true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={open}>
        <div className="auth-brand">
          <Logo size={34} />
          <span>Open-OverLeaf</span>
        </div>
        <h1 className="invited-to">{invitation.project}</h1>
        <p className="muted">
          {invitation.by} shared this LaTeX project with you.{' '}
          {invitation.role === 'reviewer' ? 'You can read it, comment and suggest changes.' : 'You can read it and comment.'}
        </p>
        <label>
          Your name
          <input
            autoFocus
            autoComplete="name"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            aria-describedby="guest-note"
            aria-invalid={!!error}
          />
        </label>
        <p className="muted small" id="guest-note">
          Others see it with "(guest)" behind it. You don't need an account.
        </p>
        {error && (
          <p className="join-error" role="alert">
            <Icon name="alert" /> {error}
          </p>
        )}
        <button className="primary big wide" disabled={busy || !name.trim()}>
          {busy && <Spinner />} Open the project
        </button>
        <p className="muted center">
          Have an account here? <Link to={signIn}>Sign in</Link>
        </p>
      </form>
      <p className="muted small center">An open-source LaTeX editor. Not affiliated with or endorsed by Overleaf.</p>
    </div>
  );
}
