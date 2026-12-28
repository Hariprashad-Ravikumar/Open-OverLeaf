import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  del,
  get,
  patch,
  post,
  type Comment,
  type CompileResult,
  type LogEntry,
  type Member,
  type ProjectInfo,
  type Symbols,
  type SyncStatus,
  type TreeEntry,
} from '../api';
import { Link, navigate } from '../router';
import { Avatar, Icon, Logo, Menu, Modal, Spinner, toast, toastError, useTheme } from '../components/ui';
import { CodeEditor, type CodeEditorHandle, type EditorPrefs } from './CodeEditor';
import { FileTree } from './FileTree';
import { PdfViewer, type PdfBox } from './PdfViewer';
import { LogPanel } from './LogPanel';
import { HistoryView } from './HistoryView';
import { SyncDialog } from './SyncDialog';
import { ShareDialog } from './ShareDialog';
import { CommentsPanel } from './CommentsPanel';
import { ChangesList } from './ChangesList';
import { FormatBar } from './FormatBar';
import { SymbolPalette } from './SymbolPalette';
import { ReferencesDialog } from './ReferencesDialog';
import { AccessDialog } from './AccessDialog';
import { AssistDialog } from './AssistDialog';
import { ExplainDialog } from './ExplainDialog';
import type { Change } from '../../../shared/tracking';
import { ChatPanel } from './ChatPanel';
import { parseOutline } from './latex';
import type { Session } from '../main';

interface Presence {
  id: string;
  name: string;
  color: string;
  file?: string;
}

type View = 'split' | 'editor' | 'pdf';

function usePersisted<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key);
      return s === null ? initial : (JSON.parse(s) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T | ((p: T) => T)) =>
      setV((prev) => {
        const val = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        localStorage.setItem(key, JSON.stringify(val));
        return val;
      }),
    [key],
  );
  return [v, set];
}

function usePhone(): boolean {
  const query = '(max-width: 720px)';
  const [phone, setPhone] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

export default function EditorPage({ projectId, session }: { projectId: string; session: Session }) {
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tree, setTree] = useState<TreeEntry[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [presence, setPresence] = useState<Presence[]>([]);
  const [file, setFile] = usePersisted<string | null>(`ool.file.${projectId}`, null);
  const [compileState, setCompileState] = useState<'idle' | 'running'>('idle');
  const [result, setResult] = useState<CompileResult | null>(null);
  const [pdfBuild, setPdfBuild] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<'pdf' | 'logs'>('pdf');
  const phone = usePhone();
  const [wideView, setView] = usePersisted<View>('ool.view', 'split');
  /** A phone shows one thing at a time. */
  const view: View = phone && wideView === 'split' ? 'editor' : wideView;
  const [sideWidth, setSideWidth] = usePersisted('ool.sideWidth', 230);
  const [split, setSplit] = usePersisted('ool.split', 0.5);
  const [wideSide, setWideSide] = usePersisted('ool.showSide', true);
  const [phoneSide, setPhoneSide] = useState(false);
  const showSide = phone ? phoneSide : wideSide;
  const setShowSide = phone ? setPhoneSide : setWideSide;
  const [prefs, setPrefs] = usePersisted<EditorPrefs>('ool.prefs', { fontSize: 14, vim: false, wrap: true });
  const [autoCompile, setAutoCompile] = usePersisted('ool.autoCompile', true);
  const [stopOnError, setStopOnError] = usePersisted('ool.stopOnError', false);
  const [dialog, setDialog] = useState<null | 'sync' | 'share' | 'settings' | 'words' | 'refs' | 'access'>(null);
  const [visual, setVisual] = usePersisted('ool.visual', false);
  const [palette, setPalette] = usePersisted('ool.palette', false);
  const [onlyChapter, setOnlyChapter] = usePersisted(`ool.only.${projectId}`, false);
  const [pdfPart, setPdfPart] = useState(false);
  const [assist, setAssist] = useState<{ text: string; from: number; to: number } | null>(null);
  const [explain, setExplain] = useState<{ entry: LogEntry; from: number; to: number; text: string } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showComments, setShowComments] = useState(false);
  const [reviewTab, setReviewTab] = useState<'changes' | 'comments'>('changes');
  const [changes, setChanges] = useState<Change[]>([]);
  const [suggesting, setSuggesting] = usePersisted(`ool.suggesting.${projectId}`, false);
  const [showChat, setShowChat] = useState(false);
  const [chatVersion, setChatVersion] = useState(0);
  const [unread, setUnread] = useState(0);
  const showChatRef = useRef(false);
  showChatRef.current = showChat;
  const [comments, setComments] = useState<Comment[]>([]);
  const [draft, setDraft] = useState<{ file: string; anchor: string; quote: string } | null>(null);
  const [cursor, setCursor] = useState({ line: 1, column: 0 });
  const [connected, setConnected] = useState(true);
  const [text, setText] = useState('');
  const [highlight, setHighlight] = useState<{ boxes: PdfBox[]; nonce: number } | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const editor = useRef<CodeEditorHandle>(null);
  const symbolsRef = useRef<Symbols | null>(null);
  const pendingLine = useRef<number | null>(null);
  const eventsRef = useRef<WebSocket | null>(null);
  const autoTimer = useRef<number | null>(null);
  const lastEdit = useRef(0);
  const compiling = useRef(false);
  const textChangedSinceCompile = useRef(false);

  const readOnly = project?.role === 'viewer';
  const isReviewer = project?.role === 'reviewer';
  /** Reviewers can type, but only as suggestions; everything else that changes the project is closed to them. */
  const locked = readOnly || isReviewer;
  const mustSuggest = isReviewer || !!project?.trackAll;
  const tracking = !readOnly && (mustSuggest || suggesting);
  const meRef = useRef<string | undefined>(undefined);
  meRef.current = project?.me.id;
  const fileEntry = tree.find((e) => e.path === file);

  // ------------------------------------------------------------ loading
  const loadProject = useCallback(async () => {
    try {
      const p = await get<ProjectInfo>(`/api/projects/${projectId}`);
      setProject(p);
      setTree(p.tree);
      setMembers(p.members);
      document.title = `${p.name} · Open-OverLeaf`;
      setFile((f) =>
        f && p.tree.some((e) => e.path === f) ? f : p.tree.some((e) => e.path === p.mainFile) ? p.mainFile : (p.tree.find((e) => e.text)?.path ?? null),
      );
      return p;
    } catch (e) {
      setLoadError((e as Error).message);
      return null;
    }
  }, [projectId]);

  const loadTree = useCallback(
    () =>
      get<TreeEntry[]>(`/api/projects/${projectId}/tree`)
        .then(setTree)
        .catch(() => {}),
    [projectId],
  );
  const loadComments = useCallback(
    () =>
      get<Comment[]>(`/api/projects/${projectId}/comments`)
        .then(setComments)
        .catch(() => {}),
    [projectId],
  );
  const loadSymbols = useCallback(
    () =>
      get<Symbols>(`/api/projects/${projectId}/symbols`)
        .then((s) => (symbolsRef.current = s))
        .catch(() => {}),
    [projectId],
  );
  const loadSync = useCallback(
    () =>
      get<SyncStatus>(`/api/projects/${projectId}/sync`)
        .then(setSync)
        .catch(() => {}),
    [projectId],
  );

  useEffect(() => {
    loadProject().then((p) => {
      if (!p) return;
      loadComments();
      loadSymbols();
      if (p.remote) loadSync();
      get<CompileResult | null>(`/api/projects/${projectId}/compile`).then((r) => {
        if (r) {
          setResult(r);
          if (r.pdf) setPdfBuild(r.buildId);
        } else if (p.lastCompile?.pdf) setPdfBuild(p.lastCompile.buildId);
        else compile();
      });
    });
  }, [projectId]);

  // ------------------------------------------------------------ live events
  useEffect(() => {
    let closed = false;
    let retry = 0;
    let ws: WebSocket;
    const open = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/events/${projectId}`);
      eventsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        ws.send(JSON.stringify({ type: 'focus', file }));
      };
      ws.onmessage = (m) => {
        const ev = JSON.parse(m.data);
        switch (ev.type) {
          case 'presence':
            setPresence(ev.users);
            break;
          case 'tree':
            loadTree();
            loadSymbols();
            break;
          case 'renamed':
            setFile((f) => (f === ev.from ? ev.to : f && f.startsWith(ev.from + '/') ? ev.to + f.slice(ev.from.length) : f));
            break;
          case 'settings':
            loadProject();
            break;
          case 'members':
            get<Member[]>(`/api/projects/${projectId}/members`)
              .then(setMembers)
              .catch(() => {});
            break;
          case 'comments':
            loadComments();
            break;
          case 'chat':
            setChatVersion((v) => v + 1);
            if (!showChatRef.current && ev.from !== meRef.current) setUnread((n) => n + 1);
            break;
          case 'notice':
            toast(ev.text, 'info', 9000);
            break;
          case 'pushed':
            toast(`${ev.by} pushed changes with git`);
            break;
          case 'compile':
            // Someone's one-chapter preview is theirs alone.
            if (ev.part) break;
            if (ev.state === 'partial') {
              setPdfPart(false);
              setPdfBuild(ev.buildId);
            } else if (ev.state === 'running') setCompileState('running');
            else {
              setCompileState('idle');
              // Someone else's compile also refreshes our preview.
              if (!compiling.current && !onlyRef.current)
                get<CompileResult>(`/api/projects/${projectId}/compile`).then((r) => r && (setResult(r), r.pdf && setPdfBuild(r.buildId)));
            }
            break;
          case 'sync':
            setSyncBusy(ev.state === 'running');
            if (ev.state === 'idle') loadSync();
            break;
          case 'history':
            loadSync();
            break;
        }
      };
      ws.onclose = (e) => {
        if (closed) return;
        if (e.code === 4403) {
          toast('Your access to this project changed.', 'error');
          navigate('/');
          return;
        }
        setTimeout(open, Math.min(10_000, 500 * 2 ** retry++));
      };
    };
    open();
    const ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('{"type":"ping"}'), 25_000);
    return () => {
      closed = true;
      clearInterval(ping);
      ws?.close();
    };
  }, [projectId]);

  useEffect(() => {
    setChanges([]);
    const ws = eventsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'focus', file }));
  }, [file]);

  // ------------------------------------------------------------ compile
  const compile = useCallback(async () => {
    if (compiling.current) return;
    compiling.current = true;
    textChangedSinceCompile.current = false;
    setCompileState('running');
    try {
      const only = onlyRef.current && fileRef.current && /\.(tex|ltx)$/i.test(fileRef.current) ? fileRef.current : undefined;
      const r = await post<CompileResult>(`/api/projects/${projectId}/compile`, { stopOnError, only });
      setResult(r);
      lastDuration.current = r.durationMs;
      setPdfPart(!!r.part);
      if (r.pdf) setPdfBuild(r.buildId);
      const errors = r.entries.filter((e) => e.severity === 'error').length;
      if (r.status === 'error' || r.status === 'timeout') setRightTab('logs');
      else if (errors === 0 && rightTab === 'logs' && r.status === 'success') setRightTab('pdf');
    } catch (e) {
      toastError(e);
    } finally {
      compiling.current = false;
      setCompileState('idle');
      if (textChangedSinceCompile.current && autoCompileRef.current) scheduleAuto();
    }
  }, [projectId, stopOnError, rightTab]);

  const onlyRef = useRef(onlyChapter);
  onlyRef.current = onlyChapter;
  const fileRef = useRef(file);
  fileRef.current = file;
  const lastDuration = useRef(0);
  const compileRef = useRef(compile);
  compileRef.current = compile;
  const autoCompileRef = useRef(autoCompile);
  autoCompileRef.current = autoCompile;

  const scheduleAuto = () => {
    if (autoTimer.current) clearTimeout(autoTimer.current);
    // A document that compiles quickly can follow the typing more closely.
    const wait = lastDuration.current && lastDuration.current < 2500 ? 700 : 1500;
    autoTimer.current = window.setTimeout(() => {
      if (Date.now() - lastEdit.current >= wait - 100) compileRef.current();
      else scheduleAuto();
    }, wait);
  };

  const onText = useCallback((t: string, initial: boolean) => {
    setText((prev) => {
      if (!initial && prev !== t) {
        lastEdit.current = Date.now();
        textChangedSinceCompile.current = true;
        if (autoCompileRef.current && !compiling.current) scheduleAuto();
      }
      return t;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key === 's')) {
        e.preventDefault();
        compileRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ------------------------------------------------------------ navigation helpers
  const openFile = useCallback(
    (path: string, line?: number) => {
      if (path === file) {
        if (line) editor.current?.gotoLine(line);
        return;
      }
      pendingLine.current = line ?? null;
      setFile(path);
    },
    [file],
  );

  useEffect(() => {
    // After a new file opens, jump to the requested line once the text has loaded.
    if (pendingLine.current && text) {
      const l = pendingLine.current;
      pendingLine.current = null;
      setTimeout(() => editor.current?.gotoLine(l), 30);
    }
  }, [text]);

  const forwardSearch = async () => {
    if (!file) return;
    try {
      const boxes = await get<PdfBox[]>(
        `/api/projects/${projectId}/synctex/forward?file=${encodeURIComponent(file)}&line=${cursor.line}&column=${cursor.column}${pdfPart ? '&part=1' : ''}`,
      );
      if (!boxes.length) return toast('That line is not in the PDF. Compile first, or move to a line with text.');
      setRightTab('pdf');
      if (view === 'editor') setView(phone ? 'pdf' : 'split');
      setHighlight({ boxes, nonce: Date.now() });
    } catch (e) {
      toastError(e);
    }
  };

  const backwardSearch = async (page: number, x: number, y: number) => {
    try {
      const r = await get<{ file: string; line: number } | null>(
        `/api/projects/${projectId}/synctex/backward?page=${page}&x=${x}&y=${y}${pdfPart ? '&part=1' : ''}`,
      );
      if (r) {
        if (view === 'pdf') setView(phone ? 'editor' : 'split');
        openFile(r.file, r.line);
      }
    } catch (e) {
      toastError(e);
    }
  };

  const startComment = () => {
    const a = editor.current?.commentAnchor();
    if (!a || !file) return toast('Select some text first, then add a comment.');
    setDraft({ file, ...a });
    setReviewTab('comments');
    setShowComments(true);
  };

  const startAssist = () => {
    const ed = editor.current;
    if (ed) setAssist({ text: ed.selection(), ...ed.selectionRange() });
  };

  const explainError = (entry: LogEntry) => {
    if (view === 'pdf') setView(phone ? 'editor' : 'split');
    openFile(entry.file!, entry.line!);
    setTimeout(
      () => {
        const r = editor.current?.lineRange(entry.line! - 8, entry.line! + 8);
        if (r) setExplain({ entry, ...r });
      },
      entry.file === file ? 0 : 900,
    );
  };

  const cite = (key: string) => {
    setDialog(null);
    const style = /\\usepackage(\[[^\]]*\])?\{[^}]*biblatex/.test(text) ? '\\autocite' : '\\cite';
    // Inside a \\cite{...} only the key is needed.
    setTimeout(() => editor.current?.insert(`${style}{${key}}`), 0);
  };

  // ------------------------------------------------------------ resizing
  const dragSide = (e: React.MouseEvent) => {
    const startX = e.clientX;
    const start = sideWidth;
    const move = (ev: MouseEvent) => setSideWidth(Math.max(160, Math.min(480, start + ev.clientX - startX)));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const workRef = useRef<HTMLDivElement>(null);
  const dragSplit = (e: React.MouseEvent) => {
    e.preventDefault();
    const rect = workRef.current!.getBoundingClientRect();
    const move = (ev: MouseEvent) => setSplit(Math.max(0.2, Math.min(0.8, (ev.clientX - rect.left) / rect.width)));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const openThreads = comments.filter((c) => c.id === c.threadId && !c.resolved).length;
  const outline = useMemo(() => (file && /\.(tex|ltx)$/.test(file) ? parseOutline(text) : []), [text, file]);
  const errorCount = result?.entries.filter((e) => e.severity === 'error').length ?? 0;
  const warnCount = result?.entries.filter((e) => e.severity === 'warning').length ?? 0;
  const dirty = useMemo(() => new Set(sync?.changes.map((c) => c.path) ?? []), [sync]);
  const others = presence.filter((p) => p.id !== project?.me.id);

  if (loadError)
    return (
      <div className="center-page">
        <div className="card">
          <h2>Could not open the project</h2>
          <p>{loadError}</p>
          <Link to="/">Back to projects</Link>
        </div>
      </div>
    );
  if (!project)
    return (
      <div className="center-page">
        <Spinner size={22} />
      </div>
    );

  const pdfUrl = pdfBuild ? `/api/projects/${projectId}/output.pdf?build=${pdfBuild}${pdfPart ? '&part=1' : ''}` : null;
  const showEditor = view !== 'pdf';
  const showPdf = view !== 'editor';

  return (
    <div className="editor-page">
      <header className="editor-header">
        <Link to="/" className="brand" title="All projects">
          <Logo size={24} />
        </Link>
        {editingName && !readOnly ? (
          <input
            className="name-input"
            autoFocus
            defaultValue={project.name}
            onBlur={async (e) => {
              setEditingName(false);
              const name = e.target.value.trim();
              if (name && name !== project.name) {
                await patch(`/api/projects/${projectId}`, { name }).catch(toastError);
                loadProject();
              }
            }}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        ) : (
          <button className="project-title" onClick={() => !locked && setEditingName(true)} title={locked ? project.name : 'Rename project'}>
            {project.name}
          </button>
        )}
        {readOnly && <span className="tag">read only</span>}
        <div className="compile-group">
          <button className="primary compile-btn" onClick={() => compile()} disabled={compileState === 'running'} title="Compile (Ctrl+Enter)">
            {compileState === 'running' ? <Spinner /> : <Icon name="play" size={14} />}
            {compileState === 'running' ? 'Compiling' : 'Compile'}
          </button>
          <Menu
            trigger={(open) => (
              <button className="primary compile-more" onClick={open} aria-label="Compile options">
                <Icon name="chevronDown" size={14} />
              </button>
            )}
          >
            {() => (
              <>
                <label className="menu-check">
                  <input type="checkbox" checked={autoCompile} onChange={(e) => setAutoCompile(e.target.checked)} /> Compile as I type
                </label>
                <label className="menu-check">
                  <input type="checkbox" checked={stopOnError} onChange={(e) => setStopOnError(e.target.checked)} /> Stop at the first error
                </label>
                <label className="menu-check" title="For documents split with \\include. Keeps page numbers, references and citations.">
                  <input
                    type="checkbox"
                    checked={onlyChapter}
                    onChange={(e) => {
                      setOnlyChapter(e.target.checked);
                      onlyRef.current = e.target.checked;
                      void compileRef.current();
                    }}
                  />{' '}
                  Only the chapter I have open
                </label>
                <button onClick={() => post(`/api/projects/${projectId}/compile/stop`)}>Stop compiling</button>
                <button
                  onClick={async () => {
                    await del(`/api/projects/${projectId}/cache`).catch(toastError);
                    compile();
                  }}
                >
                  Recompile from scratch
                </button>
              </>
            )}
          </Menu>
        </div>
        <div className="spacer" />
        <div className="presence">
          {others.slice(0, 5).map((p) => (
            <Avatar key={p.id} name={p.name} color={p.color} title={`${p.name}${p.file ? ` is in ${p.file}` : ''}`} />
          ))}
          {others.length > 5 && <span className="muted small">+{others.length - 5}</span>}
        </div>
        <div className="view-toggle seg small" role="group" aria-label="Layout">
          <button className={view === 'editor' ? 'active' : ''} onClick={() => setView('editor')} title="Editor only">
            <Icon name="edit" size={14} />
          </button>
          <button className={`phone-hide ${view === 'split' ? 'active' : ''}`} onClick={() => setView('split')} title="Editor and PDF">
            <Icon name="split" size={14} />
          </button>
          <button className={view === 'pdf' ? 'active' : ''} onClick={() => setView('pdf')} title="PDF only">
            <Icon name="pdf" size={14} />
          </button>
        </div>
        <button className={`ghost ${showComments ? 'on' : ''}`} onClick={() => setShowComments(!showComments)} title="Suggestions and comments">
          <Icon name="comment" /> <span className="label">Review</span>
          {openThreads + changes.length > 0 && <span className="count">{openThreads + changes.length}</span>}
        </button>
        <button
          className={`phone-hide ghost ${showChat ? 'on' : ''}`}
          onClick={() => {
            setShowChat(!showChat);
            setUnread(0);
          }}
          title="Chat"
        >
          <Icon name="chat" /> <span className="label">Chat</span>
          {unread > 0 && <span className="count">{unread}</span>}
        </button>
        <button className={`phone-hide ghost ${showHistory ? 'on' : ''}`} onClick={() => setShowHistory(!showHistory)} title="History">
          <Icon name="history" /> <span className="label">History</span>
        </button>
        <button className="ghost phone-hide" onClick={() => setDialog('sync')} title="GitHub sync">
          {syncBusy ? <Spinner /> : <Icon name="github" />} <span className="label">GitHub</span>
          {sync?.linked && sync.changes.length + sync.behind > 0 && <span className="count">{sync.changes.length + sync.behind}</span>}
        </button>
        <button className="ghost phone-hide" onClick={() => setDialog('share')} title="Share">
          <Icon name="share" /> <span className="label">Share</span>
        </button>
        <Menu
          align="right"
          trigger={(open) => (
            <button className="icon-btn" onClick={open} aria-label="Menu">
              <Icon name="menu" />
            </button>
          )}
        >
          {(close) => (
            <>
              {phone && (
                <>
                  <button onClick={() => (close(), setShowChat(!showChat), setUnread(0))}>
                    <Icon name="chat" /> Chat
                  </button>
                  <button onClick={() => (close(), setShowHistory(!showHistory))}>
                    <Icon name="history" /> History
                  </button>
                  <button onClick={() => (close(), setDialog('sync'))}>
                    <Icon name="github" /> GitHub
                  </button>
                  <button onClick={() => (close(), setDialog('share'))}>
                    <Icon name="share" /> Share
                  </button>
                </>
              )}
              <button onClick={() => (close(), setDialog('settings'))}>
                <Icon name="settings" /> Settings
              </button>
              <button onClick={() => (close(), setDialog('refs'))}>
                <Icon name="book" /> References
              </button>
              <button onClick={() => (close(), setDialog('access'))}>
                <Icon name="terminal" /> Git clone and folder sync
              </button>
              <button onClick={() => (close(), setDialog('words'))}>
                <Icon name="list" /> Word count
              </button>
              <a href={`/api/projects/${projectId}/download.zip`} onClick={close}>
                <Icon name="download" /> Download source (.zip)
              </a>
              {pdfBuild && (
                <a href={`/api/projects/${projectId}/output.pdf?download=1`} onClick={close}>
                  <Icon name="download" /> Download PDF
                </a>
              )}
              <button onClick={() => (close(), toggleTheme())}>
                <Icon name={theme === 'dark' ? 'sun' : 'moon'} /> {theme === 'dark' ? 'Light theme' : 'Dark theme'}
              </button>
              <button onClick={() => (close(), navigate('/'))}>
                <Icon name="arrowLeft" /> All projects
              </button>
            </>
          )}
        </Menu>
      </header>

      {sync?.merging && (
        <div className="banner warn">
          <Icon name="alert" /> A GitHub merge is waiting for you. {sync.conflicts.length === 1 ? '1 file needs' : `${sync.conflicts.length} files need`} a
          decision.
          <button className="small" onClick={() => setDialog('sync')}>
            Resolve
          </button>
        </div>
      )}
      {!connected && (
        <div className="banner info">
          <Spinner /> Reconnecting. Your typing is kept and will sync when the connection is back.
        </div>
      )}

      <div className="editor-body">
        {showSide && (
          <aside className="sidebar" style={{ width: sideWidth }}>
            <FileTree
              projectId={projectId}
              tree={tree}
              current={file}
              mainFile={project.mainFile}
              readOnly={locked}
              dirtyPaths={dirty}
              onOpen={(p) => (setPhoneSide(false), openFile(p))}
              onSetMain={async (p) => {
                await patch(`/api/projects/${projectId}`, { mainFile: p }).catch(toastError);
                loadProject();
              }}
            />
            {outline.length > 0 && (
              <div className="outline">
                <div className="panel-head">
                  <span>Outline</span>
                </div>
                <div className="outline-body">
                  {outline.map((o, i) => (
                    <button
                      key={i}
                      className={`outline-item lvl${o.level} ${cursor.line >= o.line && (outline[i + 1]?.line ?? Infinity) > cursor.line ? 'here' : ''}`}
                      onClick={() => editor.current?.gotoLine(o.line, false)}
                    >
                      {o.title}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
        {showSide && <div className="resizer" onMouseDown={dragSide} />}

        <div className="workspace" ref={workRef}>
          {showHistory ? (
            <HistoryView projectId={projectId} readOnly={locked} onClose={() => setShowHistory(false)} />
          ) : (
            <>
              {showEditor && (
                <div className="editor-pane" style={{ flexBasis: showPdf ? `${split * 100}%` : '100%' }}>
                  <div className="editor-tabbar">
                    <button
                      className="icon-btn"
                      onClick={() => setShowSide(!showSide)}
                      title={showSide ? 'Hide files' : 'Show files'}
                      aria-label="Toggle file panel"
                    >
                      <Icon name={showSide ? 'chevronLeft' : 'chevronRight'} size={14} />
                    </button>
                    <span className="crumbs">{file ?? 'No file open'}</span>
                    <div className="spacer" />
                    {fileEntry?.text && (
                      <>
                        {!readOnly && (
                          <select
                            className={`mode-select ${tracking ? 'suggesting' : ''}`}
                            value={tracking ? 'suggest' : 'edit'}
                            disabled={mustSuggest}
                            title={
                              isReviewer
                                ? 'You can suggest changes in this project'
                                : project.trackAll
                                  ? 'Track changes is on for everyone in this project'
                                  : 'Edit directly, or suggest changes for others to accept'
                            }
                            aria-label="Editing mode"
                            onChange={(e) => setSuggesting(e.target.value === 'suggest')}
                          >
                            <option value="edit">Editing</option>
                            <option value="suggest">Suggesting</option>
                          </select>
                        )}
                        <button className="ghost small" onClick={startComment} title="Comment on the selection (Ctrl+Shift+C)">
                          <Icon name="comment" size={14} /> Comment
                        </button>
                        <button className="ghost small" onClick={forwardSearch} title="Show this line in the PDF">
                          <Icon name="arrowRight" size={14} /> PDF
                        </button>
                      </>
                    )}
                  </div>
                  {fileEntry?.text && !readOnly && /\.(tex|ltx)$/i.test(file ?? '') && (
                    <FormatBar
                      visual={visual}
                      palette={palette}
                      ai={project.ai}
                      onVisual={setVisual}
                      onWrap={(a, b) => editor.current?.wrap(a, b)}
                      onPalette={() => setPalette(!palette)}
                      onReferences={() => setDialog('refs')}
                      onAssist={startAssist}
                    />
                  )}
                  <div className="editor-main">
                    {file && fileEntry?.text ? (
                      <CodeEditor
                        key={file}
                        ref={editor}
                        projectId={projectId}
                        path={file}
                        readOnly={readOnly}
                        user={{ id: project.me.id, name: project.me.name, color: project.me.color }}
                        tracking={tracking}
                        colorOf={(id) => members.find((m) => m.id === id)?.color ?? '#64748b'}
                        onChanges={setChanges}
                        prefs={prefs}
                        visual={visual && /\.(tex|ltx)$/i.test(file)}
                        files={() => tree.map((e) => e.path)}
                        symbols={{ get: () => symbolsRef.current }}
                        entries={result?.entries ?? []}
                        comments={comments}
                        onCompile={() => compileRef.current()}
                        onComment={startComment}
                        onCursor={(line, column) => setCursor({ line, column })}
                        onText={onText}
                        onStatus={setConnected}
                        onGone={(reason) => {
                          toast(reason);
                          setFile(project.mainFile);
                        }}
                      />
                    ) : file && fileEntry ? (
                      <FilePreview projectId={projectId} path={file} />
                    ) : (
                      <div className="pdf-empty">Pick a file on the left.</div>
                    )}
                    {showComments && (
                      <CommentsPanel
                        projectId={projectId}
                        comments={comments}
                        currentFile={file}
                        draft={draft}
                        meId={project.me.id}
                        canResolve={!readOnly}
                        isOwner={project.role === 'owner'}
                        tab={reviewTab}
                        onTab={setReviewTab}
                        suggestionCount={changes.length}
                        suggestions={
                          <ChangesList
                            projectId={projectId}
                            file={file}
                            changes={changes}
                            members={members}
                            meId={project.me.id}
                            canDecide={!locked}
                            readOnly={readOnly}
                            version={comments.length}
                            onSettle={(ids, accept) => editor.current?.settle(ids, accept)}
                            onFocus={(c) => editor.current?.selectRange(c.from, c.to)}
                            onOpenFile={(p) => openFile(p)}
                          />
                        }
                        onCancelDraft={() => setDraft(null)}
                        onClose={() => setShowComments(false)}
                        onFocusThread={(c) => {
                          const go = () => {
                            const r = editor.current?.resolveAnchor(c.anchor);
                            if (r) editor.current?.selectRange(r.from, r.to);
                          };
                          if (c.file !== file) {
                            setFile(c.file);
                            setTimeout(go, 600);
                          } else go();
                        }}
                      />
                    )}
                    {showChat && <ChatPanel projectId={projectId} version={chatVersion} meId={project.me.id} onClose={() => setShowChat(false)} />}
                  </div>
                  {palette && fileEntry?.text && !readOnly && (
                    <SymbolPalette onInsert={(t) => editor.current?.insertMath(t)} onClose={() => setPalette(false)} />
                  )}
                </div>
              )}
              {showEditor && showPdf && <div className="resizer vertical" onMouseDown={dragSplit} />}
              {showPdf && (
                <div className="preview-pane">
                  <div className="preview-tabs">
                    <button className={rightTab === 'pdf' ? 'active' : ''} onClick={() => setRightTab('pdf')}>
                      <Icon name="pdf" size={14} /> PDF
                    </button>
                    <button className={rightTab === 'logs' ? 'active' : ''} onClick={() => setRightTab('logs')}>
                      <Icon name="log" size={14} /> Logs
                      {errorCount > 0 && <span className="count error">{errorCount}</span>}
                      {errorCount === 0 && warnCount > 0 && <span className="count warning">{warnCount}</span>}
                    </button>
                    <div className="spacer" />
                    {result && compileState === 'idle' && (
                      <span className={`compile-status ${result.status}`}>
                        {result.status === 'success'
                          ? result.part
                            ? 'This chapter only'
                            : 'Up to date'
                          : result.status === 'failure'
                            ? 'Compiled with errors'
                            : result.status === 'timeout'
                              ? 'Timed out'
                              : 'Failed'}
                      </span>
                    )}
                  </div>
                  <div className="preview-body">
                    <div style={{ display: rightTab === 'pdf' ? 'contents' : 'none' }}>
                      <PdfViewer
                        url={pdfUrl}
                        downloadUrl={`/api/projects/${projectId}/output.pdf?download=1`}
                        highlight={highlight}
                        onBackward={backwardSearch}
                        dark={theme === 'dark'}
                      />
                    </div>
                    {rightTab === 'logs' && (
                      <LogPanel
                        projectId={projectId}
                        result={result}
                        onExplain={project.ai && !readOnly ? explainError : undefined}
                        onJump={(f, l) => {
                          if (view === 'pdf') setView(phone ? 'editor' : 'split');
                          openFile(f, l);
                        }}
                        onClearCache={async () => {
                          await del(`/api/projects/${projectId}/cache`).catch(toastError);
                          compile();
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <footer className="status-bar">
        <span className={`conn ${connected ? 'ok' : 'down'}`}>{connected ? 'Connected' : 'Offline'}</span>
        {file && fileEntry?.text && (
          <span>
            Line {cursor.line}, column {cursor.column + 1}
          </span>
        )}
        <div className="spacer" />
        {sync?.linked && (
          <button className="link small" onClick={() => setDialog('sync')}>
            <Icon name="github" size={12} /> {sync.branch}
            {sync.changes.length > 0 && ` · ${sync.changes.length} uncommitted`}
            {sync.behind > 0 && ` · ${sync.behind} to pull`}
          </button>
        )}
        <span>{project.compiler}</span>
      </footer>

      {dialog === 'sync' && (
        <SyncDialog
          projectId={projectId}
          projectName={project.name}
          readOnly={locked}
          onClose={() => (setDialog(null), loadSync())}
          onOpenFile={(p) => (setDialog(null), openFile(p))}
          onStatus={setSync}
        />
      )}
      {dialog === 'share' && (
        <ShareDialog projectId={projectId} isOwner={project.role === 'owner'} members={members} meId={project.me.id} onClose={() => setDialog(null)} />
      )}
      {dialog === 'settings' && (
        <SettingsDialog
          project={project}
          tree={tree}
          prefs={prefs}
          setPrefs={setPrefs}
          readOnly={locked}
          onClose={() => setDialog(null)}
          onSaved={loadProject}
          session={session}
        />
      )}
      {dialog === 'refs' && (
        <ReferencesDialog
          projectId={projectId}
          symbols={symbolsRef.current}
          bibFiles={tree.filter((e) => /\.bib$/i.test(e.path)).map((e) => e.path)}
          readOnly={locked}
          onCite={cite}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'access' && <AccessDialog project={project} onClose={() => setDialog(null)} onSaved={loadProject} />}
      {assist && (
        <AssistDialog
          projectId={projectId}
          selected={assist.text}
          onApply={(t) => {
            editor.current?.suggest(assist.from, assist.to, t);
            setAssist(null);
            setReviewTab('changes');
            setShowComments(true);
          }}
          onClose={() => setAssist(null)}
        />
      )}
      {explain && (
        <ExplainDialog
          projectId={projectId}
          entry={explain.entry}
          lines={explain.text}
          onApply={(t) => {
            editor.current?.suggest(explain.from, explain.to, t);
            setExplain(null);
            setReviewTab('changes');
            setShowComments(true);
          }}
          onClose={() => setExplain(null)}
        />
      )}
      {dialog === 'words' && <WordCountDialog projectId={projectId} onClose={() => setDialog(null)} />}
    </div>
  );
}

function FilePreview({ projectId, path }: { projectId: string; path: string }) {
  const url = `/api/projects/${projectId}/raw?path=${encodeURIComponent(path)}`;
  if (/\.(png|jpe?g|gif|webp)$/i.test(path))
    return (
      <div className="file-preview">
        <img src={url} alt={path} />
      </div>
    );
  if (/\.pdf$/i.test(path))
    return (
      <div className="file-preview">
        <iframe title={path} src={url} />
      </div>
    );
  return (
    <div className="file-preview">
      <p>
        {path} is not a text file, so it does not open in the editor.{' '}
        <a href={`${url}&download=1`}>
          <Icon name="download" size={13} /> Download it
        </a>
      </p>
    </div>
  );
}

function SettingsDialog({
  project,
  tree,
  prefs,
  setPrefs,
  readOnly,
  onClose,
  onSaved,
}: {
  project: ProjectInfo;
  tree: TreeEntry[];
  prefs: EditorPrefs;
  setPrefs: (p: EditorPrefs) => void;
  readOnly: boolean;
  onClose: () => void;
  onSaved: () => void;
  session: Session;
}) {
  const texFiles = tree.filter((e) => e.type === 'file' && /\.(tex|ltx)$/i.test(e.path)).map((e) => e.path);
  const save = async (body: Record<string, unknown>) => {
    try {
      await patch(`/api/projects/${project.id}`, body);
      onSaved();
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <Modal title="Settings" onClose={onClose}>
      <h3>Project</h3>
      <div className="grid2">
        <label>
          Compiler
          <select value={project.compiler} disabled={readOnly} onChange={(e) => save({ compiler: e.target.value })}>
            <option value="pdflatex">pdfLaTeX</option>
            <option value="xelatex">XeLaTeX</option>
            <option value="lualatex">LuaLaTeX</option>
          </select>
        </label>
        <label>
          Main document
          <select value={project.mainFile} disabled={readOnly} onChange={(e) => save({ mainFile: e.target.value })}>
            {!texFiles.includes(project.mainFile) && <option value={project.mainFile}>{project.mainFile} (missing)</option>}
            {texFiles.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={project.trackAll} disabled={readOnly} onChange={(e) => save({ trackAll: e.target.checked })} /> Track changes for
        everyone: every edit becomes a suggestion
      </label>
      <p className="muted small">BibTeX and Biber run on their own when the document needs them, through latexmk.</p>
      <h3>Editor (this browser)</h3>
      <div className="grid2">
        <label>
          Font size
          <select value={prefs.fontSize} onChange={(e) => setPrefs({ ...prefs, fontSize: Number(e.target.value) })}>
            {[12, 13, 14, 15, 16, 18, 20].map((n) => (
              <option key={n} value={n}>
                {n}px
              </option>
            ))}
          </select>
        </label>
        <div>
          <label className="check">
            <input type="checkbox" checked={prefs.wrap} onChange={(e) => setPrefs({ ...prefs, wrap: e.target.checked })} /> Wrap long lines
          </label>
          <label className="check">
            <input type="checkbox" checked={prefs.vim} onChange={(e) => setPrefs({ ...prefs, vim: e.target.checked })} /> Vim keys
          </label>
        </div>
      </div>
      <h3>Shortcuts</h3>
      <table className="simple-table shortcuts">
        <tbody>
          {[
            ['Ctrl/Cmd + Enter, Ctrl/Cmd + S', 'Compile'],
            ['Ctrl/Cmd + B, Ctrl/Cmd + I', 'Bold, italic'],
            ['Ctrl/Cmd + /', 'Comment out lines'],
            ['Ctrl/Cmd + F', 'Find and replace'],
            ['Ctrl/Cmd + Shift + C', 'Add a review comment'],
            ['Ctrl + Space', 'Suggestions'],
            ['Double-click the PDF', 'Jump to the source'],
          ].map(([k, v]) => (
            <tr key={k}>
              <td>
                <kbd>{k}</kbd>
              </td>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

function WordCountDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [wc, setWc] = useState<{ words: number; headers: number; math: number; files: string[] } | null>(null);
  useEffect(() => {
    get(`/api/projects/${projectId}/wordcount`).then(setWc).catch(toastError);
  }, []);
  return (
    <Modal title="Word count" onClose={onClose}>
      {!wc ? (
        <Spinner />
      ) : (
        <>
          <div className="sync-cards">
            <div className="sync-card">
              <div className="big-num">{wc.words.toLocaleString()}</div>
              <div>words in the text</div>
            </div>
            <div className="sync-card">
              <div className="big-num">{wc.headers}</div>
              <div>words in headings</div>
            </div>
            <div className="sync-card">
              <div className="big-num">{wc.math}</div>
              <div>math blocks</div>
            </div>
          </div>
          <p className="muted small">
            Counted from the main document and every file it brings in with \input or \include: {wc.files.join(', ')}. Commands, comments and math are left out.
          </p>
        </>
      )}
    </Modal>
  );
}
