import { useCallback, useEffect, useMemo, useState } from 'react';
import { del, get, post, timeAgo, type TreeEntry } from '../api';
import { askFirst, Icon, Modal, Spinner, toast, toastError } from '../components/ui';
import { directAddress, nameFrom, type LinkedFile } from '../../../shared/linked';
import { fileIcon } from './FileTree';

export interface Links {
  at(path: string | null): LinkedFile | undefined;
  /** The one that is on its way. */
  busy: string | null;
  refresh(l: LinkedFile): Promise<void>;
  unlink(l: LinkedFile): Promise<void>;
  /** Opens the window that adds one, for this folder. */
  add(folder?: string): void;
  /** That window, or nothing. */
  dialog: React.ReactNode;
}

/** The files of a project that are copies from elsewhere. `version` goes up when the file list changes. */
export function useLinks(projectId: string, version: number, tree: TreeEntry[]): Links {
  const [list, setList] = useState<LinkedFile[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const url = `/api/projects/${projectId}/links`;
  useEffect(() => {
    get<LinkedFile[]>(url).then(setList, () => {});
  }, [url, version]);
  const byPath = useMemo(() => new Map(list.map((l) => [l.path, l])), [list]);
  const refresh = useCallback(
    async (l: LinkedFile) => {
      setBusy(l.id);
      try {
        setList(await post<LinkedFile[]>(`${url}/${l.id}/refresh`));
        toast(`${l.path.split('/').pop()} is up to date`, 'success');
      } catch (e) {
        toastError(e);
        get<LinkedFile[]>(url).then(setList, () => {});
      } finally {
        setBusy(null);
      }
    },
    [url],
  );
  const unlink = useCallback(
    async (l: LinkedFile) => {
      const ok = await askFirst({
        title: `Make ${l.path.split('/').pop()} a normal file?`,
        body: `You can edit it then. It no longer follows ${l.label}.`,
        action: 'Make it a normal file',
      });
      if (ok) await del<LinkedFile[]>(`${url}/${l.id}`).then(setList, toastError);
    },
    [url],
  );
  return {
    at: (path) => (path === null ? undefined : byPath.get(path)),
    busy,
    refresh,
    unlink,
    add: (folder = '') => setAdding(folder),
    dialog:
      adding === null ? null : (
        <AddFrom
          projectId={projectId}
          folder={adding}
          taken={(p) => tree.some((e) => e.path === p)}
          onAdded={(l) => (setList(l), setAdding(null))}
          onClose={() => setAdding(null)}
        />
      ),
  };
}

/** Says on a row of the file list that the file comes from elsewhere, and fetches it again. */
export function LinkMark({ link, links, readOnly }: { link: LinkedFile; links: Links; readOnly: boolean }) {
  const says =
    link.error ?? (link.newer ? `There is a newer version in ${link.label}.` : `Copied from ${link.label}${link.lastAt ? `, ${timeAgo(link.lastAt)}` : ''}.`);
  const icon = link.error ? 'alert' : link.newer ? 'sync' : 'link';
  if (links.busy === link.id) return <Spinner size={13} />;
  if (readOnly || !link.mine)
    return (
      <span className="link-mark" title={says}>
        <Icon name={icon} size={13} title={says} />
      </span>
    );
  return (
    <button
      className={`icon-btn tiny link-mark ${link.error ? 'broken' : link.newer ? 'newer' : ''}`}
      title={`${says} Press to refresh it.`}
      aria-label={`Refresh ${link.path.split('/').pop()}. ${says}`}
      onClick={(e) => (e.stopPropagation(), void links.refresh(link))}
    >
      <Icon name={icon} size={13} />
    </button>
  );
}

/** Stands above the text of a copy, where the buttons for writing would be. */
export function LinkedBar({ link, links, readOnly }: { link: LinkedFile; links: Links; readOnly: boolean }) {
  return (
    <div className="linked-bar" role="note">
      <Icon name="link" size={15} />
      <span>
        A copy from {link.label}
        {link.lastAt ? `, fetched ${timeAgo(link.lastAt)}` : ''}. {link.error ?? (link.newer ? 'There is a newer version.' : 'It is not edited here.')}
      </span>
      {!readOnly && (
        <>
          {link.mine && (
            <button className="small" disabled={links.busy === link.id} onClick={() => void links.refresh(link)}>
              {links.busy === link.id ? <Spinner size={12} /> : <Icon name="sync" size={13} />} Refresh
            </button>
          )}
          <button className="small ghost" onClick={() => void links.unlink(link)}>
            Make it a normal file
          </button>
        </>
      )}
    </div>
  );
}

interface AddProps {
  projectId: string;
  folder: string;
  taken: (path: string) => boolean;
  onAdded: (list: LinkedFile[]) => void;
  onClose: () => void;
}

/** Adds a file from a web address or from another project. */
export function AddFrom({ projectId, folder, taken, onAdded, onClose }: AddProps) {
  // A page can't fetch files from most other sites. A server can.
  const [kind, setKind] = useState<'url' | 'project'>(__BROWSER_EDITION__ ? 'project' : 'url');
  const [url, setUrl] = useState('');
  const [projects, setProjects] = useState<{ id: string; name: string; trashed: boolean }[] | null>(null);
  const [project, setProject] = useState('');
  const [files, setFiles] = useState<TreeEntry[] | null>(null);
  const [file, setFile] = useState('');
  const [find, setFind] = useState('');
  const [name, setName] = useState('');
  /** Whether the person changed the name, so that it stays as it is. */
  const [named, setNamed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const suggest = (from: string) => {
    if (!named) setName(from && `${folder ? `${folder}/` : ''}${from}`);
  };
  useEffect(() => {
    if (kind !== 'project' || projects) return;
    get('/api/projects').then(
      (l: { id: string; name: string; trashed: boolean }[]) => setProjects(l.filter((p) => p.id !== projectId && !p.trashed)),
      (e) => setError((e as Error).message),
    );
  }, [kind]);
  useEffect(() => {
    setFiles(null);
    setFile('');
    if (!project) return;
    let off = false;
    get<TreeEntry[]>(`/api/projects/${project}/tree`).then(
      (t) => off || setFiles(t.filter((e) => e.type === 'file' && !/(^|\/)\.gitkeep$/.test(e.path))),
      (e) => off || setError((e as Error).message),
    );
    return () => void (off = true);
  }, [project]);

  const ready = !!name.trim() && (kind === 'url' ? /^https?:\/\/[^/]/i.test(url.trim()) : !!file);
  const clash = taken(name.trim());
  const add = async () => {
    if (!ready || clash || busy) return;
    setBusy(true);
    setError('');
    try {
      const body = { kind, path: name.trim(), ...(kind === 'url' ? { url: directAddress(url) } : { project, file }) };
      onAdded(await post<LinkedFile[]>(`/api/projects/${projectId}/links`, body));
      toast(`Added ${name.trim()}`, 'success');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const shown = files?.filter((f) => f.path.toLowerCase().includes(find.trim().toLowerCase())) ?? [];
  return (
    <Modal
      title="Add a file from elsewhere"
      onClose={onClose}
      className="add-from"
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={add} disabled={!ready || clash || busy}>
            {busy && <Spinner size={13} />} Add the file
          </button>
        </>
      }
    >
      {!__BROWSER_EDITION__ && (
        <div className="seg" role="group" aria-label="Where it comes from">
          <button className={kind === 'url' ? 'active' : ''} aria-pressed={kind === 'url'} onClick={() => (setKind('url'), setError(''))}>
            A web address
          </button>
          <button className={kind === 'project' ? 'active' : ''} aria-pressed={kind === 'project'} onClick={() => (setKind('project'), setError(''))}>
            Another project
          </button>
        </div>
      )}
      {kind === 'url' ? (
        <label>
          Address of the file
          <input
            autoFocus
            type="url"
            value={url}
            placeholder="https://example.org/data/table.csv"
            onChange={(e) => {
              setUrl(e.target.value);
              setError('');
              suggest(nameFrom(directAddress(e.target.value)));
            }}
            onKeyDown={(e) => e.key === 'Enter' && void add()}
          />
        </label>
      ) : !projects ? (
        <div className="center-pad">
          <Spinner />
        </div>
      ) : projects.length === 0 ? (
        <p className="muted">You have no other projects yet.</p>
      ) : (
        <>
          <label>
            Project
            <select value={project} onChange={(e) => (setProject(e.target.value), setError(''))}>
              <option value="">Choose a project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {project && !files && !error && (
            <div className="center-pad">
              <Spinner />
            </div>
          )}
          {files && files.length > 10 && <input value={find} placeholder="Find a file" aria-label="Find a file" onChange={(e) => setFind(e.target.value)} />}
          {files && (
            <div className="pick-list" role="group" aria-label="Files">
              {shown.map((f) => (
                <button
                  key={f.path}
                  className={file === f.path ? 'active' : ''}
                  aria-pressed={file === f.path}
                  onClick={() => (setFile(f.path), suggest(f.path.split('/').pop()!))}
                >
                  <Icon name={fileIcon(f.path)} size={14} /> {f.path}
                </button>
              ))}
              {!shown.length && <p className="muted small">{files.length ? 'No file has that name.' : 'This project has no files.'}</p>}
            </div>
          )}
        </>
      )}
      <label>
        Name in this project
        <input
          value={name}
          placeholder="data/table.csv"
          aria-invalid={clash}
          onChange={(e) => (setName(e.target.value), setNamed(!!e.target.value))}
          onKeyDown={(e) => e.key === 'Enter' && void add()}
        />
      </label>
      {clash && <p className="field-error">A file with this name is already here. Choose another name.</p>}
      {error && (
        <div className="banner error inline" role="alert">
          <Icon name="alert" /> {error}
        </div>
      )}
      <p className="muted small">The file is a copy. It stays as it is until you press Refresh, and you can make it a normal file at any time.</p>
    </Modal>
  );
}
