import { createRoot } from 'react-dom/client';
import { useEffect, useState, lazy, Suspense } from 'react';
import './styles.css';
import { get, setLimits, type Status, type User } from './api';
import { navigate, useLocation } from './router';
import { Questions, Spinner, Toasts } from './components/ui';
import { AuthPage } from './pages/Auth';
import { Dashboard } from './pages/Dashboard';
import { AccountPage } from './pages/Account';
import { GuestPage } from './pages/Guest';
import { JoinPage } from './pages/Join';
import { OpenSharedPage } from './pages/OpenShared';
import { SamePage } from './pages/Device';
import { ThisBrowserPage } from './pages/ThisBrowser';

const EditorPage = lazy(() => import('./editor/EditorPage'));

export interface Session {
  status: Status;
  user: User | null;
  refresh: () => Promise<void>;
}

function App() {
  const loc = useLocation();
  const [session, setSession] = useState<Session | null>(null);

  const refresh = async () => {
    const status = await get<Status>('/api/status');
    setLimits(status.limits);
    let user: User | null = null;
    if (status.signedIn) user = (await get<{ user: User }>('/api/me')).user;
    setSession({ status, user, refresh });
  };

  // What was typed without a connection in an earlier visit goes out now.
  const me = session?.user;
  useEffect(() => {
    if (me && !__BROWSER_EDITION__) void import('./keep').then(async (k) => (await k.textsOf(me)).sendWaiting());
  }, [me?.id]);

  useEffect(() => {
    refresh().catch(() => setSession(null));
  }, []);

  if (!session)
    return (
      <div className="center-page">
        <Spinner size={22} />
      </div>
    );

  const path = loc.split('?')[0];
  const isAuthPage = path === '/login' || path === '/signup' || path === '/setup';
  const invited = /^\/join\/([\w-]+)$/.exec(path);
  const same = /^\/same\/([\w-]+)$/.exec(path);
  if (!session.user && !isAuthPage && !((invited || same) && !session.status.needsSetup)) {
    queueMicrotask(() => navigate(session.status.needsSetup ? '/setup' : `/login?next=${encodeURIComponent(loc)}`, true));
    return null;
  }
  // A guest may still sign in to an account.
  if (session.user && !session.user.guest && isAuthPage) {
    const next = new URLSearchParams(loc.split('?')[1] ?? '').get('next');
    queueMicrotask(() => navigate(next && next.startsWith('/') && !next.startsWith('//') ? next : '/', true));
    return null;
  }

  let page: React.ReactNode;
  let m: RegExpExecArray | null;
  if (isAuthPage) page = <AuthPage mode={path.slice(1) as 'login' | 'signup' | 'setup'} session={session} />;
  else if ((m = /^\/project\/([\w-]+)\/?$/.exec(path)))
    page = (
      <Suspense
        fallback={
          <div className="center-page">
            <Spinner size={22} />
          </div>
        }
      >
        <EditorPage key={m[1]} projectId={m[1]} session={session} />
      </Suspense>
    );
  else if (__BROWSER_EDITION__ && /^\/shared(\/|$)/.test(path)) page = <OpenSharedPage key={path} path={path} session={session} />;
  else if (invited) page = <JoinPage key={invited[1]} token={invited[1]} session={session} />;
  else if (same) page = <SamePage key={same[1]} token={same[1]} session={session} />;
  else if (session.user?.guest) page = <GuestPage session={session} />;
  else if (path === '/account') page = __BROWSER_EDITION__ ? <ThisBrowserPage session={session} /> : <AccountPage session={session} />;
  else page = <Dashboard session={session} />;

  return (
    <>
      {page}
      <Questions />
      <Toasts />
    </>
  );
}

const show = () => createRoot(document.getElementById('root')!).render(<App />);
if (__BROWSER_EDITION__)
  void import('./local').then(async ({ install }) => {
    await install(__VERSION__);
    show();
  });
else show();
