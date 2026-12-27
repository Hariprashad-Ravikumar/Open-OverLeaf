import { useEffect, useMemo, useRef, useState } from 'react';
import { api, get, post, del, timeAgo } from '../api';
import { Link, navigate } from '../router';
import { Icon, Logo, Menu, Modal, Spinner, toast, toastError, useTheme } from '../components/ui';
import type { Session } from '../main';

interface ProjectRow {
  id: string;
  name: string;
  role: 'owner' | 'editor' | 'viewer';
  owner: string;
  updatedAt: number;
  trashed: boolean;
  remote: string | null;
  online: number;
}

interface Template {
  id: string;
  name: string;
  description: string;
}

type Filter = 'all' | 'mine' | 'shared' | 'trash';

export function AppHeader({ session }: { session: Session }) {
  const [theme, toggleTheme] = useTheme();
  const user = session.user!;
  return (
    <header className="app-header">
      <Link to="/" className="brand">
        <Logo size={26} />
        <span>Open-OverLeaf</span>
      </Link>
      <div className="spacer" />
      <button className="icon-btn" onClick={toggleTheme} title={theme === 'dark' ? 'Light theme' : 'Dark theme'} aria-label="Toggle theme">
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>
      <Menu
        align="right"
        trigger={(open) => (
          <button className="ghost" onClick={open}>
            <Icon name="user" /> {user.name}
          </button>
        )}
      >
        {(close) => (
          <>
            <button
              onClick={() => {
                close();
                navigate('/account');
              }}
            >
              <Icon name="settings" /> Account and GitHub
            </button>
            {!session.status.singleUser && (
              <button
                onClick={async () => {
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

export function Dashboard({ session }: { session: Session }) {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<null | 'new' | 'template' | 'zip' | 'git'>(null);
  const zipInput = useRef<HTMLInputElement>(null);

  const load = () => get<ProjectRow[]>('/api/projects').then(setProjects).catch(toastError);
  useEffect(() => {
    load();
    document.title = 'Projects · Open-OverLeaf';
  }, []);

  const shown = useMemo(() => {
    if (!projects) return [];
    const q = query.trim().toLowerCase();
    return projects.filter((p) => {
      if (filter === 'trash' ? !p.trashed : p.trashed) return false;
      if (filter === 'mine' && p.role !== 'owner') return false;
      if (filter === 'shared' && p.role === 'owner') return false;
      return !q || p.name.toLowerCase().includes(q) || p.owner.toLowerCase().includes(q);
    });
  }, [projects, filter, query]);

  const uploadZip = async (file: File) => {
    try {
      toast(`Uploading ${file.name}...`);
      const name = file.name.replace(/\.zip$/i, '');
      const { id } = await api<{ id: string }>('POST', `/api/projects/import-zip?name=${encodeURIComponent(name)}`, file, { raw: true });
      navigate(`/project/${id}`);
    } catch (e) {
      toastError(e);
    }
  };

  const tex = session.status.tex;

  return (
    <div className="page">
      <AppHeader session={session} />
      {!tex.latexmk && (
        <div className="banner warn">
          <Icon name="alert" /> TeX was not found on this server, so documents will not compile. Install TeX Live with latexmk, or run Open-OverLeaf with the
          Docker image.
        </div>
      )}
      <main className="dashboard">
        <aside className="dash-side">
          <Menu
            trigger={(open) => (
              <button className="primary big wide" onClick={open}>
                <Icon name="plus" /> New project
              </button>
            )}
          >
            {(close) => (
              <>
                <button onClick={() => (close(), setDialog('new'))}>Blank project</button>
                <button onClick={() => (close(), setDialog('template'))}>From a template</button>
                <button onClick={() => (close(), zipInput.current?.click())}>
                  <Icon name="upload" /> Upload a .zip
                </button>
                <button onClick={() => (close(), setDialog('git'))}>
                  <Icon name="github" /> Import from GitHub
                </button>
              </>
            )}
          </Menu>
          <input
            ref={zipInput}
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadZip(f);
              e.target.value = '';
            }}
          />
          <nav className="dash-filters">
            {(
              [
                ['all', 'All projects'],
                ['mine', 'Your projects'],
                ['shared', 'Shared with you'],
                ['trash', 'Trash'],
              ] as [Filter, string][]
            ).map(([k, label]) => (
              <button key={k} className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>
                {label}
              </button>
            ))}
          </nav>
          <div className="dash-hint">
            <Icon name="github" size={14} /> Link any project to a GitHub repository from its <b>GitHub</b> button to write with co-authors who use their own
            Open-OverLeaf, or plain git.
          </div>
        </aside>
        <section className="dash-main">
          <div className="dash-top">
            <h1>{{ all: 'All projects', mine: 'Your projects', shared: 'Shared with you', trash: 'Trash' }[filter]}</h1>
            <div className="search">
              <Icon name="search" />
              <input placeholder="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search projects" />
            </div>
          </div>
          {!projects ? (
            <div className="empty">
              <Spinner />
            </div>
          ) : shown.length === 0 ? (
            <div className="empty">
              {filter === 'trash' ? 'Nothing in the trash.' : projects.length === 0 ? 'No projects yet. Create one to start writing.' : 'No projects match.'}
            </div>
          ) : (
            <table className="project-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Owner</th>
                  <th>Last edited</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <Link to={`/project/${p.id}`} className="project-name">
                        {p.name}
                      </Link>
                      {p.remote && (
                        <span className="tag" title={p.remote}>
                          <Icon name="github" size={12} /> synced
                        </span>
                      )}
                      {p.online > 0 && <span className="tag live">{p.online} online</span>}
                    </td>
                    <td className="muted">{p.role === 'owner' ? 'You' : p.owner}</td>
                    <td className="muted">{timeAgo(p.updatedAt)}</td>
                    <td className="row-actions">
                      <ProjectActions p={p} reload={load} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </main>
      {dialog === 'new' && <NewProjectDialog template="blank" onClose={() => setDialog(null)} />}
      {dialog === 'template' && <TemplateDialog onClose={() => setDialog(null)} />}
      {dialog === 'git' && <ImportGitDialog session={session} onClose={() => setDialog(null)} />}
    </div>
  );
}

function ProjectActions({ p, reload }: { p: ProjectRow; reload: () => void }) {
  const act = async (fn: () => Promise<unknown>, msg?: string) => {
    try {
      await fn();
      if (msg) toast(msg, 'success');
      reload();
    } catch (e) {
      toastError(e);
    }
  };
  if (p.trashed)
    return (
      <>
        <button className="icon-btn" title="Restore" onClick={() => act(() => post(`/api/projects/${p.id}/trash`, { trashed: false }), 'Restored')}>
          <Icon name="restore" />
        </button>
        {p.role === 'owner' && (
          <button
            className="icon-btn danger"
            title="Delete forever"
            onClick={() =>
              confirm(`Delete "${p.name}" forever? This removes its files and history from this server. A linked GitHub repository is not touched.`) &&
              act(() => del(`/api/projects/${p.id}`), 'Deleted')
            }
          >
            <Icon name="trash" />
          </button>
        )}
      </>
    );
  return (
    <>
      <button className="icon-btn" title="Make a copy" onClick={() => act(() => post(`/api/projects/${p.id}/copy`, { name: `${p.name} (copy)` }), 'Copied')}>
        <Icon name="copy" />
      </button>
      <a className="icon-btn" title="Download source as .zip" href={`/api/projects/${p.id}/download.zip`}>
        <Icon name="download" />
      </a>
      <button
        className="icon-btn"
        title={p.role === 'owner' ? 'Move to trash' : 'Leave project'}
        onClick={() =>
          (p.role === 'owner' || confirm(`Leave "${p.name}"? The owner can invite you again.`)) &&
          act(() => post(`/api/projects/${p.id}/trash`, { trashed: true }))
        }
      >
        <Icon name="trash" />
      </button>
    </>
  );
}

function NewProjectDialog({ template, onClose, title = 'New project' }: { template: string; onClose: () => void; title?: string }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const { id } = await post<{ id: string }>('/api/projects', { name: name || 'Untitled', template });
      navigate(`/project/${id}`);
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={create} disabled={busy}>
            Create
          </button>
        </>
      }
    >
      <label>
        Project name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="My paper" onKeyDown={(e) => e.key === 'Enter' && create()} />
      </label>
    </Modal>
  );
}

function TemplateDialog({ onClose }: { onClose: () => void }) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [chosen, setChosen] = useState<Template | null>(null);
  useEffect(() => {
    get<Template[]>('/api/templates').then(setTemplates).catch(toastError);
  }, []);
  if (chosen) return <NewProjectDialog template={chosen.id} title={`New project: ${chosen.name}`} onClose={onClose} />;
  return (
    <Modal title="Start from a template" onClose={onClose} wide>
      <div className="template-grid">
        {templates.map((t) => (
          <button key={t.id} className="template-card" onClick={() => setChosen(t)}>
            <span className="template-thumb" data-template={t.id}>
              <Icon name="file" size={28} />
            </span>
            <strong>{t.name}</strong>
            <span className="muted">{t.description}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function ImportGitDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [repos, setRepos] = useState<{ fullName: string; private: boolean; updatedAt: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (session.user?.hasGithubToken)
      get('/api/github/repos')
        .then(setRepos)
        .catch(() => setRepos([]));
  }, []);
  const go = async () => {
    setBusy(true);
    try {
      const { id } = await post<{ id: string }>('/api/projects/import-git', { url, branch: branch || undefined });
      navigate(`/project/${id}`);
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Import from GitHub"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={go} disabled={busy || !url.trim()}>
            {busy ? <Spinner /> : <Icon name="download" />} Import
          </button>
        </>
      }
    >
      <p className="muted">The new project stays linked to the repository, so you can pull your co-authors' changes and push yours.</p>
      <label>
        Repository
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="owner/repo, or any git URL" />
      </label>
      <label>
        Branch <span className="muted">(leave empty for the default branch)</span>
        <input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" />
      </label>
      {!session.user?.hasGithubToken && (
        <p className="note">
          Public repositories work as they are. For private ones, add a GitHub token in <Link to="/account">your account settings</Link>.
        </p>
      )}
      {repos && repos.length > 0 && (
        <div className="repo-list">
          <div className="muted small">Your repositories</div>
          {repos.slice(0, 50).map((r) => (
            <button key={r.fullName} className={url === r.fullName ? 'active' : ''} onClick={() => setUrl(r.fullName)}>
              <Icon name="github" size={13} /> {r.fullName} {r.private && <span className="tag">private</span>}
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
