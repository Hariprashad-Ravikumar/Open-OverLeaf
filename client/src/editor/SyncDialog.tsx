import { useEffect, useState } from 'react';
import { Link } from '../router';
import { del, get, post, timeAgo, type SyncStatus, type SyncSummary } from '../api';
import { askFirst, Icon, Modal, Spinner, toast, toastError } from '../components/ui';

interface Props {
  projectId: string;
  projectName: string;
  readOnly: boolean;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onStatus: (s: SyncStatus) => void;
}

const CHANGE_LABEL: Record<string, string> = { added: 'new', modified: 'edited', deleted: 'deleted', renamed: 'renamed', conflict: 'conflict' };

export function SyncDialog({ projectId, projectName, readOnly, onClose, onOpenFile, onStatus }: Props) {
  const [st, setSt] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<SyncSummary | null>(null);

  const apply = (s: SyncStatus) => {
    setSt(s);
    onStatus(s);
  };

  const load = async (fetch = false) => {
    try {
      apply(await get<SyncStatus>(`/api/projects/${projectId}/sync${fetch ? '?fetch=1' : ''}`));
    } catch (e) {
      toastError(e);
    }
  };

  useEffect(() => {
    load(true);
  }, []);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
      load();
    }
  };

  const sync = (push: boolean) =>
    run(push ? 'sync' : 'pull', async () => {
      const r = await post<SyncSummary>(`/api/projects/${projectId}/sync`, { message, push });
      setResult(r);
      if (r.state !== 'conflict') {
        setMessage('');
        toast(r.message, 'success');
      }
    });

  return (
    <Modal title="GitHub sync" onClose={onClose} wide>
      {!st ? (
        <p className="muted" role="status">
          <Spinner /> Checking the repository
        </p>
      ) : !st.linked ? (
        <LinkForm projectId={projectId} projectName={projectName} hasToken={st.hasToken} readOnly={readOnly} onLinked={(s) => apply(s)} />
      ) : st.merging ? (
        <ConflictView projectId={projectId} st={st} busy={busy} run={run} onOpenFile={onOpenFile} onDone={(r) => setResult(r)} />
      ) : (
        <div className="sync-view">
          <p className="sync-remote">
            {st.web ? (
              <a href={st.web} target="_blank" rel="noreferrer">
                {st.web.replace('https://github.com/', '')}
              </a>
            ) : (
              <code>{st.remote}</code>
            )}
            <span className="muted">
              branch {st.branch}, {st.lastSyncAt ? `last synced ${timeAgo(st.lastSyncAt)}` : 'not synced yet'}
            </span>
          </p>

          {st.fetchError && (
            <div className="banner warn inline">
              <Icon name="alert" /> {st.fetchError}
            </div>
          )}

          {!st.changes.length && !st.behind && !st.ahead ? (
            <p className="sync-same">
              <Icon name="check" /> This project and the repository are the same.
            </p>
          ) : (
            <ul className="sync-state">
              {st.changes.length > 0 && (
                <li>
                  <b>{st.changes.length}</b> {st.changes.length === 1 ? 'file' : 'files'} changed here since the last commit
                </li>
              )}
              {st.behind > 0 && (
                <li>
                  <b>{st.behind}</b> {st.behind === 1 ? 'commit' : 'commits'} from co-authors to bring in
                </li>
              )}
              {st.ahead > 0 && (
                <li>
                  <b>{st.ahead}</b> {st.ahead === 1 ? 'commit' : 'commits'} here that the repository does not have yet
                </li>
              )}
            </ul>
          )}

          {st.changes.length > 0 && (
            <ul className="change-list" aria-label="Changed files" tabIndex={0}>
              {st.changes.map((c) => (
                <li key={c.path}>
                  <span className="mono">{c.path}</span> <span className="muted small">{CHANGE_LABEL[c.change] ?? c.change}</span>
                </li>
              ))}
            </ul>
          )}

          {result?.state === 'ok' && (
            <div className="banner ok inline">
              <Icon name="check" /> {result.message}
            </div>
          )}

          {!readOnly && (
            <>
              <label>
                What changed
                <textarea rows={2} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Update from Open-OverLeaf" />
                <span className="muted small">Your co-authors read this as the commit message.</span>
              </label>
              <div className="row wrap">
                <button className="primary" onClick={() => sync(true)} disabled={!!busy}>
                  {busy === 'sync' && <Spinner />} Commit, pull and push
                </button>
                <button onClick={() => sync(false)} disabled={!!busy} title="Bring in co-authors' commits without pushing yours">
                  {busy === 'pull' && <Spinner />} Pull only
                </button>
                <button className="ghost" onClick={() => run('fetch', () => load(true))} disabled={!!busy}>
                  {busy === 'fetch' && <Spinner />} Check again
                </button>
              </div>
              <p className="muted small">
                This commits your edits under your name, merges what co-authors pushed and pushes to <b>{st.branch}</b>. "Pull only" commits your edits too, so
                that git can merge them.
              </p>
              <div className="sync-unlink">
                <span className="muted small">
                  Linked to <code>{st.remote}</code>
                </span>
                <button
                  className="danger-outline small"
                  disabled={!!busy}
                  onClick={async () => {
                    const ok = await askFirst({ title: 'Unlink the repository?', body: 'Nothing is deleted on GitHub or here.', action: 'Unlink' });
                    if (ok) void run('unlink', () => del(`/api/projects/${projectId}/sync/link`));
                  }}
                >
                  Unlink
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

function LinkForm({
  projectId,
  projectName,
  hasToken,
  readOnly,
  onLinked,
}: {
  projectId: string;
  projectName: string;
  hasToken: boolean;
  readOnly: boolean;
  onLinked: (s: SyncStatus) => void;
}) {
  const [mode, setMode] = useState<'existing' | 'new'>(hasToken ? 'new' : 'existing');
  const [remote, setRemote] = useState('');
  const [branch, setBranch] = useState('main');
  const [name, setName] = useState(
    projectName
      .replace(/[^\w.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'paper',
  );
  const [priv, setPriv] = useState(true);
  const [busy, setBusy] = useState(false);
  const [repos, setRepos] = useState<{ fullName: string; private: boolean; defaultBranch: string }[] | null>(null);

  useEffect(() => {
    if (hasToken)
      get('/api/github/repos')
        .then(setRepos)
        .catch(() => setRepos([]));
  }, [hasToken]);

  if (readOnly) return <p>This project is not linked to a repository. The owner or an editor can link it.</p>;

  const link = async () => {
    setBusy(true);
    try {
      onLinked(await post<SyncStatus>(`/api/projects/${projectId}/sync/link`, { remote, branch }));
      toast('Linked. Sync to push your work or bring in theirs.', 'success');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    setBusy(true);
    try {
      const r = await post<SyncSummary>(`/api/projects/${projectId}/sync/create-repo`, { name, private: priv });
      toast(r.message, 'success');
      onLinked(await get<SyncStatus>(`/api/projects/${projectId}/sync`));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="link-form">
      <p className="muted">
        Link the project to a git repository, and everyone meets there: co-authors in their own Open-OverLeaf, or in any editor with plain git. Your edits are
        committed under your name, and theirs are merged in.
      </p>
      <div className="seg" role="group" aria-label="Which repository">
        <button className={mode === 'new' ? 'active' : ''} aria-pressed={mode === 'new'} onClick={() => setMode('new')}>
          Create a new one on GitHub
        </button>
        <button className={mode === 'existing' ? 'active' : ''} aria-pressed={mode === 'existing'} onClick={() => setMode('existing')}>
          Use an existing repository
        </button>
      </div>
      {mode === 'new' ? (
        hasToken ? (
          <>
            <label>
              Repository name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="check">
              <input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} /> Private repository
            </label>
            <div className="row end">
              <button className="primary" onClick={create} disabled={busy || !name}>
                {busy && <Spinner />} Create it and push
              </button>
            </div>
          </>
        ) : (
          <p className="note">
            To create repositories, add a GitHub token in <Link to="/account">your account settings</Link>. You can also create an empty repository on GitHub
            yourself and link it with the other option.
          </p>
        )
      ) : (
        <>
          <label>
            Repository
            <input value={remote} onChange={(e) => setRemote(e.target.value)} placeholder="owner/repo, https://..., or git@host:owner/repo.git" />
          </label>
          <label>
            Branch
            <input value={branch} onChange={(e) => setBranch(e.target.value)} />
          </label>
          {repos && repos.length > 0 && (
            <div className="repo-list">
              {repos.slice(0, 40).map((r) => (
                <button
                  key={r.fullName}
                  className={remote === r.fullName ? 'active' : ''}
                  aria-pressed={remote === r.fullName}
                  onClick={() => {
                    setRemote(r.fullName);
                    setBranch(r.defaultBranch);
                  }}
                >
                  {r.fullName} {r.private && <span className="muted small">private</span>}
                </button>
              ))}
            </div>
          )}
          {!hasToken && (
            <p className="muted small">
              Public repositories can be pulled without a token. To push, or to use private repositories, add a GitHub token in{' '}
              <Link to="/account">your account settings</Link>.
            </p>
          )}
          <p className="muted small">
            If the repository already has files, the first sync merges them with this project. To start from a repository's files instead, use Import from
            GitHub on the projects page.
          </p>
          <div className="row end">
            <button className="primary" onClick={link} disabled={busy || !remote.trim()}>
              {busy && <Spinner />} Link repository
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ConflictView({
  projectId,
  st,
  busy,
  run,
  onOpenFile,
  onDone,
}: {
  projectId: string;
  st: SyncStatus;
  busy: string | null;
  run: (label: string, fn: () => Promise<unknown>) => Promise<void>;
  onOpenFile: (p: string) => void;
  onDone: (r: SyncSummary) => void;
}) {
  const resolve = (path: string, choice: 'ours' | 'theirs' | 'edited') =>
    run(`${choice}:${path}`, async () => {
      await post(`/api/projects/${projectId}/sync/resolve`, { path, choice });
    });
  return (
    <div className="conflict-view">
      <div className="banner warn inline">
        <Icon name="alert" /> Your edits and a co-author's edits changed the same lines. For each file, keep your version, keep theirs, or open it and combine
        both by hand.
      </div>
      {st.conflicts.length > 0 ? (
        <div className="conflict-list">
          {st.conflicts.map((f) => (
            <div key={f} className="conflict-row">
              <span className="mono">{f}</span>
              <button className="small" onClick={() => resolve(f, 'ours')} disabled={!!busy}>
                Keep mine
              </button>
              <button className="small" onClick={() => resolve(f, 'theirs')} disabled={!!busy}>
                Keep theirs
              </button>
              <button className="small" onClick={() => onOpenFile(f)}>
                Open it
              </button>
              <button
                className="small"
                onClick={() => resolve(f, 'edited')}
                disabled={!!busy}
                title="Use the file as it is now. Remove the <<<<<<< ======= >>>>>>> markers first."
              >
                Mark fixed
              </button>
            </div>
          ))}
          <p className="muted small">
            When you edit by hand, the file shows both versions between <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> and <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt;</code>{' '}
            markers. Keep what you want, delete the markers, then press "Mark fixed".
          </p>
        </div>
      ) : (
        <p>All files are resolved.</p>
      )}
      <div className="row end">
        <button
          className="ghost"
          onClick={async () => {
            const ok = await askFirst({
              title: 'Cancel the merge?',
              body: 'Your files go back to how they were before the sync. Your commit stays, so you can sync again later.',
              action: 'Cancel the merge',
            });
            if (ok) void run('abort', () => post(`/api/projects/${projectId}/sync/abort`));
          }}
          disabled={!!busy}
        >
          Cancel the merge
        </button>
        <button
          className="primary"
          disabled={!!busy || st.conflicts.length > 0}
          onClick={() =>
            run('finish', async () => {
              const r = await post<SyncSummary>(`/api/projects/${projectId}/sync/finish`);
              onDone(r);
              toast(r.message, 'success');
            })
          }
        >
          {busy === 'finish' && <Spinner />} Finish the merge and push
        </button>
      </div>
    </div>
  );
}
