import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DeskPaper } from '../../../shared/desk';
import { api, get, post } from '../api';
import { Icon, isMac, keys, Menu, Spinner, toast, toastError } from '../components/ui';
import { WaitingList } from '../components/WaitingList';
import { useKeptFocus } from '../components/focus';
import { usePersisted } from '../editor/hooks';
import type { Session } from '../main';
import { chosen, filesOf, isMany, type Dropped } from '../move/drop';
import { MoveIn, MoveStrip, useArrivals } from '../move/MoveIn';
import { navigate } from '../router';
import { DesktopLines } from './DesktopLines';
import { AppHeader } from './AppHeader';
import { inFilter, lastOpen, pick, search, sortPapers, tagsOf, type Filter, type Selection, type Sort } from './desk';
import { FirstDesk, type Start } from './FirstDesk';
import { Kept } from './Kept';
import { LastPaper } from './LastPaper';
import { ImportGit, NewPaper, Templates } from './NewPaper';
import { Papers } from './Papers';
import { PickBar } from './PickBar';
import { drawMissing } from './pictures';

const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['mine', 'Yours'],
  ['shared', 'Shared with you'],
  ['archived', 'Archived'],
  ['trash', 'Trash'],
];
const ELSEWHERE: [Filter, string][] = [
  ['all', 'all projects'],
  ['archived', 'the archive'],
  ['trash', 'the trash'],
];
const SORTS: [Sort, string][] = [
  ['edited', 'Last edited'],
  ['opened', 'Last opened'],
  ['name', 'Name'],
  ['words', 'Most words'],
  ['created', 'Newest'],
];
const NONE: Selection = { ids: new Set(), last: null };
const AGAIN = 60_000;

/** The list of papers, asked for again every minute and when the page comes back into view. */
function usePapers() {
  const [papers, setPapers] = useState<DeskPaper[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      get<DeskPaper[]>('/api/projects').then(
        (p) => (setPapers(p), setError(null)),
        (e: Error) => setError(e.message),
      ),
    [],
  );
  useEffect(() => {
    const look = () => document.visibilityState === 'visible' && void load();
    void load();
    const timer = setInterval(look, AGAIN);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [load]);
  return { papers, error, load };
}

export function Dashboard({ session }: { session: Session }) {
  const { papers, error, load } = usePapers();
  const [filter, setFilter] = useState<Filter>('all');
  const [tag, setTag] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = usePersisted<Sort>('ool.sort', 'edited');
  const [layout, setLayout] = usePersisted<'grid' | 'list'>('ool.layout', 'grid');
  const [selection, setSelection] = useState<Selection>(NONE);
  const [dialog, setDialog] = useState<null | 'new' | 'template' | 'git'>(null);
  const [dropping, setDropping] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  /** The window for moving projects over, with what was dropped on the page. */
  const [moveIn, setMoveIn] = useState<{ start: Dropped | null } | null>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);
  const titles = () => [...(list.current?.querySelectorAll<HTMLElement>('.project-name') ?? [])];
  const heading = useRef<HTMLHeadingElement>(null);
  const pandoc = !!session.status.tex.pandoc;
  useKeptFocus(list, () => titles()[0] ?? heading.current, '.project-card, .project-row', '.project-name');

  useEffect(() => {
    document.title = 'Projects · Open-OverLeaf';
  }, []);
  useArrivals(load);
  useEffect(() => {
    if (papers) void drawMissing(papers, load);
  }, [papers]);

  const tags = useMemo(() => tagsOf(papers ?? []), [papers]);
  // The last paper with a tag may have lost it.
  const tagNow = tag !== null && tags.some(([t]) => t === tag) ? tag : null;
  const inView = useMemo(() => (papers ?? []).filter((p) => inFilter(p, filter) && (!tagNow || p.tags.includes(tagNow))), [papers, filter, tagNow]);
  const shown = useMemo(() => sortPapers(search(inView, query), sort), [inView, query, sort]);
  const picked = shown.filter((p) => selection.ids.has(p.id));
  const last = useMemo(() => lastOpen(papers ?? []), [papers]);
  /** Where else a search that finds nothing here would find something. */
  const elsewhere = shown.length
    ? []
    : ELSEWHERE.map(([f, where]) => ({
        f,
        where,
        count: search(
          (papers ?? []).filter((p) => inFilter(p, f)),
          query,
        ).length,
      })).filter((x) => query && x.count);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k' || document.querySelector('.modal')) return;
      e.preventDefault();
      searchBox.current?.focus();
      searchBox.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const show = (f: Filter, t: string | null = null) => (setFilter(f), setTag(t), setSelection(NONE));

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
      void load();
    } catch (e) {
      toastError(e);
      setUploading(null);
    }
  };
  const bring = async (d: Dropped, first?: File) => {
    if (first && !(await isMany(d))) void uploadZip(first);
    else if (d.files.length || d.refused.length) setMoveIn({ start: d });
  };
  const example = async () => {
    try {
      const { id } = await post<{ id: string }>('/api/projects', { name: 'Example paper', template: 'example' });
      navigate(`/project/${id}`);
    } catch (e) {
      toastError(e);
    }
  };
  // Files dropped anywhere on the page start an import. Enter and leave fire for every element passed, so they are counted.
  const depth = useRef(0);
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

  const starts: Start[] = [
    { icon: 'file', name: 'Empty project', note: 'One file with nothing in it yet', run: () => setDialog('new') },
    { icon: 'grid', name: 'Start from a template', note: 'Articles, theses, slides, a poster, homework and more', run: () => setDialog('template') },
    {
      icon: 'upload',
      name: pandoc ? 'Upload a .zip or Word file' : 'Upload a .zip',
      note: 'One project with its files',
      run: () => zipInput.current?.click(),
    },
    ...(__BROWSER_EDITION__
      ? []
      : [{ icon: 'git', name: 'Import from git', note: 'GitHub, GitLab, Codeberg or any git address', run: () => setDialog('git') }]),
    { icon: 'book', name: 'Start with an example', note: 'Two pages that show how suggestions and comments work', run: () => void example() },
  ];
  // The same order as on the first page, which has a place of its own for moving.
  const menu: Start[] = [starts[0], { icon: 'files', name: 'Move from Overleaf', note: '', run: () => setMoveIn({ start: null }) }, ...starts.slice(1)];

  const word = (key: string, label: string, count: number | undefined, on: boolean, run: () => void) => (
    <button key={key} className={on ? 'active' : ''} aria-current={on ? 'page' : undefined} onClick={run}>
      {label}
      {!!count && <span className="n">{count}</span>}
    </button>
  );

  return (
    <div
      className={`page desk ${dropping ? 'dropping' : ''}`}
      onDragEnter={(e) => hasFiles(e) && ++depth.current === 1 && setDropping(true)}
      onDragLeave={(e) => hasFiles(e) && --depth.current <= 0 && ((depth.current = 0), setDropping(false))}
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        // The drop area of the first page or of the window for moving in may have taken it.
        const taken = e.defaultPrevented;
        e.preventDefault();
        depth.current = 0;
        setDropping(false);
        if (taken) return;
        const first = e.dataTransfer.files[0];
        void filesOf(e.dataTransfer).then((d) => bring(d, first), toastError);
      }}
    >
      <AppHeader session={session}>
        <div className="desk-search">
          {!!papers?.length && (
            <div className="search">
              <Icon name="search" />
              <input
                ref={searchBox}
                type="search"
                placeholder="Search projects, people and tags"
                aria-label="Search projects"
                aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
                value={query}
                onChange={(e) => (setQuery(e.target.value), setSelection(NONE))}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setQuery('');
                  else if (e.key === 'ArrowDown') (e.preventDefault(), titles()[0]?.focus());
                  else if (e.key === 'Enter' && query.trim() && shown.length) navigate(`/project/${shown[0].id}`);
                }}
              />
              {!query && <kbd aria-hidden>{keys('Mod+K')}</kbd>}
            </div>
          )}
        </div>
        <Menu
          align="right"
          trigger={(openMenu, isOpen) => (
            // One thing in ink: going on with the last project, when there is one.
            <button className={`new-btn ${papers?.length === 0 || last ? '' : 'primary'}`} onClick={openMenu} aria-haspopup="menu" aria-expanded={isOpen}>
              <Icon name="plus" /> New
            </button>
          )}
        >
          {(close) =>
            menu.map((s) => (
              <button key={s.name} onClick={() => (close(), s.run())}>
                <Icon name={s.icon} /> {s.name}
              </button>
            ))
          }
        </Menu>
      </AppHeader>
      <input
        ref={zipInput}
        type="file"
        accept={`.zip,application/zip${pandoc ? ',.docx,.odt,.md,.markdown' : ''}`}
        multiple
        hidden
        aria-label="A .zip or a document to upload"
        onChange={(e) => {
          if (e.target.files?.[0]) void bring(chosen([...e.target.files]), e.target.files[0]);
          e.target.value = '';
        }}
      />
      {session.status.desktop && <DesktopLines status={session.status} />}
      {!session.status.desktop && !session.status.tex.latexmk && (
        <div className="banner warn">
          <Icon name="alert" /> TeX was not found on this server, so papers will not compile. Install TeX Live with latexmk, or run Open-OverLeaf with the
          Docker image.
        </div>
      )}
      {__BROWSER_EDITION__ && <Kept some={!!papers?.length} />}
      {!moveIn && <MoveStrip onOpen={() => setMoveIn({ start: null })} />}
      <main className="desk-main">
        {error && (
          <div className="banner error inline" role="alert">
            <Icon name="alert" />
            <span>
              {papers ? 'Could not refresh the list.' : 'Could not load your projects.'} {error}
            </span>
            <button className="small" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}
        {!papers ? (
          !error && <Loading />
        ) : papers.length === 0 ? (
          <>
            {!__BROWSER_EDITION__ && <WaitingList quiet onAnswered={load} />}
            <FirstDesk starts={starts} onDrop={(d) => setMoveIn({ start: d })} />
          </>
        ) : (
          <>
            <h1 className="visually-hidden" tabIndex={-1} ref={heading}>
              Projects
            </h1>
            {!query && (last || !__BROWSER_EDITION__) && (
              <div className="band">
                {last && <LastPaper p={last} />}
                {!__BROWSER_EDITION__ && <WaitingList quiet onAnswered={load} />}
              </div>
            )}
            <section
              className="papers"
              ref={list}
              aria-label={tagNow ? `Projects with the tag ${tagNow}` : 'All projects'}
              onKeyDown={(e) => {
                const at = titles().indexOf(document.activeElement as HTMLElement);
                if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && at >= 0) {
                  e.preventDefault();
                  if (e.key === 'ArrowUp' && at === 0) searchBox.current?.focus();
                  else titles()[at + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
                } else if (e.key === 'Escape' && picked.length && !e.defaultPrevented) setSelection(NONE);
                else if (e.key === 'a' && (e.ctrlKey || e.metaKey) && picked.length) {
                  e.preventDefault();
                  setSelection({ ids: new Set(shown.map((p) => p.id)), last: null });
                }
              }}
            >
              {picked.length > 0 ? (
                <PickBar
                  picked={picked}
                  filter={filter}
                  total={shown.length}
                  onAll={() => setSelection({ ids: new Set(shown.map((p) => p.id)), last: null })}
                  onClear={() => setSelection(NONE)}
                  reload={load}
                />
              ) : (
                <div className="desk-bar">
                  <nav className="dash-filters" aria-label="Projects">
                    {FILTERS.filter(([k]) => !__BROWSER_EDITION__ || (k !== 'mine' && k !== 'shared')).map(([k, label]) =>
                      word(k, label, papers.filter((p) => inFilter(p, k)).length, filter === k && !tagNow, () => show(k)),
                    )}
                    {tags.length > 0 && (
                      <span className="dash-tags" role="group" aria-label="Tags">
                        {tags.map(([t, count]) => word(t, t, count, tagNow === t, () => show('all', tagNow === t ? null : t)))}
                      </span>
                    )}
                  </nav>
                  {/* The list sorts from its headings. */}
                  {layout === 'grid' && (
                    <select className="sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort by">
                      {SORTS.map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  )}
                  <div className="seg small" role="group" aria-label="Layout">
                    {(
                      [
                        ['grid', 'Pages', 'grid'],
                        ['list', 'List', 'rows'],
                      ] as const
                    ).map(([k, label, icon]) => (
                      <button
                        key={k}
                        className={layout === k ? 'active' : ''}
                        aria-pressed={layout === k}
                        onClick={() => setLayout(k)}
                        title={label}
                        aria-label={label}
                      >
                        <Icon name={icon} size={15} />
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <p className="visually-hidden" role="status">
                {query ? `${shown.length} found` : ''}
              </p>
              {shown.length > 0 ? (
                <Papers
                  papers={shown}
                  layout={layout}
                  sort={sort}
                  onSort={setSort}
                  selection={selection}
                  onPick={(id, range) =>
                    setSelection((s) =>
                      pick(
                        s,
                        shown.map((p) => p.id),
                        id,
                        range,
                      ),
                    )
                  }
                  reload={load}
                />
              ) : query ? (
                <div className="empty">
                  <b>Nothing here matches “{query}”</b>
                  {elsewhere.map(({ f, where, count }) => (
                    <button key={f} onClick={() => show(f)}>
                      Show {count} in {where}
                    </button>
                  ))}
                  <button onClick={() => (setQuery(''), searchBox.current?.focus())}>Clear the search</button>
                </div>
              ) : (
                <Nothing filter={filter} />
              )}
            </section>
          </>
        )}
      </main>
      {((dropping && !!papers?.length && !moveIn) || uploading) && (
        <div className="drop-cover" role="status">
          <div>
            {uploading ? <Spinner size={26} /> : <Icon name="upload" size={34} />}
            <b>{uploading ? `Uploading ${uploading}` : 'Drop the file to bring it in'}</b>
          </div>
        </div>
      )}
      {moveIn && <MoveIn start={moveIn.start} onClose={() => (setMoveIn(null), void load())} />}
      {dialog === 'new' && <NewPaper template="blank" onClose={() => setDialog(null)} />}
      {dialog === 'template' && <Templates onClose={() => setDialog(null)} />}
      {dialog === 'git' && <ImportGit onClose={() => setDialog(null)} />}
    </div>
  );
}

function Nothing({ filter }: { filter: Filter }) {
  const [title, text] = {
    all: ['No projects in your main list', 'They are all in the archive or the trash. New starts another one.'],
    mine: ['None of these projects is yours', 'New starts one of your own.'],
    shared: ['Nobody has shared a project with you yet', 'When someone on this server does, it shows up here.'],
    archived: ['The archive is empty', 'Archive a project from its menu to take it out of your main list. Nobody else notices.'],
    trash: ['The trash is empty', 'Projects you move to the trash stay here until you delete them.'],
  }[filter];
  return (
    <div className="empty">
      <b>{title}</b>
      <p>{text}</p>
    </div>
  );
}

function Loading() {
  return (
    <div role="status" aria-label="Loading your projects">
      <div className="band">
        <div className="last-paper">
          <span className="first-page skeleton" />
          <div className="last-text">
            <span className="skeleton line" style={{ width: '24%' }} />
            <span className="skeleton line tall" style={{ width: '68%' }} />
            <span className="skeleton line" style={{ width: '40%' }} />
          </div>
        </div>
      </div>
      <ul className="paper-pages">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <li key={i}>
            <div className="paper-top">
              <span className="first-page skeleton" />
            </div>
            <span className="skeleton line" style={{ width: '70%' }} />
          </li>
        ))}
      </ul>
    </div>
  );
}
