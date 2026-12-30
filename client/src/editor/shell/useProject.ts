import { useCallback, useEffect, useRef, useState } from 'react';
import { get, isOffline, type Comment, type Member, type ProjectInfo, type Symbols, type SyncStatus, type TreeEntry } from '../../api';
import { usePersisted } from '../hooks';

const quiet = () => {};

/** What the screen knows about a project, and how each part of it is asked for again. */
export function useProject(projectId: string) {
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tree, setTree] = useState<TreeEntry[]>([]);
  /** Goes up when files came, went or changed on disk. */
  const [treeVersion, setTreeVersion] = useState(0);
  const [members, setMembers] = useState<Member[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const known = useRef(false);
  const symbols = useRef<Symbols | null>(null);
  const [file, setFile] = usePersisted<string | null>(`ool.file.${projectId}`, null);
  const [tabs, setTabs] = usePersisted<string[]>(`ool.tabs.${projectId}`, []);

  const loadProject = useCallback(async () => {
    try {
      const p = await get<ProjectInfo>(`/api/projects/${projectId}`);
      const has = (path: string | null) => p.tree.some((e) => e.path === path);
      known.current = true;
      setProject(p);
      setTree(p.tree);
      setMembers(p.members);
      document.title = `${p.name} · Open-OverLeaf`;
      setFile((f) => (has(f) ? f : has(p.mainFile) ? p.mainFile : (p.tree.find((e) => e.text)?.path ?? null)));
      return p;
    } catch (e) {
      // Without a connection, what is on the screen stays there.
      if (isOffline(e) && known.current) return null;
      setLoadError((e as Error).message);
      return null;
    }
  }, [projectId]);
  const loadTree = useCallback(() => get<TreeEntry[]>(`/api/projects/${projectId}/tree`).then(setTree, quiet), [projectId]);
  const loadMembers = useCallback(() => get<Member[]>(`/api/projects/${projectId}/members`).then(setMembers, quiet), [projectId]);
  const loadComments = useCallback(() => get<Comment[]>(`/api/projects/${projectId}/comments`).then(setComments, quiet), [projectId]);
  const loadSync = useCallback(() => get<SyncStatus>(`/api/projects/${projectId}/sync`).then(setSync, quiet), [projectId]);
  const loadSymbols = useCallback(() => get<Symbols>(`/api/projects/${projectId}/symbols`).then((s) => void (symbols.current = s), quiet), [projectId]);

  // The open file always has a tab, and files that are gone lose theirs.
  useEffect(() => {
    if (file) setTabs((t) => (t.includes(file) ? t : [...t, file]));
  }, [file]);
  useEffect(() => {
    const here = (p: string) => tree.some((e) => e.path === p);
    if (project) setTabs((t) => (t.every(here) ? t : t.filter(here)));
  }, [tree, project]);
  const closeTab = (p: string) => {
    const i = tabs.indexOf(p);
    const rest = tabs.filter((x) => x !== p);
    setTabs(rest);
    if (p === file) setFile(rest[Math.min(i, rest.length - 1)] ?? null);
  };
  const moveTab = (from: string, to: string) =>
    setTabs((t) => {
      const rest = t.filter((x) => x !== from);
      rest.splice(t.indexOf(to), 0, from);
      return rest;
    });
  /** A file or a folder got another name. */
  const renamed = (from: string, to: string) => {
    const moved = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
    setFile((f) => f && moved(f));
    setTabs((t) => t.map(moved));
  };
  /** Shows a message in place of the project. */
  const close = (why: string) => {
    setProject(null);
    setLoadError(why);
  };

  return {
    project,
    loadError,
    tree,
    treeVersion,
    filesChanged: () => setTreeVersion((n) => n + 1),
    members,
    comments,
    sync,
    setSync,
    symbols,
    file,
    setFile,
    tabs,
    closeTab,
    moveTab,
    renamed,
    close,
    loadProject,
    loadTree,
    loadMembers,
    loadComments,
    loadSync,
    loadSymbols,
  };
}
export type Paper = ReturnType<typeof useProject>;
