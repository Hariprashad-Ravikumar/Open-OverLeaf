import { useEffect, useState } from 'react';

/** Without a server there is nobody to answer /project/x, so there the page's place goes after a #. */
const HASH = __BROWSER_EDITION__;
/** Where the page is now, with its query. */
export const place = () => (HASH ? location.hash.slice(1) || '/' : location.pathname + location.search);
const href = (to: string) => (HASH ? `#${to}` : to);

export function navigate(to: string, replace = false) {
  if (replace) history.replaceState(null, '', href(to));
  else history.pushState(null, '', href(to));
  window.dispatchEvent(new Event('ool:navigate'));
}

export function useLocation() {
  const [loc, setLoc] = useState(place);
  useEffect(() => {
    const on = () => setLoc(place());
    window.addEventListener('popstate', on);
    window.addEventListener('ool:navigate', on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener('ool:navigate', on);
    };
  }, []);
  return loc;
}

export function Link({ to, children, className, title }: { to: string; children: React.ReactNode; className?: string; title?: string }) {
  return (
    <a
      href={href(to)}
      className={className}
      title={title}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}
