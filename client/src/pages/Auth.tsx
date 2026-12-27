import { useState } from 'react';
import { post } from '../api';
import { Logo, toastError } from '../components/ui';
import { Link } from '../router';
import type { Session } from '../main';

export function AuthPage({ mode, session }: { mode: 'login' | 'signup' | 'setup'; session: Session }) {
  const [form, setForm] = useState({ username: '', name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const isNew = mode !== 'login';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await post(`/api/${mode}`, isNew ? form : { username: form.username, password: form.password });
      await session.refresh();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-brand">
          <Logo size={40} />
          <div>
            <h1>Open-OverLeaf</h1>
            <p>LaTeX, on your own machine</p>
          </div>
        </div>
        {mode === 'setup' && <p className="muted">Welcome. Create the first account. It becomes the admin of this Open-OverLeaf server.</p>}
        <label>
          Username
          <input autoComplete="username" value={form.username} onChange={set('username')} required autoFocus />
        </label>
        {isNew && (
          <>
            <label>
              Your name <span className="muted">(shown to co-authors and used for git commits)</span>
              <input autoComplete="name" value={form.name} onChange={set('name')} />
            </label>
            <label>
              Email <span className="muted">(optional, used for git commits)</span>
              <input type="email" autoComplete="email" value={form.email} onChange={set('email')} />
            </label>
          </>
        )}
        <label>
          Password
          <input
            type="password"
            autoComplete={isNew ? 'new-password' : 'current-password'}
            value={form.password}
            onChange={set('password')}
            required
            minLength={isNew ? 8 : undefined}
          />
        </label>
        <button className="primary big" disabled={busy}>
          {mode === 'login' ? 'Sign in' : mode === 'setup' ? 'Create admin account' : 'Create account'}
        </button>
        {mode === 'login' && session.status.allowSignup && (
          <p className="muted center">
            New here? <Link to="/signup">Create an account</Link>
          </p>
        )}
        <p className="muted small center">Open-source LaTeX editor. Not affiliated with or endorsed by Overleaf.</p>
        {mode === 'signup' && (
          <p className="muted center">
            Have an account? <Link to="/login">Sign in</Link>
          </p>
        )}
      </form>
    </div>
  );
}
