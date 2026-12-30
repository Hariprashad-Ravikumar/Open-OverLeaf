import { useEffect, useMemo, useRef, useState } from 'react';
import { api, get, post, del, timeAgo } from '../api';
import { useFile, useHere } from '../live';
import { Link, navigate } from '../router';
import { askFirst, askText, Avatar, Icon, Logo, Menu, Modal, Spinner, toast, toastError, useTheme } from '../components/ui';
import { WaitingList } from '../components/WaitingList';
import { usePersisted } from '../editor/hooks';
import { chosen, filesOf, isMany, type Dropped } from '../move/drop';
import { MoveIn, MoveStrip, useArrivals } from '../move/MoveIn';
import type { Session } from '../main';

interface ProjectRow {
  id: string;
  name: string;
  role: 'owner' | 'editor' | 'reviewer' | 'viewer';
  owner: string;
  updatedAt: number;
  createdAt: number;
  trashed: boolean;
  /** Out of the main list, for this person only. */
  archived?: boolean;
  remote: string | null;
  online: number;
  /** When the picture of the first page was made, or null without one. */
  thumb: number | null;
  tags: string[];
}

interface Template {
  id: string;
  name: string;
  description: string;
}

type Filter = 'all' | 'mine' | 'shared' | 'archived' | 'trash';
type Sort = 'edited' | 'name' | 'created';

const FILTERS: [Filter, string, string][] = [
  ['all', 'All projects', 'files'],
  ['mine', 'Your projects', 'user'],
  ['shared', 'Shared with you', 'share'],
  ['archived', 'Archived', 'box'],
  ['trash', 'Trash', 'trash'],
];

/** The same tag has the same color everywhere. */
const tagHue = (tag: string) => [...tag].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const TagChip = ({ tag }: { tag: string }) => (
  <span className="tag-chip" style={{ '--h': tagHue(tag) } as React.CSSProperties}>
    {tag}
  </span>
);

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
      <button className="icon-btn" onClick={toggleTheme} title={theme === 'dark' ? 'Light theme' : 'Dark theme'} aria-label="Switch theme">
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
      </button>
      <Menu
        align="right"
        trigger={(open, isOpen) => (
          <button className={`ghost user-btn ${isOpen ? 'on' : ''}`} onClick={open} aria-haspopup="menu" aria-expanded={isOpen}>
            <Avatar name={user.name} color="var(--accent)" size={24} /> <span className="phone-hide">{user.name}</span>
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
                  if (!ok) return;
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

export function sortProjects<T extends { name: string; updatedAt: number; createdAt: number }>(list: T[], by: Sort): T[] {
  return [...list].sort((a, b) =>
    by === 'name'
      ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
      : by === 'created'
        ? b.createdAt - a.createdAt
        : b.updatedAt - a.updatedAt,
  );
}

export function Dashboard({ session }: { session: Session }) {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [tag, setTag] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = usePersisted<Sort>('ool.sort', 'edited');
  const [layout, setLayout] = usePersisted<'grid' | 'list'>('ool.layout', 'grid');
  const [dialog, setDialog] = useState<null | 'new' | 'template' | 'git'>(null);
  const [dropping, setDropping] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  /** The window for moving projects over, with what was dropped on the page. */
  const [moveIn, setMoveIn] = useState<{ start: Dropped | null } | null>(null);
  const pandoc = !!session.status.tex.pandoc;

  const load = () => get<ProjectRow[]>('/api/projects').then(setProjects).catch(toastError);
  useEffect(() => {
    void load();
    document.title = 'Projects · Open-OverLeaf';
  }, []);
  useArrivals(load);

  const live = useMemo(() => (projects ?? []).filter((p) => !p.trashed && !p.archived), [projects]);
  const inFilter = (p: ProjectRow, f: Filter) =>
    f === 'trash' || p.trashed
      ? f === 'trash' && p.trashed
      : f === 'archived' || p.archived
        ? f === 'archived' && !!p.archived
        : f === 'all' || (f === 'mine') === (p.role === 'owner');
  const tags = useMemo(() => {
    const n = new Map<string, number>();
    for (const p of live) for (const t of p.tags ?? []) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n].sort((a, b) => a[0].localeCompare(b[0]));
  }, [live]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sortProjects(
      (projects ?? []).filter(
        (p) =>
          inFilter(p, filter) &&
          (!tag || p.tags?.includes(tag)) &&
          (!q || p.name.toLowerCase().includes(q) || p.owner.toLowerCase().includes(q) || p.tags?.some((t) => t.toLowerCase().includes(q))),
      ),
      sort,
    );
  }, [projects, filter, tag, query, sort]);

  const uploadZip = async (file: File) => {
    const zip = /\.zip$/i.test(file.name);
    if (!zip && !(pandoc && /\.(docx|odt|md|markdown)$/i.test(file.name)))
      return toast(
        `Zip the folder with your .tex files and drop the .zip here.${pandoc ? ' Word, OpenDocument and Markdown files work as they are.' : ''}`,
        'error',
        7000,
      );
    setUploading(file.name);
    try {
      const url = zip ? `import-zip?name=${encodeURIComponent(file.name.replace(/\.zip$/i, ''))}` : `import-document?name=${encodeURIComponent(file.name)}`;
      const { id, count } = await api<{ id: string | null; count?: number }>('POST', `/api/projects/${url}`, file, { raw: true });
      if (id) return navigate(`/project/${id}`);
      setUploading(null);
      toast(`Brought back ${count} project${count === 1 ? '' : 's'}`, 'success');
      load();
    } catch (e) {
      toastError(e);
      setUploading(null);
    }
  };
  const bring = async (d: Dropped, first?: File) => {
    if (first && !(await isMany(d))) void uploadZip(first);
    else if (d.files.length || d.refused.length) setMoveIn({ start: d });
  };
  // Files dropped anywhere on the page start an import. Enter and leave fire for every element passed, so they are counted.
  const depth = useRef(0);
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

  const starts: { icon: string; name: string; note: string; run: () => void }[] = [
    { icon: 'files', name: 'Move from Overleaf', note: 'All your projects, in one file', run: () => setMoveIn({ start: null }) },
    { icon: 'file', name: 'Blank project', note: 'One empty document', run: () => setDialog('new') },
    { icon: 'grid', name: 'From a template', note: 'Article, thesis, slides, letter and more', run: () => setDialog('template') },
    {
      icon: 'upload',
      name: pandoc ? 'Upload a .zip or Word file' : 'Upload a .zip',
      note: 'One project with its .tex files',
      run: () => zipInput.current?.click(),
    },
    ...(__BROWSER_EDITION__ ? [] : [{ icon: 'github', name: 'Import from GitHub', note: 'Stays linked to the repository', run: () => setDialog('git') }]),
  ];

  const editTags = async (p: ProjectRow) => {
    const text = await askText({
      title: `Tags for ${p.name}`,
      body: 'Separate tags with commas. Only you see them.',
      label: 'Tags',
      value: (p.tags ?? []).join(', '),
      placeholder: 'thesis, 2027, with Ana',
      action: 'Save',
    });
    if (text === null) return;
    await api('PUT', `/api/projects/${p.id}/tags`, { tags: text.split(',') }).catch(toastError);
    void load();
  };

  const open = (p: ProjectRow) => <ProjectMenu p={p} reload={load} onTags={() => editTags(p)} />;
  const meta = (p: ProjectRow) => (
    <>
      {p.remote && (
        <span className="synced" title={`Synced with ${p.remote}`}>
          <Icon name="github" size={13} title="Synced with GitHub" />
        </span>
      )}
      {p.online > 0 && <span className="tag live">{p.online} online</span>}
    </>
  );

  return (
    <div
      className="page"
      onDragEnter={(e) => hasFiles(e) && ++depth.current === 1 && setDropping(true)}
      onDragLeave={(e) => hasFiles(e) && --depth.current <= 0 && ((depth.current = 0), setDropping(false))}
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setDropping(false);
        const first = e.dataTransfer.files[0];
        void filesOf(e.dataTransfer).then((d) => bring(d, first), toastError);
      }}
    >
      <AppHeader session={session} />
      {!session.status.tex.latexmk && (
        <div className="banner warn">
          <Icon name="alert" /> TeX was not found on this server, so documents will not compile. Install TeX Live with latexmk, or run Open-OverLeaf with the
          Docker image.
        </div>
      )}
      {__BROWSER_EDITION__ && <Kept some={!!projects?.length} />}
      {!moveIn && <MoveStrip onOpen={() => setMoveIn({ start: null })} />}
      <main className="dashboard">
        <aside className="dash-side">
          <Menu
            trigger={(openMenu, isOpen) => (
              <button className="primary big wide" onClick={openMenu} aria-haspopup="menu" aria-expanded={isOpen}>
                <Icon name="plus" /> New project
              </button>
            )}
          >
            {(close) =>
              starts.map((s) => (
                <button key={s.name} onClick={() => (close(), s.run())}>
                  <Icon name={s.icon} /> {s.name}
                </button>
              ))
            }
          </Menu>
          <input
            ref={zipInput}
            type="file"
            accept={`.zip,application/zip${pandoc ? ',.docx,.odt,.md,.markdown' : ''}`}
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.[0]) void bring(chosen([...e.target.files]), e.target.files[0]);
              e.target.value = '';
            }}
          />
          <nav className="dash-filters" aria-label="Projects">
            {(__BROWSER_EDITION__ ? FILTERS.filter(([k]) => k !== 'mine' && k !== 'shared') : FILTERS).map(([k, label, icon]) => (
              <button
                key={k}
                className={filter === k && !tag ? 'active' : ''}
                aria-current={filter === k && !tag ? 'page' : undefined}
                onClick={() => (setFilter(k), setTag(null))}
              >
                <Icon name={icon} /> <span>{label}</span>
                {projects && <span className="n">{projects.filter((p) => inFilter(p, k)).length || ''}</span>}
              </button>
            ))}
          </nav>
          {tags.length > 0 && (
            <nav className="dash-filters dash-tags" aria-label="Tags">
              <div className="dash-label">Tags</div>
              {tags.map(([t, n]) => (
                <button
                  key={t}
                  className={tag === t ? 'active' : ''}
                  aria-current={tag === t ? 'page' : undefined}
                  onClick={() => (setFilter('all'), setTag(tag === t ? null : t))}
                >
                  <i className="tag-dot" style={{ '--h': tagHue(t) } as React.CSSProperties} /> <span>{t}</span>
                  <span className="n">{n}</span>
                </button>
              ))}
            </nav>
          )}
        </aside>
        <section className="dash-main">
          {!__BROWSER_EDITION__ && <WaitingList quiet onAnswered={load} />}
          <div className="dash-top">
            <h1>{tag ?? FILTERS.find((f) => f[0] === filter)![1]}</h1>
            {(projects?.length ?? 0) > 0 && (
              <>
                <div className="search">
                  <Icon name="search" />
                  <input placeholder="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search projects" />
                </div>
                <select className="sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort by">
                  <option value="edited">Last edited</option>
                  <option value="name">Name</option>
                  <option value="created">Date created</option>
                </select>
                <div className="seg small" role="group" aria-label="Layout">
                  <button
                    className={layout === 'grid' ? 'active' : ''}
                    aria-pressed={layout === 'grid'}
                    onClick={() => setLayout('grid')}
                    title="Cards"
                    aria-label="Cards"
                  >
                    <Icon name="grid" size={15} />
                  </button>
                  <button
                    className={layout === 'list' ? 'active' : ''}
                    aria-pressed={layout === 'list'}
                    onClick={() => setLayout('list')}
                    title="List"
                    aria-label="List"
                  >
                    <Icon name="rows" size={15} />
                  </button>
                </div>
              </>
            )}
          </div>
          {!projects ? (
            <div className="project-grid" aria-label="Loading projects">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="project-card">
                  <div className="project-thumb skeleton" />
                  <div className="project-info">
                    <span className="skeleton" style={{ height: 14, width: '70%' }} />
                  </div>
                </div>
              ))}
            </div>
          ) : projects.length === 0 ? (
            <div className="welcome">
              <h2>Start your first project</h2>
              <p className="muted">Or drop a .zip of LaTeX files anywhere on this page.</p>
              <div className="starts">
                {starts.map((s) => (
                  <button key={s.name} onClick={s.run}>
                    <Icon name={s.icon} size={22} />
                    <b>{s.name}</b>
                    <span className="muted small">{s.note}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : shown.length === 0 ? (
            <div className="empty">
              <Icon name={filter === 'trash' ? 'trash' : query ? 'search' : 'files'} size={34} />
              <b>{filter === 'trash' && !query ? 'The trash is empty' : query ? `Nothing matches “${query}”` : 'No projects here yet'}</b>
              {filter === 'archived' && !query && <p>Archive a project from its menu to take it out of your main list. Nobody else notices.</p>}
              {filter === 'shared' && !query && <p>When someone shares a project with you on this server, it shows up here.</p>}
              {query && <button onClick={() => setQuery('')}>Clear the search</button>}
            </div>
          ) : layout === 'grid' ? (
            <div className="project-grid">
              {shown.map((p) => (
                <article key={p.id} className="project-card">
                  <Thumb p={p} />
                  <div className="project-info">
                    <Link to={`/project/${p.id}`} className="project-name" title={p.name}>
                      {p.name}
                    </Link>
                    {open(p)}
                    <div className="project-meta">
                      {p.role === 'owner' ? '' : `${p.owner}, `}
                      {timeAgo(p.updatedAt)}
                      {meta(p)}
                    </div>
                    {p.tags?.length > 0 && (
                      <div className="project-tags">
                        {p.tags.map((t) => (
                          <TagChip key={t} tag={t} />
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <table className="project-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="phone-hide">Owner</th>
                  <th>Last edited</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div className="name-cell">
                        <Link to={`/project/${p.id}`} className="project-name">
                          {p.name}
                        </Link>
                        {meta(p)}
                        {p.tags?.map((t) => (
                          <TagChip key={t} tag={t} />
                        ))}
                      </div>
                    </td>
                    <td className="muted phone-hide">{p.role === 'owner' ? 'You' : p.owner}</td>
                    <td className="muted">{timeAgo(p.updatedAt)}</td>
                    <td className="row-actions">{open(p)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </main>
      {(dropping || uploading) && (
        <div className="drop-cover" role="status">
          <div>
            {uploading ? <Spinner size={26} /> : <Icon name="upload" size={34} />}
            <b>{uploading ? `Importing ${uploading}` : 'Drop the file to import it'}</b>
          </div>
        </div>
      )}
      {moveIn && <MoveIn start={moveIn.start} onClose={() => (setMoveIn(null), load())} />}
      {dialog === 'new' && <NewProjectDialog template="blank" onClose={() => setDialog(null)} />}
      {dialog === 'template' && <TemplateDialog onClose={() => setDialog(null)} />}
      {dialog === 'git' && <ImportGitDialog session={session} onClose={() => setDialog(null)} />}
    </div>
  );
}

/** Where the projects of the edition without a server are, said once until it is read. */
function Kept({ some }: { some: boolean }) {
  const { keeps, problem } = useHere();
  const [read, setRead] = usePersisted('ool.kept', false);
  if (problem || !keeps)
    return (
      <div className="banner warn" role="alert">
        <Icon name="alert" /> {problem ?? 'This browser refuses to keep anything for this site. Projects are gone when you close the tab.'}
      </div>
    );
  if (read || !some) return null;
  return (
    <div className="banner info">
      <Icon name="info" /> Your projects are kept in this browser and nowhere else. Back up what you can't lose.
      <button className="small" onClick={() => (setRead(true), navigate('/account'))}>
        Back up
      </button>
      <button className="small ghost" onClick={() => setRead(true)}>
        Got it
      </button>
    </div>
  );
}

/** The top of the first page, or a plain sheet until the project has been opened with this version. */
function Thumb({ p }: { p: ProjectRow }) {
  const [broken, setBroken] = useState(false);
  const src = useFile(p.thumb ? `/api/projects/${p.id}/thumb?t=${p.thumb}` : null);
  return (
    <Link to={`/project/${p.id}`} className="project-thumb">
      <span className="visually-hidden">Open {p.name}</span>
      {src && !broken ? (
        <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} />
      ) : (
        <span className="sheet" aria-hidden>
          <i style={{ width: '56%' }} />
          <i style={{ width: '34%' }} />
          <i />
          <i />
          <i style={{ width: '88%' }} />
          <i />
          <i style={{ width: '62%' }} />
        </span>
      )}
    </Link>
  );
}

function ProjectMenu({ p, reload, onTags }: { p: ProjectRow; reload: () => void; onTags: () => void }) {
  const act = async (fn: () => Promise<unknown>, msg?: string, undo?: () => Promise<unknown>) => {
    try {
      await fn();
      if (msg) toast(msg, 'success', undo ? 7000 : 3500, undo && { label: 'Undo', run: () => void act(undo) });
      reload();
    } catch (e) {
      toastError(e);
    }
  };
  const archive = (archived: boolean) => () => api('PUT', `/api/projects/${p.id}/archive`, { archived });
  const trash = (trashed: boolean) => () => post(`/api/projects/${p.id}/trash`, { trashed });
  return (
    <Menu
      align="right"
      trigger={(open, isOpen) => (
        <button className={`icon-btn ${isOpen ? 'on' : ''}`} onClick={open} aria-label={`Actions for ${p.name}`} aria-haspopup="menu" aria-expanded={isOpen}>
          <Icon name="more" />
        </button>
      )}
    >
      {(close) =>
        p.trashed ? (
          <>
            <button onClick={() => (close(), act(trash(false), 'Restored'))}>
              <Icon name="restore" /> Restore
            </button>
            {p.role === 'owner' && (
              <button
                className="danger"
                onClick={async () => {
                  close();
                  const ok = await askFirst({
                    title: `Delete ${p.name} forever?`,
                    body: `Its files and history cannot be brought back.${__BROWSER_EDITION__ ? '' : ' A linked GitHub repository is not touched.'}`,
                    action: 'Delete forever',
                    danger: true,
                  });
                  if (ok) void act(() => del(`/api/projects/${p.id}`), 'Deleted');
                }}
              >
                <Icon name="trash" /> Delete forever
              </button>
            )}
          </>
        ) : (
          <>
            <button onClick={() => (close(), onTags())}>
              <Icon name="tag" /> Tags
            </button>
            <button
              onClick={() => (
                close(),
                act(archive(!p.archived), p.archived ? 'Back in your projects' : 'Archived for you', p.archived ? undefined : archive(false))
              )}
            >
              <Icon name={p.archived ? 'restore' : 'box'} /> {p.archived ? 'Take out of the archive' : 'Archive'}
            </button>
            {p.role !== 'viewer' && p.role !== 'reviewer' && (
              <button
                onClick={async () => {
                  close();
                  const name = (await askText({ title: 'Rename the project', label: 'Name', value: p.name, action: 'Rename' }))?.trim();
                  if (name && name !== p.name) void act(() => api('PATCH', `/api/projects/${p.id}`, { name }));
                }}
              >
                <Icon name="edit" /> Rename
              </button>
            )}
            <button onClick={() => (close(), act(() => post(`/api/projects/${p.id}/copy`, { name: `${p.name} (copy)` }), 'Copy made'))}>
              <Icon name="copy" /> Make a copy
            </button>
            <a href={`/api/projects/${p.id}/download.zip`} onClick={close}>
              <Icon name="download" /> Download source (.zip)
            </a>
            <hr />
            {p.role === 'owner' ? (
              <button className="danger" onClick={() => (close(), act(trash(true), 'Moved to the trash', trash(false)))}>
                <Icon name="trash" /> Move to trash
              </button>
            ) : (
              <button
                className="danger"
                onClick={async () => {
                  close();
                  if (await askFirst({ title: `Leave ${p.name}?`, body: 'The owner can invite you again.', action: 'Leave', danger: true }))
                    void act(trash(true));
                }}
              >
                <Icon name="logout" /> Leave
              </button>
            )}
          </>
        )
      }
    </Menu>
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
      {!templates.length && (
        <div className="center-pad">
          <Spinner />
        </div>
      )}
      <div className="template-grid">
        {templates.map((t) => (
          <button key={t.id} className="template-card" onClick={() => setChosen(t)}>
            <span className="template-thumb">
              <img
                src={`${import.meta.env.BASE_URL}templates/${t.id}.webp`}
                alt=""
                loading="lazy"
                onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
              />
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
