import { createRoot } from 'react-dom/client';
import { useEffect, useState, lazy, Suspense } from 'react';
import './styles.css';
import { get, type Status, type User } from './api';
import { navigate, useLocation } from './router';
import { Questions, Spinner, Toasts } from './components/ui';
import { AuthPage } from './pages/Auth';
import { Dashboard } from './pages/Dashboard';
import { AccountPage } from './pages/Account';
import { JoinPage } from './pages/Join';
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
    let user: User | null = null;
    if (status.signedIn) user = (await get<{ user: User }>('/api/me')).user;
    setSession({ status, user, refresh });
  };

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
  if (!session.user && !isAuthPage) {
    queueMicrotask(() => navigate(session.status.needsSetup ? '/setup' : `/login?next=${encodeURIComponent(loc)}`, true));
    return null;
  }
  if (session.user && isAuthPage) {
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
  else if ((m = /^\/join\/([\w-]+)$/.exec(path))) page = <JoinPage token={m[1]} />;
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
    const compiler = await install(__VERSION__);
    show();
    // LaTeX is on its way while the person looks around.
    compiler.start();
  });
else show();
