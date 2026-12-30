import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, del, post, type TreeEntry } from '../api';
import { useKeptFocus } from '../components/focus';
import { askFirst, Icon, keys, Menu, Modal, toast, toastError } from '../components/ui';
import { LinkMark, type Links } from './LinkedFiles';

interface Node {
  name: string;
  path: string;
  type: 'file' | 'dir';
  text: boolean;
  children: Node[];
}

function build(entries: TreeEntry[]): Node[] {
  const root: Node = { name: '', path: '', type: 'dir', text: false, children: [] };
  const dirs = new Map<string, Node>([['', root]]);
  const ensureDir = (p: string): Node => {
    if (dirs.has(p)) return dirs.get(p)!;
    const parent = ensureDir(p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
    const n: Node = { name: p.split('/').pop()!, path: p, type: 'dir', text: false, children: [] };
    parent.children.push(n);
    dirs.set(p, n);
    return n;
  };
  for (const e of entries) {
    if (e.type === 'dir') ensureDir(e.path);
    else if (!e.path.endsWith('/.gitkeep') && e.path !== '.gitkeep') {
      const parentPath = e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : '';
      ensureDir(parentPath).children.push({ name: e.path.split('/').pop()!, path: e.path, type: 'file', text: e.text, children: [] });
    }
  }
  const sort = (n: Node) => {
    n.children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

export function fileIcon(name: string) {
  if (/\.(png|jpe?g|gif|svg|eps|webp)$/i.test(name)) return 'image';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.bib$/i.test(name)) return 'book';
  return 'file';
}
const iconFor = (n: Node, open: boolean) => (n.type === 'dir' ? (open ? 'folderOpen' : 'folder') : fileIcon(n.name));

interface Props {
  projectId: string;
  tree: TreeEntry[];
  current: string | null;
  mainFile: string;
  readOnly: boolean;
  onOpen: (path: string) => void;
  onSetMain: (path: string) => void;
  dirtyPaths?: Set<string>;
  /** Files that are copies from elsewhere. */
  links?: Links;
  /** Whether this person may add such files and let go of them. */
  mayLink?: boolean;
  folded: boolean;
  onFold: () => void;
  onSearch: () => void;
}

export async function uploadFiles(projectId: string, folder: string, files: FileList | File[], tree: TreeEntry[]) {
  const list = [...files];
  const place = (f: File) => (folder ? folder + '/' : '') + ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
  const there = list.map(place).filter((p) => tree.some((e) => e.type === 'file' && e.path === p));
  if (there.length) {
    const ok = await askFirst({
      title: there.length === 1 ? `Replace ${there[0]}?` : `Replace ${there.length} files?`,
      body: `${there.length === 1 ? 'A file with that name is' : `Files with these names are`} already in the project. The version before this is kept in History.`,
      action: 'Replace',
    });
    if (!ok) return;
  }
  for (const f of list) {
    const rel = place(f);
    await api('PUT', `/api/projects/${projectId}/upload?path=${encodeURIComponent(rel)}${rel === there[0] ? '&keep=1' : ''}`, f, { raw: true });
  }
  toast(list.length === 1 ? `Uploaded ${list[0].name}` : `Uploaded ${list.length} files`, 'success');
}

/** The folders a file or a folder can go to. The empty path is the top. */
export function foldersFor(tree: TreeEntry[], path: string): string[] {
  const all = new Set(['']);
  for (const e of tree) {
    const parts = e.path.split('/');
    for (let i = 1; i <= parts.length - (e.type === 'dir' ? 0 : 1); i++) all.add(parts.slice(0, i).join('/'));
  }
  const now = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  return [...all].filter((f) => f !== now && f !== path && !f.startsWith(`${path}/`)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Moving without a mouse to drag with. */
function MoveDialog({ path, folders, onMove, onClose }: { path: string; folders: string[]; onMove: (folder: string) => void; onClose: () => void }) {
  const [to, setTo] = useState(folders[0]);
  return (
    <Modal
      title={`Move ${path.split('/').pop()}`}
      className="confirm"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={() => (onClose(), onMove(to))}>
            Move
          </button>
        </>
      }
    >
      <label>
        To the folder
        <select value={to} onChange={(e) => setTo(e.target.value)}>
          {folders.map((f) => (
            <option key={f} value={f}>
              {f || 'The top of the project'}
            </option>
          ))}
        </select>
      </label>
    </Modal>
  );
}

/** `byKey` is true for someone who finished with Enter or Escape, and not by going elsewhere. */
function NameInput({ initial, label, onDone }: { initial: string; label: string; onDone: (v: string, byKey: boolean) => void }) {
  const done = useRef(false);
  const finish = (v: string, byKey = false) => {
    if (done.current) return;
    done.current = true;
    onDone(v, byKey);
  };
  return (
    <input
      className="tree-input"
      aria-label={label}
      autoFocus
      defaultValue={initial}
      onFocus={(e) => {
        const dot = initial.lastIndexOf('.');
        e.target.setSelectionRange(0, dot > 0 ? dot : initial.length);
      }}
      onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => {
        // The row around it has uses for these keys too.
        if (e.key === 'Enter' || e.key === 'Escape') (e.stopPropagation(), finish(e.key === 'Enter' ? e.currentTarget.value : '', true));
      }}
    />
  );
}

export function FileTree({
  projectId,
  tree,
  current,
  mainFile,
  readOnly,
  onOpen,
  onSetMain,
  dirtyPaths,
  links,
  mayLink = true,
  folded,
  onFold,
  onSearch,
}: Props) {
  const nodes = useMemo(() => build(tree), [tree]);
  const [open, setOpen] = useState<Set<string>>(() => {
    const s = new Set<string>();
    if (current?.includes('/')) {
      const parts = current.split('/');
      for (let i = 1; i < parts.length; i++) s.add(parts.slice(0, i).join('/'));
    }
    return s;
  });
  useEffect(() => {
    // Open the folders above the current file, for example after a jump from the PDF.
    if (!current?.includes('/')) return;
    const parts = current.split('/');
    setOpen((s) => {
      const next = new Set(s);
      for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join('/'));
      return next.size === s.size ? s : next;
    });
  }, [current]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ parent: string; type: 'file' | 'folder' } | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadFolder = useRef('');

  /** The row that Tab reaches; the arrow keys move it. */
  const [focused, setFocused] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const rows = () => [...(body.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])];
  const box = useRef<HTMLDivElement>(null);
  useKeptFocus(box, () => box.current?.querySelector<HTMLElement>('.fold'), '[role="treeitem"]');
  /** The row that takes the focus as soon as it is there: after a new name or a move it has another path. */
  const wanted = useRef<string | null>(null);
  useLayoutEffect(() => {
    const row = wanted.current !== null && rows().find((r) => r.dataset.path === wanted.current);
    if (!row) return;
    wanted.current = null;
    row.focus();
  });
  const [, setFollowed] = useState(0);
  /** A file has its new name or place, and takes the focus along, unless someone went somewhere else meanwhile. */
  const follow = (from: string, to: string) => {
    const now = document.activeElement as HTMLElement | null;
    const on = body.current?.contains(now) ? now!.closest<HTMLElement>('[role="treeitem"]')?.dataset.path : now === document.body ? from : null;
    if (on !== from && (on === null || rows().some((r) => r.dataset.path === from))) return;
    wanted.current = to;
    setFollowed((n) => n + 1);
  };
  const onArrow = (e: React.KeyboardEvent, n: Node) => {
    if (e.target !== e.currentTarget) return;
    const list = rows();
    const i = list.indexOf(e.currentTarget as HTMLElement);
    const focus = (el?: HTMLElement) => el && (e.preventDefault(), el.focus());
    const isDir = n.type === 'dir';
    if (e.key === 'ArrowDown') focus(list[i + 1]);
    else if (e.key === 'ArrowUp') focus(list[i - 1]);
    else if (e.key === 'Home') focus(list[0]);
    else if (e.key === 'End') focus(list[list.length - 1]);
    else if (e.key === 'ArrowRight' && isDir) {
      e.preventDefault();
      if (!open.has(n.path)) toggle(n.path);
      else if (list[i + 1]?.dataset.path?.startsWith(n.path + '/')) list[i + 1].focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (isDir && open.has(n.path)) toggle(n.path);
      else list.find((r) => r.dataset.path === n.path.slice(0, n.path.lastIndexOf('/')))?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      isDir ? toggle(n.path) : onOpen(n.path);
    } else if (e.key === 'F2' && !readOnly) setRenaming(n.path);
    else if (e.key === 'Delete' && !readOnly) void remove(n.path, isDir);
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing a letter goes to the next name that starts with it.
      const after = [...list.slice(i + 1), ...list.slice(0, i)];
      focus(after.find((r) => r.dataset.path!.split('/').pop()!.toLowerCase().startsWith(e.key.toLowerCase())));
    }
  };
  // One row is always in the tab order: the last one used, else the open file, else the first.
  const inTabOrder = (p: string) => {
    const here = (x: string | null) =>
      !!x &&
      tree.some((e) => e.path === x || e.path.startsWith(x + '/')) &&
      x
        .split('/')
        .slice(0, -1)
        .every((_, i, a) => open.has(a.slice(0, i + 1).join('/')));
    return p === (here(focused) ? focused : here(current) ? current : nodes[0]?.path);
  };

  const toggle = (p: string) => setOpen((s) => (s.has(p) ? (s.delete(p), new Set(s)) : new Set(s).add(p)));

  const create = async (name: string, byKey: boolean) => {
    if (!creating) return;
    const back = byKey ? creating.parent || nodes[0]?.path || null : null;
    if (!name.trim()) return ((wanted.current = back), setCreating(null));
    const rel = (creating.parent ? creating.parent + '/' : '') + name.trim();
    try {
      if (byKey && creating.type === 'folder') wanted.current = rel;
      await post(`/api/projects/${projectId}/files`, { path: rel, type: creating.type });
      if (creating.type === 'file') onOpen(rel);
      if (creating.parent) setOpen((s) => new Set(s).add(creating.parent));
    } catch (e) {
      wanted.current = back;
      toastError(e);
    }
    setCreating(null);
  };

  const rename = async (from: string, name: string, byKey: boolean) => {
    setRenaming(null);
    const base = from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : '';
    const to = base + name.trim();
    const same = !name.trim() || to === from;
    // Until the server has said yes, `to` may be the name of another file.
    if (byKey) wanted.current = from;
    if (same) return;
    try {
      await post(`/api/projects/${projectId}/rename`, { from, to });
      if (byKey) follow(from, to);
    } catch (e) {
      toastError(e);
    }
  };

  const move = async (from: string, folder: string) => {
    const name = from.split('/').pop()!;
    const to = (folder ? folder + '/' : '') + name;
    if (to === from || folder === from || folder.startsWith(from + '/')) return;
    const byKey = moving !== null;
    if (byKey) wanted.current = from;
    try {
      await post(`/api/projects/${projectId}/rename`, { from, to });
      if (byKey) follow(from, to);
      if (folder) setOpen((s) => new Set(s).add(folder));
    } catch (e) {
      toastError(e);
    }
  };

  const remove = async (p: string, isDir: boolean) => {
    const ok = await askFirst({
      title: `Delete ${p.split('/').pop()}?`,
      body: `${isDir ? 'Everything in the folder goes too. ' : ''}You can bring it back from History.`,
      action: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await del(`/api/projects/${projectId}/files?path=${encodeURIComponent(p)}`);
    } catch (e) {
      toastError(e);
    }
  };

  const onDrop = async (e: React.DragEvent, folder: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    if (readOnly) return;
    const moved = e.dataTransfer.getData('application/x-ool-path');
    if (moved) return move(moved, folder);
    if (e.dataTransfer.files.length) {
      try {
        await uploadFiles(projectId, folder, e.dataTransfer.files, tree);
      } catch (err) {
        toastError(err);
      }
    }
  };

  const render = (list: Node[], depth: number): React.ReactNode =>
    list.map((n) => {
      const isOpen = open.has(n.path);
      const isCurrent = n.path === current;
      const link = links?.at(n.path);
      return (
        <div key={n.path}>
          <div
            className={`tree-row ${isCurrent ? 'current' : ''} ${dropTarget === n.path ? 'drop' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            draggable={!readOnly && renaming !== n.path}
            onDragStart={(e) => e.dataTransfer.setData('application/x-ool-path', n.path)}
            onDragOver={(e) => {
              if (n.type !== 'dir' || readOnly) return;
              e.preventDefault();
              setDropTarget(n.path);
            }}
            onDragLeave={() => setDropTarget((d) => (d === n.path ? null : d))}
            onDrop={(e) => n.type === 'dir' && onDrop(e, n.path)}
            onClick={() => (n.type === 'dir' ? toggle(n.path) : onOpen(n.path))}
            onDoubleClick={() => !readOnly && setRenaming(n.path)}
            role="treeitem"
            aria-expanded={n.type === 'dir' ? isOpen : undefined}
            aria-selected={isCurrent}
            aria-level={depth + 1}
            data-path={n.path}
            tabIndex={inTabOrder(n.path) ? 0 : -1}
            onFocus={(e) => e.target === e.currentTarget && setFocused(n.path)}
            onKeyDown={(e) => onArrow(e, n)}
          >
            {n.type === 'dir' ? <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} className="chev" /> : <span className="chev" />}
            <Icon name={iconFor(n, isOpen)} size={15} className={n.type === 'dir' ? 'folder-icon' : ''} />
            {renaming === n.path ? (
              <NameInput initial={n.name} label={`New name for ${n.name}`} onDone={(v, byKey) => void rename(n.path, v, byKey)} />
            ) : (
              <span className="tree-name" title={n.path}>
                {n.name}
              </span>
            )}
            {n.path === mainFile && (
              <span className="main-badge" title="Main document">
                main
              </span>
            )}
            {link && links && <LinkMark link={link} links={links} readOnly={readOnly} />}
            {dirtyPaths?.has(n.path) && (
              <span className="dirty-dot" title="Changed since the last sync with GitHub">
                <span className="visually-hidden">changed since the last sync</span>
              </span>
            )}
            {!readOnly && renaming !== n.path && (
              <span className="row-menu" onClick={(e) => e.stopPropagation()}>
                <Menu
                  align="right"
                  trigger={(o) => (
                    <button className="icon-btn tiny" onClick={o} aria-label={`Actions for ${n.name}`}>
                      <Icon name="more" size={14} />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      {dirtyPaths?.has(n.path) && <p className="menu-says">Changed since the last sync with GitHub</p>}
                      {n.type === 'dir' && (
                        <>
                          <button onClick={() => (close(), setOpen((s) => new Set(s).add(n.path)), setCreating({ parent: n.path, type: 'file' }))}>
                            New file here
                          </button>
                          <button onClick={() => (close(), setOpen((s) => new Set(s).add(n.path)), setCreating({ parent: n.path, type: 'folder' }))}>
                            New folder here
                          </button>
                          <button onClick={() => (close(), (uploadFolder.current = n.path), uploadInput.current?.click())}>Upload here</button>
                          {links && mayLink && <button onClick={() => (close(), links.add(n.path))}>Add from elsewhere</button>}
                        </>
                      )}
                      {n.type === 'file' && /\.(tex|ltx)$/.test(n.name) && n.path !== mainFile && (
                        <button onClick={() => (close(), onSetMain(n.path))}>Set as main document</button>
                      )}
                      {link?.mine && <button onClick={() => (close(), void links!.refresh(link))}>Refresh</button>}
                      {link && mayLink && <button onClick={() => (close(), void links!.unlink(link))}>Make it a normal file</button>}
                      <button onClick={() => (close(), setRenaming(n.path))}>Rename</button>
                      {foldersFor(tree, n.path).length > 0 && <button onClick={() => (close(), setMoving(n.path))}>Move to a folder</button>}
                      {n.type === 'file' && (
                        <a href={`/api/projects/${projectId}/raw?path=${encodeURIComponent(n.path)}&download=1`} onClick={close}>
                          Download
                        </a>
                      )}
                      <button className="danger" onClick={() => (close(), remove(n.path, n.type === 'dir'))}>
                        Delete
                      </button>
                    </>
                  )}
                </Menu>
              </span>
            )}
          </div>
          {n.type === 'dir' && isOpen && (
            <>
              {render(n.children, depth + 1)}
              {creating?.parent === n.path && (
                <div className="tree-row" style={{ paddingLeft: 8 + (depth + 1) * 14 }}>
                  <span className="chev" />
                  <Icon name={creating.type === 'folder' ? 'folder' : 'file'} size={15} />
                  <NameInput
                    initial={creating.type === 'file' ? 'untitled.tex' : 'folder'}
                    label={creating.type === 'file' ? 'Name of the new file' : 'Name of the new folder'}
                    onDone={create}
                  />
                </div>
              )}
            </>
          )}
        </div>
      );
    });

  return (
    <div className={`file-tree ${folded ? 'folded' : ''}`} ref={box}>
      <div className="panel-head">
        <h2>
          <button className="fold" aria-expanded={!folded} onClick={onFold}>
            Files
          </button>
        </h2>
        <div className="panel-actions">
          <button
            className="icon-btn"
            title={`Search in all files (${keys('Mod+Shift+F')})`}
            aria-label="Search in all files"
            onClick={onSearch}
            data-rail="search"
          >
            <Icon name="search" />
          </button>
          {!readOnly && !folded && (
            <>
              <button className="icon-btn" title="New file" aria-label="New file" onClick={() => setCreating({ parent: '', type: 'file' })}>
                <Icon name="plus" />
              </button>
              <button className="icon-btn" title="New folder" aria-label="New folder" onClick={() => setCreating({ parent: '', type: 'folder' })}>
                <Icon name="folder" />
              </button>
              <button
                className="icon-btn"
                title="Upload files"
                aria-label="Upload files"
                onClick={() => {
                  uploadFolder.current = '';
                  uploadInput.current?.click();
                }}
              >
                <Icon name="upload" />
              </button>
              {links && mayLink && (
                <button className="icon-btn" title="Add a file from elsewhere" aria-label="Add a file from elsewhere" onClick={() => links.add()}>
                  <Icon name="link" />
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {!folded && (
        <div
          className={`tree-body ${dropTarget === '' ? 'drop' : ''}`}
          role="tree"
          aria-label="Files"
          ref={body}
          onDragOver={(e) => {
            if (readOnly) return;
            e.preventDefault();
            if (e.target === e.currentTarget) setDropTarget('');
          }}
          onDragLeave={(e) => e.target === e.currentTarget && setDropTarget(null)}
          onDrop={(e) => onDrop(e, '')}
        >
          {render(nodes, 0)}
          {creating?.parent === '' && (
            <div className="tree-row" style={{ paddingLeft: 8 }}>
              <span className="chev" />
              <Icon name={creating.type === 'folder' ? 'folder' : 'file'} size={15} />
              <NameInput
                initial={creating.type === 'file' ? 'untitled.tex' : 'folder'}
                label={creating.type === 'file' ? 'Name of the new file' : 'Name of the new folder'}
                onDone={create}
              />
            </div>
          )}
          {!readOnly && nodes.length < 6 && <div className="tree-hint">Drop files here to add them</div>}
        </div>
      )}
      {moving !== null && <MoveDialog path={moving} folders={foldersFor(tree, moving)} onMove={(f) => void move(moving, f)} onClose={() => setMoving(null)} />}
      <input
        ref={uploadInput}
        type="file"
        multiple
        hidden
        onChange={async (e) => {
          if (e.target.files?.length) {
            try {
              await uploadFiles(projectId, uploadFolder.current, e.target.files, tree);
            } catch (err) {
              toastError(err);
            }
          }
          e.target.value = '';
        }}
      />
    </div>
  );
}
