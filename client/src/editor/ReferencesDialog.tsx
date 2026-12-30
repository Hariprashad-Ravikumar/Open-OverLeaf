import { useEffect, useMemo, useState } from 'react';
import { del, get, post, timeAgo, type Symbols } from '../api';
import { Icon, Modal, Spinner, toast, toastError } from '../components/ui';
import { searchCitations } from '../../../shared/bibtex';

interface Source {
  id: string;
  kind: 'zotero' | 'url';
  label: string;
  file: string;
  lastAt: number | null;
  error: string | null;
  count: number;
  by: string;
}
interface Found {
  key: string;
  bibtex: string;
  title: string;
  authors: string;
  year: string;
}

interface Props {
  projectId: string;
  symbols: Symbols | null;
  bibFiles: string[];
  readOnly: boolean;
  onCite: (key: string) => void;
  onClose: () => void;
}

export function ReferencesDialog({ projectId, symbols, bibFiles, readOnly, onCite, onClose }: Props) {
  const [tab, setTab] = useState<'search' | 'add' | 'link'>('search');
  const [query, setQuery] = useState('');
  const hits = useMemo(() => searchCitations(symbols?.cites ?? [], query, 80), [symbols, query]);
  const total = symbols?.cites.length ?? 0;
  return (
    <Modal title="References" onClose={onClose} wide>
      <div className="seg ref-tabs">
        <button className={tab === 'search' ? 'active' : ''} aria-pressed={tab === 'search'} onClick={() => setTab('search')}>
          Search and cite
        </button>
        {!readOnly && !__BROWSER_EDITION__ && (
          <>
            <button className={tab === 'add' ? 'active' : ''} aria-pressed={tab === 'add'} onClick={() => setTab('add')}>
              Add by DOI or arXiv
            </button>
            <button className={tab === 'link' ? 'active' : ''} aria-pressed={tab === 'link'} onClick={() => setTab('link')}>
              Zotero and other libraries
            </button>
          </>
        )}
      </div>
      {tab === 'search' && (
        <>
          <div className="search">
            <Icon name="search" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${total} references by author, title, year or journal`}
            />
          </div>
          <div className="ref-list">
            {hits.map((c) => (
              <button key={c.file + c.key} onClick={() => onCite(c.key)} title="Cite this at the cursor">
                <b>{c.title || c.key}</b>
                <span className="muted small">
                  {[c.authors, c.venue, c.year].filter(Boolean).join(' · ')} <code>{c.key}</code>
                </span>
              </button>
            ))}
            {hits.length === 0 && (
              <p className="muted pad">
                {total
                  ? 'No reference matches that.'
                  : `This project has no .bib entries yet.${readOnly || __BROWSER_EDITION__ ? '' : ' Add one by DOI, or link a library.'}`}
              </p>
            )}
          </div>
        </>
      )}
      {tab === 'add' && <AddOne projectId={projectId} bibFiles={bibFiles} onCite={onCite} />}
      {tab === 'link' && <Sources projectId={projectId} />}
    </Modal>
  );
}

function AddOne({ projectId, bibFiles, onCite }: { projectId: string; bibFiles: string[]; onCite: (k: string) => void }) {
  const [id, setId] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState(bibFiles[0] ?? 'references.bib');
  const look = async () => {
    setBusy(true);
    setFound(null);
    try {
      setFound(await post<Found>(`/api/projects/${projectId}/refs/lookup`, { id }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const add = async (cite: boolean) => {
    try {
      const r = await post<{ key: string; existing: boolean }>(`/api/projects/${projectId}/refs/add`, { file, bibtex: found!.bibtex });
      toast(r.existing ? `Already in ${file} as ${r.key}` : `Added ${r.key} to ${file}`, 'success');
      if (cite) onCite(r.key);
      setFound(null);
      setId('');
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (id.trim()) void look();
        }}
      >
        <input
          autoFocus
          value={id}
          onChange={(e) => setId(e.target.value)}
          placeholder="10.1103/PhysRevD.96.094508, arXiv:1706.03762, or a link"
          aria-label="DOI or arXiv number"
        />
        <button className="primary" disabled={!id.trim() || busy}>
          {busy ? <Spinner /> : 'Look up'}
        </button>
      </form>
      <p className="muted small">The server asks doi.org or arxiv.org for the entry. Nothing else about your project is sent.</p>
      {found && (
        <div className="ref-found">
          <b>{found.title}</b>
          <div className="muted small">
            {found.authors} {found.year}
          </div>
          <pre className="raw-log">{found.bibtex}</pre>
          <div className="row">
            <label className="inline">
              Add to
              <select value={file} onChange={(e) => setFile(e.target.value)}>
                {[...new Set([...bibFiles, 'references.bib'])].map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
            <div className="spacer" />
            <button onClick={() => add(false)}>Add</button>
            <button className="primary" onClick={() => add(true)}>
              Add and cite
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function Sources({ projectId }: { projectId: string }) {
  const [list, setList] = useState<Source[] | null>(null);
  const [kind, setKind] = useState<'zotero' | 'url'>('zotero');
  const [key, setKey] = useState('');
  const [places, setPlaces] = useState<{ path: string; name: string }[] | null>(null);
  const [path, setPath] = useState('');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState('zotero.bib');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    get<Source[]>(`/api/projects/${projectId}/refs`).then(setList).catch(toastError);
  }, [projectId]);
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      toastError(e);
      get<Source[]>(`/api/projects/${projectId}/refs`)
        .then(setList)
        .catch(() => {});
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      {list?.map((s) => (
        <div key={s.id} className="member-row">
          <Icon name="link" />
          <div>
            <div>
              <b>{s.label}</b> fills <code>{s.file}</code>
            </div>
            <div className={`small ${s.error ? 'danger-text' : 'muted'}`}>
              {s.error ?? `${s.count} entries, updated ${s.lastAt ? timeAgo(s.lastAt) : 'never'}, linked by ${s.by}`}
            </div>
          </div>
          <div className="spacer" />
          <button
            className="small"
            disabled={!!busy}
            onClick={() => run(s.id, async () => setList(await post(`/api/projects/${projectId}/refs/${s.id}/refresh`)))}
          >
            {busy === s.id ? <Spinner /> : <Icon name="sync" size={13} />} Refresh
          </button>
          <button
            className="icon-btn danger"
            title="Unlink. The file stays."
            aria-label={`Unlink ${s.label}`}
            onClick={() => run(s.id, async () => setList(await del(`/api/projects/${projectId}/refs/${s.id}`)))}
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
      <h3>Link a library</h3>
      <div className="seg small">
        <button className={kind === 'zotero' ? 'active' : ''} onClick={() => (setKind('zotero'), setFile('zotero.bib'))}>
          Zotero
        </button>
        <button className={kind === 'url' ? 'active' : ''} onClick={() => (setKind('url'), setFile('library.bib'))}>
          A .bib web address
        </button>
      </div>
      {kind === 'zotero' ? (
        <>
          <p className="muted small">
            Make a read-only key at{' '}
            <a href="https://www.zotero.org/settings/keys/new" target="_blank" rel="noreferrer">
              zotero.org/settings/keys
            </a>{' '}
            and paste it here. It is stored encrypted on this server.
          </p>
          <div className="row">
            <input
              value={key}
              onChange={(e) => (setKey(e.target.value), setPlaces(null))}
              placeholder="Zotero key"
              aria-label="Zotero key"
              autoComplete="off"
            />
            <button
              disabled={!key.trim() || !!busy}
              onClick={() =>
                run('places', async () => {
                  const p = await post<{ path: string; name: string }[]>(`/api/projects/${projectId}/refs/zotero`, { key });
                  setPlaces(p);
                  setPath(p[0].path);
                })
              }
            >
              {busy === 'places' ? <Spinner /> : 'Show my collections'}
            </button>
          </div>
          {places && (
            <select value={path} onChange={(e) => setPath(e.target.value)} aria-label="Collection">
              {places.map((p) => (
                <option key={p.path} value={p.path}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </>
      ) : (
        <>
          <p className="muted small">
            Works with any web address that serves BibTeX, such as a file on GitHub or a Paperpile export link. For Mendeley and ReadCube, export a .bib file
            and upload it.
          </p>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.org/refs.bib" aria-label="Address" />
        </>
      )}
      <div className="row">
        <label className="inline">
          Save as
          <input value={file} onChange={(e) => setFile(e.target.value)} />
        </label>
        <div className="spacer" />
        <button
          className="primary"
          disabled={!!busy || (kind === 'zotero' ? !path || !places : !url.trim())}
          onClick={() =>
            run('link', async () => {
              const label = kind === 'zotero' ? `Zotero: ${places?.find((p) => p.path === path)?.name ?? 'library'}` : '';
              setList(await post(`/api/projects/${projectId}/refs`, { kind, key, path, url, file, label }));
              setKey('');
              setPlaces(null);
              setUrl('');
              toast(`Linked. Load ${file} with \\bibliography or \\addbibresource.`, 'success');
            })
          }
        >
          {busy === 'link' ? <Spinner /> : 'Link'}
        </button>
      </div>
    </>
  );
}
