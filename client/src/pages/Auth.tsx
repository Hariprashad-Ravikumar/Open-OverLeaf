import { useEffect, useState } from 'react';
import { post } from '../api';
import { Spinner } from '../components/ui';
import type { Session } from '../main';
import { Link } from '../router';
import { TitlePage } from './TitlePage';

const SAY = {
  login: { title: 'Sign in', lead: null, action: 'Sign in' },
  signup: { title: 'Create an account', lead: 'For writing papers here, alone or with others.', action: 'Create account' },
  setup: {
    title: 'Set up your server',
    lead: 'The first account looks after this server. It can add other people later.',
    action: 'Create admin account',
  },
};

export function AuthPage({ mode, session }: { mode: 'login' | 'signup' | 'setup'; session: Session }) {
  const [form, setForm] = useState({ username: '', name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const isNew = mode !== 'login';
  const say = SAY[mode];
  /** An invitation led here. It says nothing about the project, since anybody can open a link. */
  const invited = /^\/join\//.test(new URLSearchParams(location.search).get('next') ?? '');
  useEffect(() => {
    document.title = `${say.title} · Open-OverLeaf`;
    setError(null);
  }, [mode]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/${mode}`, isNew ? form : { username: form.username, password: form.password });
      await session.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <TitlePage
      title={say.title}
      lead={
        invited && !isNew
          ? `The link you opened is for people with an account on this server. Sign in and the project opens.${
              session.status.allowSignup ? '' : ' No account here? Ask whoever sent the link for one that needs only a name.'
            }`
          : say.lead
      }
      error={error}
      onSubmit={() => void submit()}
    >
      <label>
        Username
        <input autoComplete="username" value={form.username} onChange={set('username')} required autoFocus />
      </label>
      {isNew && (
        <>
          <label>
            Your name <span className="hint">Co-authors see it, and it goes on your git commits.</span>
            <input autoComplete="name" value={form.name} onChange={set('name')} />
          </label>
          <label>
            Email <span className="hint">You can leave this out. It is only used for git commits.</span>
            <input type="email" autoComplete="email" value={form.email} onChange={set('email')} />
          </label>
        </>
      )}
      <label>
        Password {isNew && <span className="hint">At least 8 characters.</span>}
        <input
          type="password"
          autoComplete={isNew ? 'new-password' : 'current-password'}
          value={form.password}
          onChange={set('password')}
          required
          minLength={isNew ? 8 : undefined}
        />
      </label>
      <button className="primary big wide" disabled={busy}>
        {busy && <Spinner />} {say.action}
      </button>
      {mode === 'login' && session.status.allowSignup && (
        <p className="auth-other">
          New here? <Link to={`/signup${location.search}`}>Create an account</Link>
          {invited && ', or ask whoever sent the link for one that needs only a name.'}
        </p>
      )}
      {mode === 'signup' && (
        <p className="auth-other">
          Have an account? <Link to={`/login${location.search}`}>Sign in</Link>
        </p>
      )}
    </TitlePage>
  );
}
