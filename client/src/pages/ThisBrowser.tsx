import { useEffect, useState } from 'react';
import { patch, timeAgo } from '../api';
import { Icon, toast, toastError } from '../components/ui';
import { here } from '../live';
import type { Session } from '../main';
import { AppHeader } from './AppHeader';
import { Part } from './Part';
import { WritingHelp } from './WritingHelp';

const size = (n: number) =>
  n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(1)} GB`;

/** Settings of the edition without a server: a name for new papers, and copies to keep elsewhere. */
export function ThisBrowserPage({ session }: { session: Session }) {
  const [name, setName] = useState(session.user!.name === 'You' ? '' : session.user!.name);
  const [used, setUsed] = useState<{ usage?: number; quota?: number; kept: boolean } | null>(null);
  const [backed, setBacked] = useState(() => Number(localStorage.getItem('ool.backup')) || 0);

  useEffect(() => {
    document.title = 'This browser · Open-OverLeaf';
    void (async () => {
      const [e, kept] = await Promise.all([navigator.storage?.estimate?.(), navigator.storage?.persisted?.()]);
      setUsed({ ...e, kept: !!kept });
    })().catch(() => {});
  }, []);

  return (
    <div className="page">
      <AppHeader session={session} />
      <main className="narrow">
        <h1>This browser</h1>

        <Part
          title="Your projects"
          lead="They are kept in this browser, on this device, and nowhere else. One that you share also goes to your relay, encrypted."
        >
          {!here.keeps && (
            <div className="banner warn inline" role="alert">
              <Icon name="alert" /> This browser refuses to keep anything for this site. Projects are gone when you close the tab.
            </div>
          )}
          <p>Clearing this site's data in the browser deletes them, so keep a copy of anything you can't lose.</p>
          <div className="row wrap">
            <a
              className="button primary"
              href="/api/backup.zip"
              onClick={() => {
                localStorage.setItem('ool.backup', String(Date.now()));
                setBacked(Date.now());
              }}
            >
              <Icon name="download" /> Back up everything (.zip)
            </a>
            <span className="muted">{backed ? `Last backup: ${timeAgo(backed)}` : 'No backup yet'}</span>
          </div>
          <p className="muted">
            The backup holds the files of every project, without their history, comments and undecided suggestions. Drop it on the page with your projects to
            bring them back. An Open-OverLeaf server takes it too.
          </p>
          {!!used?.usage && (
            <p className="muted">
              This site uses {size(used.usage)} of the {size(used.quota ?? 0)} this browser allows it, LaTeX packages included.
            </p>
          )}
        </Part>

        <Part title="Your name" lead="It goes in the author line of new projects, and on your comments and suggestions.">
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault();
              await patch('/api/me', { name }).then(() => toast('Saved', 'success'), toastError);
              void session.refresh();
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada Lovelace" aria-label="Your name" autoComplete="name" />
            <button>Save name</button>
          </form>
        </Part>

        <WritingHelp here />

        <Part title="What needs a server" lead="Co-authors who only suggest or comment, chat, git sync, XeLaTeX, LuaLaTeX and Biber.">
          <p>An Open-OverLeaf server is free. You run it on your own computer or on a server of your own.</p>
          <div className="row">
            <a className="button" href="https://github.com/Hariprashad-Ravikumar/Open-OverLeaf#install" target="_blank" rel="noreferrer">
              <Icon name="github" /> How to run it
            </a>
          </div>
          <p className="muted">
            The LaTeX in this page is pdfTeX with packages from TeX Live 2023. <a href="./tex/NOTICE.txt">Licenses</a>
          </p>
        </Part>
      </main>
    </div>
  );
}
