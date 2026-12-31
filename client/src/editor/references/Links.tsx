import { useEffect, useState } from 'react';
import { del, get, post, timeAgo, type ApiError } from '../../api';
import { askFirst, Icon, Spinner, toast, toastError } from '../../components/ui';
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
  /** Keys that the paper cites and the library lacks, right after it took over a file. */
  lost?: string[];
}

/** Bibliographies that Zotero or a web address keeps up to date. */
export function Links() {
  const { projectId, reload, files } = useRefs();
  const [list, setList] = useState<Source[] | null>(null);
  const [kind, setKind] = useState<'zotero' | 'url'>('zotero');
  const [key, setKey] = useState('');
  const [places, setPlaces] = useState<{ path: string; name: string }[] | null>(null);
  const [path, setPath] = useState('');
  const [url, setUrl] = useState('');
  const [named, setFile] = useState<string | null>(null);
  // Projects that come from elsewhere often have such a file already.
  const usual = files.find((f) => !f.linked && /(^|\/)zotero\.bib$/i.test(f.path))?.path ?? 'zotero.bib';
  const file = named ?? (kind === 'zotero' ? usual : 'library.bib');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  /** What went wrong with the form below, beside it. */
  const [refused, setRefused] = useState('');
  /** The account has a key from before. */
  const [hasKey, setHasKey] = useState(false);
  const [newKey, setNewKey] = useState(false);
  const [lost, setLost] = useState<string[]>([]);
  const load = () =>
    get<Source[]>(`/api/projects/${projectId}/refs`).then(
      (l) => (setList(l), setError('')),
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    void load();
    get<{ hasKey: boolean }>(`/api/projects/${projectId}/refs/zotero`).then(
      (r) => setHasKey(r.hasKey),
      () => {},
    );
  }, [projectId]);
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setRefused('');
    try {
      await fn();
      if (what !== 'places') reload();
    } catch (e) {
      if (what === 'places' || what === 'link') setRefused((e as Error).message);
      else toastError(e);
      if (what !== 'places') void load();
    } finally {
      setBusy('');
    }
  };
  const showPlaces = () =>
    run('places', async () => {
      const p = await post<{ path: string; name: string }[]>(`/api/projects/${projectId}/refs/zotero`, { key: typing ? key : undefined });
      setPlaces(p);
      setPath(p[0].path);
      setKey('');
      setHasKey(true);
      setNewKey(false);
    });
  const forget = async () => {
    const ok = await askFirst({
      title: 'Delete your Zotero key?',
      body: 'Files that you linked in any project stay as they are, and cannot be refreshed until you paste a key again.',
      action: 'Delete the key',
      danger: true,
    });
    if (ok) await run('forget', async () => (await del('/api/me/zotero'), setHasKey(false), setPlaces(null)));
  };
  const link = () =>
    run('link', async () => {
      const label = kind === 'zotero' ? `Zotero: ${places?.find((p) => p.path === path)?.name ?? 'library'}` : '';
      const send = (replace: boolean) => post<Source[]>(`/api/projects/${projectId}/refs`, { kind, path, url, file, label, replace });
      let answer: Source[];
      try {
        answer = await send(false);
      } catch (e) {
        if ((e as ApiError).status !== 409 || !/already has text/.test((e as Error).message)) throw e;
        const ok = await askFirst({
          title: `Replace ${file}?`,
          body: `${kind === 'zotero' ? 'Zotero' : 'The library'} fills it from now on. The old one is kept in History.`,
          action: `Replace ${file}`,
        });
        if (!ok) return;
        answer = await send(true);
      }
      setList(answer);
      setLost(answer.flatMap((s) => s.lost ?? []));
      setPlaces(null);
      setUrl('');
      const loaded = files.some((f) => f.path === file && f.loaded);
      toast(loaded ? `Linked. ${file} is filled from there now.` : `Linked. Load ${file} with \\bibliography or \\addbibresource.`, 'success');
    });
  const typing = !hasKey || newKey;
  return (
    <>
      {error && <Failed message={error} onRetry={() => void load()} />}
      {!list && !error && (
        <p className="muted refs-wait" role="status">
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
      {lost.length > 0 && (
        <div className="banner warn inline" role="status">
          <Icon name="alert" />
          <span>
            {lost.length === 1 ? '1 citation has' : `${lost.length} citations have`} no entry in the new file: {lost.slice(0, 8).join(', ')}
            {lost.length > 8 && ` and ${lost.length - 8} more`}. Add them to Zotero and refresh, or take them from the old file in History.
          </span>
        </div>
      )}
      <h3>Link a library</h3>
      <div className="seg small" role="group" aria-label="Where the library is">
        <button aria-pressed={kind === 'zotero'} className={kind === 'zotero' ? 'active' : ''} onClick={() => (setKind('zotero'), setFile(null))}>
          Zotero
        </button>
        <button aria-pressed={kind === 'url'} className={kind === 'url' ? 'active' : ''} onClick={() => (setKind('url'), setFile(null))}>
          A .bib web address
        </button>
      </div>
      {kind === 'zotero' ? (
        <>
          {typing ? (
            <>
              <p className="muted small">
                Make a read-only key at{' '}
                <a href="https://www.zotero.org/settings/keys/new" target="_blank" rel="noreferrer">
                  zotero.org/settings/keys
                </a>{' '}
                and paste it here. It is stored encrypted with your account, and serves your other projects too.
              </p>
              <form className="row wrap" onSubmit={(e) => (e.preventDefault(), void showPlaces())}>
                <input
                  value={key}
                  onChange={(e) => (setKey(e.target.value), setPlaces(null))}
                  placeholder="Zotero key"
                  aria-label="Zotero key"
                  autoComplete="off"
                />
                <button type="submit" disabled={!key.trim() || !!busy}>
                  {busy === 'places' ? <Spinner /> : 'Show my collections'}
                </button>
              </form>
            </>
          ) : (
            <div className="row wrap">
              <span className="muted small">Your Zotero key is kept with your account.</span>
              {!places && (
                <button disabled={!!busy} onClick={() => void showPlaces()}>
                  {busy === 'places' ? <Spinner /> : 'Show my collections'}
                </button>
              )}
              <button className="small ghost" onClick={() => (setNewKey(true), setPlaces(null))}>
                Use another key
              </button>
              <button className="small ghost" onClick={() => void forget()}>
                Delete the key
              </button>
            </div>
          )}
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
      {refused && (
        <p className="danger-text small" role="alert">
          {refused}
        </p>
      )}
      <div className="row wrap">
        <label className="inline">
          Save as
          <input value={file} onChange={(e) => setFile(e.target.value)} list="refs-bibs" />
          <datalist id="refs-bibs">
            {files
              .filter((f) => !f.linked)
              .map((f) => (
                <option key={f.path} value={f.path} />
              ))}
          </datalist>
        </label>
        <div className="spacer" />
        <button className="primary" disabled={!!busy || (kind === 'zotero' ? !path || !places : !url.trim())} onClick={() => void link()}>
          {busy === 'link' ? <Spinner /> : 'Link this library'}
        </button>
      </div>
    </>
  );
}
