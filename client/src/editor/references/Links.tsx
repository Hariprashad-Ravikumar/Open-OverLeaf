import { useEffect, useState } from 'react';
import { del, get, post, timeAgo } from '../../api';
import { Icon, Spinner, toast, toastError } from '../../components/ui';
import { Empty, Failed, useRefs } from './shared';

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

/** Bibliographies that Zotero or a web address keeps up to date. */
export function Links() {
  const { projectId, reload } = useRefs();
  const [list, setList] = useState<Source[] | null>(null);
  const [kind, setKind] = useState<'zotero' | 'url'>('zotero');
  const [key, setKey] = useState('');
  const [places, setPlaces] = useState<{ path: string; name: string }[] | null>(null);
  const [path, setPath] = useState('');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState('zotero.bib');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const load = () =>
    get<Source[]>(`/api/projects/${projectId}/refs`).then(
      (l) => (setList(l), setError('')),
      (e) => setError((e as Error).message),
    );
  useEffect(() => void load(), [projectId]);
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
      if (what !== 'places') reload();
    } catch (e) {
      toastError(e);
      if (what !== 'places') void load();
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      {error && <Failed message={error} onRetry={() => void load()} />}
      {!list && !error && (
        <p className="muted refs-wait">
          <Spinner /> Looking for linked libraries
        </p>
      )}
      {list?.length === 0 && (
        <Empty icon="link" title="No library is linked">
          <p>A linked library fills a .bib file of its own, and you refresh it here.</p>
        </Empty>
      )}
      {list?.map((s) => (
        <div key={s.id} className="refs-source">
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
        <button aria-pressed={kind === 'zotero'} className={kind === 'zotero' ? 'active' : ''} onClick={() => (setKind('zotero'), setFile('zotero.bib'))}>
          Zotero
        </button>
        <button aria-pressed={kind === 'url'} className={kind === 'url' ? 'active' : ''} onClick={() => (setKind('url'), setFile('library.bib'))}>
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
          <div className="row wrap">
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
      <div className="row wrap">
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
          {busy === 'link' ? <Spinner /> : 'Link this library'}
        </button>
      </div>
    </>
  );
}
