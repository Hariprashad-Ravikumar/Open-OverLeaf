import type { ReactNode } from 'react';
import { post } from '../api';
import { askFirst, Avatar, Icon, Logo, Menu, useTheme } from '../components/ui';
import type { Session } from '../main';
import { Link, navigate } from '../router';

/** The line at the top of every page that isn't a paper. The projects page puts its search and its New button in it. */
export function AppHeader({ session, children }: { session: Session; children?: ReactNode }) {
  const [theme, toggleTheme] = useTheme();
  const user = session.user!;
  return (
    <header className="app-header">
      <Link to="/" className="brand">
        <Logo size={26} />
        <span>Open-OverLeaf</span>
      </Link>
      {children ?? <div className="spacer" />}
      <button className="icon-btn" onClick={toggleTheme} title={theme === 'dark' ? 'Light theme' : 'Dark theme'} aria-label="Switch theme">
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
      </button>
      <Menu
        align="right"
        trigger={(open, isOpen) => (
          <button
            className={`ghost user-btn ${isOpen ? 'on' : ''}`}
            onClick={open}
            title={user.name}
            aria-label={`${user.name}, account`}
            aria-haspopup="menu"
            aria-expanded={isOpen}
          >
            <Avatar name={user.name} color={user.color ?? '#4f46e5'} size={26} />
            <Icon name="chevronDown" size={13} />
          </button>
        )}
      >
        {(close) => (
          <>
            <button onClick={() => (close(), navigate('/account'))}>
              <Icon name="settings" /> {__BROWSER_EDITION__ ? 'Your name and backup' : user.guest ? 'Your name, and making an account' : 'Account and GitHub'}
            </button>
            {!session.status.singleUser && (
              <button
                onClick={async () => {
                  close();
                  // Without a password there is no way back in as the same person.
                  const ok =
                    !user.guest ||
                    (await askFirst({
                      title: 'Sign out as a guest?',
                      body: 'You can use the link again, but as a new guest. To keep your comments as yours, make an account first.',
                      action: 'Sign out',
                    }));
                  if (!ok || !(await (await import('../keep')).clearForSignOut(user))) return;
                  await post('/api/logout');
                  location.href = '/login';
                }}
              >
                <Icon name="logout" /> Sign out
              </button>
            )}
          </>
        )}
      </Menu>
    </header>
  );
}
