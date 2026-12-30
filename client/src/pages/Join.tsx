import { useEffect, useState } from 'react';
import { get, post, type Role } from '../api';
import { Spinner } from '../components/ui';
import { Link, navigate } from '../router';
import type { Session } from '../main';
import { TitlePage } from './TitlePage';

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
      <TitlePage title="This link did not work" lead={error}>
        <div className="auth-actions">
          {user && <button onClick={() => navigate('/')}>Go to your projects</button>}
          {(!user || user.guest) && <button onClick={() => navigate(signIn)}>Sign in</button>}
        </div>
      </TitlePage>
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

  const open = async () => {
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
    <TitlePage
      title={invitation.project}
      lead={
        <>
          {invitation.by} shared this paper with you.{' '}
          {invitation.role === 'reviewer' ? 'You can read it, comment and suggest changes.' : 'You can read it and comment.'}
        </>
      }
      error={error}
      onSubmit={() => void open()}
    >
      <label>
        Your name
        <span className="hint" id="guest-note">
          You don't need an account. Others see your name with "(guest)" behind it. This browser remembers you. On another device you can go on as the same
          person: the menu under the name of the project has a link for that.
        </span>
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
      <button className="primary big wide" disabled={busy || !name.trim()}>
        {busy && <Spinner />} Open the paper
      </button>
      <p className="auth-other">
        Have an account here? <Link to={signIn}>Sign in</Link>
      </p>
    </TitlePage>
  );
}
