import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  del,
  get,
  patch,
  post,
  saveFile,
  type Comment,
  type CompileResult,
  type LogEntry,
  type Member,
  type ProjectInfo,
  type Symbols,
  type SyncStatus,
  type TreeEntry,
} from '../api';
import { live, useFile, useHere, type EventLink } from '../live';
import { navigate } from '../router';
import { heardWaiting } from '../components/WaitingList';
import { Icon, Modal, Spinner, askText, isMac, keys, toast, toastError, useTheme } from '../components/ui';
import { AccessDialog } from './AccessDialog';
import { AssistDialog } from './AssistDialog';
import { ChangesList } from './ChangesList';
import { ChatPanel } from './ChatPanel';
import { CodeEditor, type CodeEditorHandle, type EditorPrefs } from './CodeEditor';
import { CommentsPanel } from './CommentsPanel';
import { ExplainDialog } from './ExplainDialog';
import { FileTree } from './FileTree';
import { FormatBar, INSERTS } from './FormatBar';
import { LinkedBar, useLinks } from './LinkedFiles';
import { HistoryView } from './HistoryView';
import { Palette, type Command } from './Palette';
import { PdfPane } from './PdfPane';
import type { PdfBox } from './PdfViewer';
import { PhoneBar, Rail, type Panel, type RailItem } from './Rail';
import { ReferencesDialog } from './ReferencesDialog';
import { SearchPanel, type SearchHit } from './SearchPanel';
import { SettingsDialog, type SettingsTab } from './SettingsDialog';
import { ShareDialog } from './ShareDialog';
import { SubmitDialog } from './SubmitDialog';
import { SymbolPalette } from './SymbolPalette';
import { SyncDialog } from './SyncDialog';
import { Tabs } from './Tabs';
import { TopBar, type Presence, type View } from './TopBar';
import { dragger, usePersisted, usePhone } from './hooks';
import { usePlace } from './place';
import { parseOutline } from './latex';
import { Reply } from '../reply/Reply';
import type { Change } from '../../../shared/tracking';
import type { Session } from '../main';

const SOLO = __BROWSER_EDITION__;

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
  const [logs, setLogs] = useState(false);
  const phone = usePhone();
  const [wideView, setView] = usePersisted<View>('ool.view', 'split');
  /** A phone shows one thing at a time. */
  const view: View = phone && wideView === 'split' ? 'editor' : wideView;
  const [sideWidth, setSideWidth] = usePersisted('ool.sideWidth', 260);
  const [split, setSplit] = usePersisted('ool.split', 0.5);
  /** One panel at a time beside the text. A phone starts with none, since the panel covers the text there. */
  const [widePanel, setWidePanel] = usePersisted<Panel | null>('ool.panel', 'files');
  const [phonePanel, setPhonePanel] = useState<Panel | null>(null);
  const panel = phone ? phonePanel : widePanel;
  const setPanel = phone ? setPhonePanel : setWidePanel;
  const [tabs, setTabs] = usePersisted<string[]>(`ool.tabs.${projectId}`, []);
  const [prefs, setPrefs] = usePersisted<EditorPrefs>('ool.prefs', { fontSize: 14, vim: false, wrap: true });
  const [autoCompile, setAutoCompile] = usePersisted('ool.autoCompile', true);
  const [stopOnError, setStopOnError] = usePersisted('ool.stopOnError', false);
  const [dialog, setDialog] = useState<null | 'sync' | 'share' | 'words' | 'refs' | 'access' | 'submit'>(null);
  const [settings, setSettings] = useState<SettingsTab | null>(null);
  const [commands, setCommands] = useState<null | 'all' | 'only'>(null);
  const [visual, setVisual] = usePersisted('ool.visual', false);
  const [symbolBar, setSymbolBar] = usePersisted('ool.palette', false);
  const [onlyChapter, setOnlyChapter] = usePersisted(`ool.only.${projectId}`, false);
  const [pdfPart, setPdfPart] = useState(false);
  const [assist, setAssist] = useState<{ text: string; from: number; to: number } | null>(null);
  const [explain, setExplain] = useState<{ entry: LogEntry; from: number; to: number; text: string } | null>(null);
  /** What stands in place of the text and the PDF. */
  const [full, setFull] = useState<null | 'history' | 'reply'>(null);
  const showHistory = full === 'history';
  const setShowHistory = (on: boolean) => setFull(on ? 'history' : null);
  const [replyVersion, setReplyVersion] = useState(0);
  const [asked, setAsked] = useState(0);
  const [reviewTab, setReviewTab] = useState<'changes' | 'comments'>('changes');
  const [changes, setChanges] = useState<Change[]>([]);
  const [suggesting, setSuggesting] = usePersisted(`ool.suggesting.${projectId}`, false);
  const [chatVersion, setChatVersion] = useState(0);
  const [unread, setUnread] = useState(0);
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const [comments, setComments] = useState<Comment[]>([]);
  const [askedThread, setAskedThread] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ file: string; anchor: string; quote: string } | null>(null);
  const [cursor, setCursor] = useState({ line: 1, column: 0 });
  const [connected, setConnected] = useState(true);
  const [text, setText] = useState('');
  const [highlight, setHighlight] = useState<{ boxes: PdfBox[]; nonce: number } | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [treeVersion, setTreeVersion] = useState(0);
  const [theme, toggleTheme] = useTheme();
  const editor = useRef<CodeEditorHandle>(null);
  const symbolsRef = useRef<Symbols | null>(null);
  const eventsRef = useRef<EventLink | null>(null);
  const autoTimer = useRef<number | null>(null);
  const lastEdit = useRef(0);
  const compiling = useRef(false);
  const textChangedSinceCompile = useRef(false);

  const { problem: trouble } = useHere();
  const readOnly = project?.role === 'viewer';
  const isReviewer = project?.role === 'reviewer';
  /** Reviewers can type, but only as suggestions; everything else that changes the project is closed to them. */
  const locked = readOnly || isReviewer;
  /** Guests have no projects of their own, no GitHub and no tokens, so what needs those is left out. */
  const guest = !!project?.me.guest;
  const mustSuggest = isReviewer || !!project?.trackAll;
  const tracking = !readOnly && (mustSuggest || suggesting);
  const meRef = useRef<string | undefined>(undefined);
  meRef.current = project?.me.id;
  const fileEntry = tree.find((e) => e.path === file);
  const links = useLinks(projectId, treeVersion, tree);
  /** The open file is a copy from elsewhere, so it is not edited here. */
  const copied = links.at(file);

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
  const loaded = !!project;
  useEffect(() => {
    if (!loaded) return;
    let closed = false;
    let retry = 0;
    let ws: EventLink;
    let dropped = false;
    const open = () => {
      if (closed) return;
      ws = live.events(projectId);
      eventsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        ws.send(JSON.stringify({ type: 'focus', file: fileRef.current }));
        if (!dropped) return;
        // Catch up with what happened while the connection was gone.
        dropped = false;
        loadProject();
        loadTree();
        loadSymbols();
        loadComments();
        setTreeVersion((n) => n + 1);
        setChatVersion((v) => v + 1);
        setReplyVersion((v) => v + 1);
      };
      ws.onmessage = (m) => {
        const ev = JSON.parse(m.data);
        switch (ev.type) {
          case 'presence':
            setPresence(ev.users);
            break;
          case 'tree':
            loadTree();
            setTreeVersion((n) => n + 1);
            loadSymbols();
            break;
          case 'renamed': {
            const moved = (p: string) => (p === ev.from ? ev.to : p.startsWith(ev.from + '/') ? ev.to + p.slice(ev.from.length) : p);
            setFile((f) => f && moved(f));
            setTabs((t) => t.map(moved));
            break;
          }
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
          case 'reply':
            setReplyVersion((v) => v + 1);
            break;
          case 'chat':
            setChatVersion((v) => v + 1);
            if (panelRef.current !== 'chat' && ev.from !== meRef.current) setUnread((n) => n + 1);
            break;
          case 'waiting':
            heardWaiting(ev.item);
            break;
          case 'notice':
            toast(ev.text, 'info', 9000);
            break;
          case 'elsewhere':
            setProject(null);
            setLoadError('It is open in another tab. Close it there, then reload this page.');
            break;
          case 'gone':
            setProject(null);
            setLoadError('It was deleted in another tab.');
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
          toast('Your access changed. Open the project again.', 'error');
          navigate('/');
          return;
        }
        dropped = true;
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
  }, [projectId, loaded]);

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
      // With no PDF to show, the log is the useful thing to look at.
      if (r.status === 'error' || r.status === 'timeout') setLogs(true);
      else if (r.status === 'success' && errors === 0) setLogs(false);
    } catch (e) {
      toastError(e);
    } finally {
      compiling.current = false;
      setCompileState('idle');
      if (textChangedSinceCompile.current && autoCompileRef.current) scheduleAuto();
    }
  }, [projectId, stopOnError]);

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
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (!e.shiftKey && (key === 'enter' || key === 's')) {
        e.preventDefault();
        compileRef.current();
        // On a Mac, Control+K deletes to the end of the line.
      } else if (!e.shiftKey && key === 'k' && (isMac ? e.metaKey : e.ctrlKey)) {
        e.preventDefault();
        setCommands((c) => (c ? null : 'all'));
      } else if (e.shiftKey && key === 'f') {
        e.preventDefault();
        openPanelRef.current('search');
        setAsked((n) => n + 1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(
    () => () => {
      if (autoTimer.current) clearTimeout(autoTimer.current);
    },
    [],
  );

  // ------------------------------------------------------------ navigation helpers
  const openPanel = (p: Panel) => {
    setShowHistory(false);
    setPanel(p);
    if (p === 'chat') setUnread(0);
  };
  const openPanelRef = useRef(openPanel);
  openPanelRef.current = openPanel;
  /** Shows the text when only the PDF is on screen. */
  const showText = () => {
    setShowHistory(false);
    if (phone) setPhonePanel(null);
    if (view === 'pdf') setView(phone ? 'editor' : 'split');
  };
  const chooseView = (v: View) => {
    setShowHistory(false);
    if (phone) setPhonePanel(null);
    setView(v);
  };

  /** Does something in the text. A file that was closed, or hidden behind the PDF, needs a moment to open. */
  const inText = (act: (ed: CodeEditorHandle) => void, path: string | null | undefined = file) => {
    showText();
    if (!path) return;
    setFile(path);
    let tries = 60;
    const go = () => {
      const ed = editor.current;
      if (ed?.opened() === path) act(ed);
      else if (tries--) setTimeout(go, 50);
    };
    go();
  };
  const goTo = (path: string, line?: number) => inText((ed) => line && ed.gotoLine(line), path);
  const openHit = (h: SearchHit) => inText((ed) => ed.selectSpan(h.line, h.column, h.length), h.file);

  // The open file always has a tab; files that are gone lose theirs.
  useEffect(() => {
    if (file) setTabs((t) => (t.includes(file) ? t : [...t, file]));
  }, [file]);
  useEffect(() => {
    if (project) setTabs((t) => (t.every((p) => tree.some((e) => e.path === p)) ? t : t.filter((p) => tree.some((e) => e.path === p))));
  }, [tree, project]);
  const closeTab = (p: string) => {
    const i = tabs.indexOf(p);
    const rest = tabs.filter((x) => x !== p);
    setTabs(rest);
    if (p === file) setFile(rest[Math.min(i, rest.length - 1)] ?? null);
  };

  const forwardSearch = async () => {
    if (!file) return;
    try {
      const boxes = await get<PdfBox[]>(
        `/api/projects/${projectId}/synctex/forward?file=${encodeURIComponent(file)}&line=${cursor.line}&column=${cursor.column}${pdfPart ? '&part=1' : ''}`,
      );
      if (!boxes.length) return toast('That line is not in the PDF. Compile first, or move to a line with text.');
      setLogs(false);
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
        goTo(r.file, r.line);
      }
    } catch (e) {
      toastError(e);
    }
  };

  const showThread = (c: Comment) =>
    inText((ed) => {
      const r = ed.resolveAnchor(c.anchor);
      if (r) ed.selectRange(r.from, r.to);
    }, c.file);

  usePlace(loaded, async (p) => {
    if (p.open === 'share') return setDialog('share');
    if (p.open === 'chat') return openPanel('chat');
    const thread = p.thread && (await get<Comment[]>(`/api/projects/${projectId}/comments`).catch(() => [])).find((c) => c.id === p.thread);
    if (thread) {
      setAskedThread(thread.threadId);
      showThread(thread);
    } else if (p.file && tree.some((e) => e.path === p.file)) goTo(p.file);
    setReviewTab(p.open === 'suggestions' ? 'changes' : 'comments');
    openPanel('review');
  });

  const startComment = () => {
    const a = editor.current?.commentAnchor();
    if (!a || !file) return toast('Select some text first, then add a comment.');
    setDraft({ file, ...a });
    setReviewTab('comments');
    setPanel('review');
  };

  const startAssist = () => {
    const ed = editor.current;
    if (ed) setAssist({ text: ed.selection(), ...ed.selectionRange() });
  };

  const explainError = (entry: LogEntry) =>
    inText((ed) => {
      ed.gotoLine(entry.line!);
      const r = ed.lineRange(entry.line! - 8, entry.line! + 8);
      if (r) setExplain({ entry, ...r });
    }, entry.file!);

  const cite = (key: string) => {
    setDialog(null);
    // From a .bib file or a picture, the main document is where a citation can go.
    inText((ed) => ed.cite(key), isTex ? file : project?.mainFile);
  };

  // Suggestions in the other files count too.
  const [elsewhere, setElsewhere] = useState(0);
  useEffect(() => {
    get<{ path: string; count: number }[]>(`/api/projects/${projectId}/changes`).then(
      (list) => setElsewhere(list.reduce((n, c) => (c.path === file ? n : n + c.count), 0)),
      () => {},
    );
  }, [projectId, file, treeVersion, changes.length]);

  const reviewSuggestion = () => {
    setReviewTab('changes');
    setPanel('review');
  };

  const rename = async () => {
    const name = (await askText({ title: 'Rename the project', label: 'Name', value: project?.name, action: 'Rename' }))?.trim();
    if (!name || name === project?.name) return;
    await patch(`/api/projects/${projectId}`, { name }).catch(toastError);
    loadProject();
  };
  const copyProject = async () => {
    try {
      const { id } = await post<{ id: string }>(`/api/projects/${projectId}/copy`, { name: `${project?.name} (copy)` });
      toast('Copy made', 'success', 7000, { label: 'Open it', run: () => navigate(`/project/${id}`) });
    } catch (e) {
      toastError(e);
    }
  };
  const compileClean = async () => {
    await del(`/api/projects/${projectId}/cache`).catch(toastError);
    compile();
  };
  // The link has to be in the page for its click to be noticed.
  const download = (url: string) => {
    const a = document.createElement('a');
    a.href = url;
    document.body.append(a);
    a.click();
    a.remove();
  };

  // The projects page shows the top of the first page. A minute between pictures is plenty.
  const pictureAt = useRef(0);
  const savePicture = (page: HTMLCanvasElement) => {
    if (locked || pdfPart || Date.now() - pictureAt.current < 60_000) return;
    pictureAt.current = Date.now();
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 400;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx || !page.width) return;
    ctx.imageSmoothingQuality = 'high';
    const white = () => {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
    };
    // Paper has wide margins. A small copy shows where the text is, and the picture is cut close to it.
    white();
    const scale = Math.min(c.width / page.width, c.height / page.height);
    const [w, h] = [Math.floor(page.width * scale), Math.floor(page.height * scale)];
    ctx.drawImage(page, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    let [left, top, right] = [w, h, 0];
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] + px[i + 1] + px[i + 2] > 660) continue;
      const x = (i / 4) % w;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, Math.floor(i / 4 / w));
    }
    if (right <= left) [left, top, right] = [0, 0, w];
    const pad = w * 0.05;
    const cut = Math.min(page.width, Math.max((right - left + 2 * pad) / scale, page.width * 0.55));
    const x = Math.max(0, Math.min((left + right) / 2 / scale - cut / 2, page.width - cut));
    const y = Math.max(0, (top - pad) / scale);
    // A slide is wider than it is tall, and the picture ends where the slide does.
    if ((cut * c.height) / c.width > page.height - y) c.height = Math.round(((page.height - y) * c.width) / cut);
    white();
    ctx.drawImage(page, x, y, cut, (cut * c.height) / c.width, 0, 0, c.width, c.height);
    c.toBlob((b) => b && void api('PUT', `/api/projects/${projectId}/thumb`, b, { raw: true }).catch(() => {}), 'image/webp', 0.82);
  };

  // ------------------------------------------------------------ resizing
  const bodyRef = useRef<HTMLDivElement>(null);
  const workRef = useRef<HTMLDivElement>(null);
  const dragSide = (e: React.PointerEvent) => {
    const left = e.clientX - sideWidth;
    dragger((x) => setSideWidth(Math.round(Math.max(200, Math.min(520, x - left)))))(e);
  };
  const dragSplit = (e: React.PointerEvent) => {
    const rect = workRef.current!.getBoundingClientRect();
    dragger((x) => setSplit(Math.max(0.22, Math.min(0.78, (x - rect.left) / rect.width))))(e);
  };

  const openThreads = comments.filter((c) => c.id === c.threadId && !c.resolved).length;
  const outline = useMemo(() => (file && /\.(tex|ltx)$/.test(file) ? parseOutline(text) : []), [text, file]);
  const errorCount = result?.entries.filter((e) => e.severity === 'error').length ?? 0;
  const dirty = useMemo(() => new Set(sync?.linked ? sync.changes.map((c) => c.path) : []), [sync]);
  const others = presence.filter((p) => p.id !== project?.me.id);

  const isTex = !!file && /\.(tex|ltx)$/i.test(file);
  const errorFiles = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of result?.entries ?? []) if (e.severity === 'error' && e.file) m.set(e.file, (m.get(e.file) ?? 0) + 1);
    return m;
  }, [result]);
  /** The headings the cursor is under. */
  const trail = useMemo(() => {
    const out: typeof outline = [];
    for (const o of outline) {
      if (o.line > cursor.line) break;
      while (out.length && out[out.length - 1].level >= o.level) out.pop();
      out.push(o);
    }
    return out;
  }, [outline, cursor.line]);

  if (loadError)
    return (
      <div className="center-page">
        <div className="empty">
          <Icon name="alert" size={34} />
          <b>This project could not be opened</b>
          <p>{loadError}</p>
          <button onClick={() => navigate('/')}>Back to projects</button>
        </div>
      </div>
    );
  if (!project)
    return (
      <div className="center-page">
        <Spinner size={22} />
      </div>
    );

  const showEditor = view !== 'pdf';
  const showPdf = view !== 'editor';
  const suggested = changes.length + elsewhere;
  const waiting = openThreads + suggested;
  const toSync = sync?.linked ? sync.changes.length + sync.behind : 0;
  const zipUrl = `/api/projects/${projectId}/download.zip`;
  const pdfUrl = `/api/projects/${projectId}/output.pdf?download=1`;

  const exportAs = async (to: string) => {
    toast('Converting the document');
    await saveFile(`/api/projects/${projectId}/export?to=${to}`).then((name) => toast(`Saved ${name}`, 'success'), toastError);
  };

  const togglePanel = (p: Panel) => (panel === p && !full ? setPanel(null) : openPanel(p));
  const railItems: RailItem[] = [
    { id: 'files', icon: 'files', label: 'Files', on: !full && panel === 'files', onClick: () => togglePanel('files') },
    { id: 'search', icon: 'search', label: 'Search', on: !full && panel === 'search', shortcut: 'Mod+Shift+F', onClick: () => togglePanel('search') },
    {
      id: 'review',
      icon: 'comment',
      label: 'Suggestions and comments',
      on: !full && panel === 'review',
      count: waiting,
      onClick: () => togglePanel('review'),
    },
    { id: 'chat', icon: 'chat', label: 'Chat', on: !full && panel === 'chat', count: unread, onClick: () => togglePanel('chat') },
    { id: 'refs', icon: 'book', label: 'References', onClick: () => setDialog('refs') },
    { id: 'github', icon: syncBusy ? 'sync' : 'github', label: 'GitHub sync', count: toSync, busy: syncBusy, onClick: () => setDialog('sync') },
  ];
  // Without a server there is nobody else to talk to and nothing to sync with.
  const railTop = SOLO || guest ? railItems.filter((i) => i.id !== 'github' && (guest || i.id !== 'chat')) : railItems;
  const railBottom: RailItem[] = [
    { id: 'keys', icon: 'keyboard', label: 'Keyboard shortcuts', onClick: () => setSettings('keys') },
    { id: 'settings', icon: 'settings', label: 'Settings', onClick: () => setSettings('project') },
  ];

  const allCommands: Command[] = [
    { id: 'compile', group: 'Commands', icon: 'play', label: 'Compile', shortcut: 'Mod+Enter', words: 'build run pdf', run: () => compile() },
    { id: 'clean', group: 'Commands', icon: 'restore', label: 'Compile from scratch', words: 'clear cache delete aux clean', run: compileClean },
    {
      id: 'log',
      group: 'Commands',
      icon: 'log',
      label: 'Show the log',
      words: 'errors warnings problems',
      run: () => (view === 'editor' && chooseView('split'), setLogs(true)),
    },
    { id: 'jump', group: 'Commands', icon: 'arrowRight', label: 'Show this line in the PDF', words: 'synctex jump', run: forwardSearch },
    {
      id: 'find',
      group: 'Commands',
      icon: 'search',
      label: 'Search the whole project',
      shortcut: 'Mod+Shift+F',
      words: 'find replace',
      run: () => (openPanel('search'), setAsked((n) => n + 1)),
    },
    { id: 'files', group: 'Commands', icon: 'files', label: 'Show files and outline', run: () => openPanel('files') },
    { id: 'review', group: 'Commands', icon: 'comment', label: 'Show suggestions and comments', words: 'track changes review', run: () => openPanel('review') },
    { id: 'chat', group: 'Commands', icon: 'chat', label: 'Show the chat', run: () => openPanel('chat') },
    { id: 'history', group: 'Commands', icon: 'history', label: 'Show the history', words: 'versions restore diff', run: () => setShowHistory(true) },
    { id: 'refs', group: 'Commands', icon: 'book', label: 'Search references and cite', words: 'bibliography zotero doi arxiv', run: () => setDialog('refs') },
    {
      id: 'submit',
      group: 'Commands',
      icon: 'shield',
      label: 'Check before you submit',
      words: 'arxiv journal package accessibility alt text',
      run: () => setDialog('submit'),
    },
    {
      id: 'reply',
      group: 'Commands',
      icon: 'chat',
      label: 'Reply to reviewers',
      words: 'referee response letter rebuttal decision points',
      run: () => setFull('reply'),
    },
    { id: 'words', group: 'Commands', icon: 'list', label: 'Count words', run: () => setDialog('words') },
    { id: 'share', group: 'Commands', icon: 'share', label: 'Share the project', words: 'invite people members', run: () => setDialog('share') },
    { id: 'sync', group: 'Commands', icon: 'github', label: 'Sync with GitHub', words: 'git push pull commit', run: () => setDialog('sync') },
    {
      id: 'clone',
      group: 'Commands',
      icon: 'terminal',
      label: 'Work in your own tools',
      words: 'git clone folder sync token ai assistant mcp claude',
      run: () => setDialog('access'),
    },
    { id: 'zip', group: 'Commands', icon: 'download', label: 'Download the source (.zip)', run: () => download(zipUrl) },
    ...(pdfBuild ? [{ id: 'pdf', group: 'Commands', icon: 'download', label: 'Download the PDF', run: () => download(pdfUrl) }] : []),
    ...(session.status.tex.pandoc
      ? (
          [
            ['docx', 'Word (.docx)'],
            ['md', 'Markdown (.md)'],
            ['html', 'a web page (.html)'],
          ] as const
        ).map(([to, name]) => ({
          id: `as-${to}`,
          group: 'Commands',
          icon: 'download',
          label: `Download as ${name}`,
          words: 'export convert pandoc',
          run: () => void exportAs(to),
        }))
      : []),
    { id: 'v-editor', group: 'View', icon: 'edit', label: 'Editor only', run: () => chooseView('editor') },
    ...(phone ? [] : [{ id: 'v-split', group: 'View', icon: 'split', label: 'Editor and PDF', run: () => chooseView('split') }]),
    { id: 'v-pdf', group: 'View', icon: 'pdf', label: 'PDF only', run: () => chooseView('pdf') },
    { id: 'theme', group: 'View', icon: theme === 'dark' ? 'sun' : 'moon', label: theme === 'dark' ? 'Light theme' : 'Dark theme', run: toggleTheme },
    ...(isTex && !readOnly
      ? [
          {
            id: 'visual',
            group: 'View',
            icon: 'monitor',
            label: visual ? 'Show the LaTeX source' : 'Show formatted text',
            words: 'visual rich text',
            run: () => setVisual(!visual),
          },
          ...INSERTS.map(([icon, name, a, b]) => ({ id: `i-${name}`, group: 'Insert', icon, label: name, run: () => inText((ed) => ed.wrap(a, b)) })),
          { id: 'comment', group: 'Commands', icon: 'comment', label: 'Comment on the selection', shortcut: 'Mod+Shift+C', run: startComment },
          ...(locked || project.trackAll
            ? []
            : [
                {
                  id: 'mode',
                  group: 'Commands',
                  icon: 'edit',
                  label: tracking ? 'Edit directly' : 'Suggest instead of editing',
                  words: 'track changes suggesting editing mode',
                  run: () => setSuggesting(!tracking),
                },
              ]),
          { id: 'i-symbol', group: 'Insert', icon: 'sigma', label: 'Symbol', words: 'greek math', run: () => setSymbolBar(true) },
        ]
      : []),
    {
      id: 'settings',
      group: 'Settings',
      icon: 'settings',
      label: 'Project settings',
      words: 'compiler main document xelatex lualatex',
      run: () => setSettings('project'),
    },
    { id: 'prefs', group: 'Settings', icon: 'sliders', label: 'Editor settings', words: 'font size vim theme wrap', run: () => setSettings('editor') },
    { id: 'keys', group: 'Settings', icon: 'keyboard', label: 'Keyboard shortcuts', run: () => setSettings('keys') },
    { id: 'home', group: 'Settings', icon: 'arrowLeft', label: 'All projects', run: () => navigate('/') },
  ];

  const closed = SOLO ? ['chat', 'share', 'sync', 'clone'] : guest ? ['sync', 'clone'] : [];
  const commandList = allCommands.filter((c) => !closed.includes(c.id));

  const sidePanel = panel && (
    <aside
      className="pane side-pane"
      style={phone ? undefined : { width: sideWidth }}
      aria-label={{ files: 'Files', search: 'Search', review: 'Review', chat: 'Chat' }[panel]}
    >
      {panel === 'files' && (
        <>
          <FileTree
            projectId={projectId}
            tree={tree}
            current={file}
            mainFile={project.mainFile}
            readOnly={locked}
            dirtyPaths={dirty}
            links={links}
            onOpen={(p) => goTo(p)}
            onSetMain={async (p) => {
              await patch(`/api/projects/${projectId}`, { mainFile: p }).catch(toastError);
              loadProject();
            }}
          />
          {outline.length > 0 && (
            <div className="outline">
              <div className="panel-head">
                <h2>Outline</h2>
              </div>
              <div className="outline-body">
                {outline.map((o, i) => (
                  <button
                    key={i}
                    className={`outline-item lvl${o.level} ${trail[trail.length - 1] === o ? 'here' : ''}`}
                    aria-current={trail[trail.length - 1] === o ? 'location' : undefined}
                    onClick={() => inText((ed) => ed.gotoLine(o.line))}
                  >
                    {o.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      {panel === 'search' && (
        <SearchPanel
          projectId={projectId}
          readOnly={readOnly}
          suggesting={tracking}
          version={treeVersion}
          text={text}
          asked={asked}
          onOpen={openHit}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === 'review' && (
        <CommentsPanel
          projectId={projectId}
          comments={comments}
          members={members}
          asked={askedThread}
          currentFile={file}
          draft={draft}
          meId={project.me.id}
          canResolve={!readOnly}
          isOwner={project.role === 'owner'}
          tab={reviewTab}
          onTab={setReviewTab}
          suggestionCount={suggested}
          commentCount={openThreads}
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
              onSettle={(ids, accept) => {
                // On a phone the list covers the text and stays, so that the next one can be decided too.
                if (editor.current) editor.current.settle(ids, accept);
                else inText((ed) => ed.settle(ids, accept));
              }}
              onFocus={(c) => inText((ed) => ed.selectRange(c.from, c.to))}
              onOpenFile={(p) => goTo(p)}
            />
          }
          onCancelDraft={() => setDraft(null)}
          onClose={() => setPanel(null)}
          onFocusThread={showThread}
        />
      )}
      {panel === 'chat' && <ChatPanel projectId={projectId} version={chatVersion} members={members} meId={project.me.id} onClose={() => setPanel(null)} />}
    </aside>
  );

  const editorPane = (
    <section className="pane editor-pane" style={{ flexBasis: showPdf ? `${split * 100}%` : '100%' }} aria-label="Editor">
      {tabs.length > 0 && (
        <Tabs
          tabs={tabs}
          current={file}
          errors={errorFiles}
          onOpen={(p) => goTo(p)}
          onClose={closeTab}
          onMove={(from, to) =>
            setTabs((t) => {
              const rest = t.filter((x) => x !== from);
              rest.splice(t.indexOf(to), 0, from);
              return rest;
            })
          }
        />
      )}
      {fileEntry && copied && <LinkedBar link={copied} links={links} readOnly={locked} />}
      {fileEntry?.text && !readOnly && !copied && (
        <FormatBar
          tex={isTex}
          visual={visual}
          palette={symbolBar}
          ai={project.ai}
          onVisual={(on) => {
            setVisual(on);
            editor.current?.focus();
          }}
          onWrap={(a, b) => editor.current?.wrap(a, b)}
          onPalette={() => setSymbolBar(!symbolBar)}
          onReferences={() => setDialog('refs')}
          onAssist={startAssist}
          onUndo={() => editor.current?.undo()}
          onRedo={() => editor.current?.redo()}
        >
          <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={startComment} title="Comment on the selection" aria-label="Comment">
            <Icon name="comment" />
          </button>
          <select
            className={`mode-select ${tracking ? 'suggesting' : ''}`}
            value={tracking ? 'suggest' : 'edit'}
            disabled={mustSuggest}
            title={
              isReviewer
                ? 'You can suggest changes in this project'
                : project.trackAll
                  ? 'Suggesting is on for everyone in this project'
                  : 'Edit directly, or suggest changes for others to accept'
            }
            aria-label="Editing mode"
            onChange={(e) => setSuggesting(e.target.value === 'suggest')}
          >
            <option value="edit">Editing</option>
            <option value="suggest">Suggesting</option>
          </select>
        </FormatBar>
      )}
      <div className="editor-main">
        {file && fileEntry?.text ? (
          <CodeEditor
            // Someone whose rights changed starts again from the server's copy.
            key={`${file} ${readOnly}`}
            ref={editor}
            projectId={projectId}
            path={file}
            readOnly={readOnly || !!copied}
            user={{ id: project.me.id, name: project.me.name, color: project.me.color }}
            tracking={tracking}
            colorOf={(id) => members.find((m) => m.id === id)?.color ?? '#64748b'}
            onChanges={setChanges}
            prefs={prefs}
            visual={visual && isTex}
            files={() => tree.map((e) => e.path)}
            symbols={{ get: () => symbolsRef.current }}
            entries={result?.entries ?? []}
            comments={comments}
            onCompile={() => compileRef.current()}
            onComment={startComment}
            onAssist={project.ai ? startAssist : undefined}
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
          <div className="empty">
            <Icon name="file" size={34} />
            <b>No file is open</b>
            <p>Pick one from Files, or search for it.</p>
            <button onClick={() => setCommands('all')}>
              Open a file <kbd>{keys('Mod+K')}</kbd>
            </button>
          </div>
        )}
      </div>
      {symbolBar && fileEntry?.text && !readOnly && <SymbolPalette onInsert={(t) => editor.current?.insertMath(t)} onClose={() => setSymbolBar(false)} />}
      {file && fileEntry?.text && (
        <footer className="editor-foot">
          <nav className="trail" aria-label="Where you are">
            {trail.map((o) => (
              <button key={o.line} onClick={() => editor.current?.gotoLine(o.line)}>
                {o.title}
              </button>
            ))}
          </nav>
          <span className="spacer" />
          {sync?.linked && (
            <button className="foot-btn hide-xs" onClick={() => setDialog('sync')} title="GitHub sync">
              <Icon name="github" size={12} /> {sync.branch}
              {sync.changes.length > 0 && `, ${sync.changes.length} to commit`}
            </button>
          )}
          <span className="hide-xs">
            Line {cursor.line}, column {cursor.column + 1}
          </span>
          {showPdf && isTex && pdfBuild && (
            <button className="foot-btn" onClick={forwardSearch} title="Show this line in the PDF">
              Show in PDF <Icon name="arrowRight" size={12} />
            </button>
          )}
        </footer>
      )}
    </section>
  );

  return (
    <div className={`ed ${phone ? 'phone' : ''}`}>
      <TopBar
        name={project.name}
        readOnly={readOnly}
        connected={connected}
        others={others}
        view={view}
        phone={phone}
        history={showHistory}
        onView={chooseView}
        onPalette={() => setCommands('all')}
        onHistory={() => setShowHistory(!showHistory)}
        onShare={SOLO ? undefined : () => setDialog('share')}
        onFollow={(p) => p.file && goTo(p.file)}
        menu={(close) => (
          <>
            {!locked && (
              <button onClick={() => (close(), rename())}>
                <Icon name="edit" /> Rename
              </button>
            )}
            {!guest && (
              <button onClick={() => (close(), copyProject())}>
                <Icon name="copy" /> Make a copy
              </button>
            )}
            {phone && (
              <>
                {!SOLO && (
                  <button onClick={() => (close(), setDialog('share'))}>
                    <Icon name="share" /> Share
                  </button>
                )}
                <button onClick={() => (close(), setShowHistory(true))}>
                  <Icon name="history" /> History
                </button>
                {!SOLO && (
                  <button onClick={() => (close(), openPanel('chat'))}>
                    <Icon name="chat" /> Chat
                  </button>
                )}
                <button onClick={() => (close(), setDialog('refs'))}>
                  <Icon name="book" /> References
                </button>
                {!SOLO && !guest && (
                  <button onClick={() => (close(), setDialog('sync'))}>
                    <Icon name="github" /> GitHub sync
                  </button>
                )}
              </>
            )}
            <hr />
            <a href={zipUrl} onClick={close}>
              <Icon name="download" /> Download source (.zip)
            </a>
            {pdfBuild && (
              <a href={pdfUrl} onClick={close}>
                <Icon name="pdf" /> Download PDF
              </a>
            )}
            {session.status.tex.pandoc && (
              <button onClick={() => (close(), void exportAs('docx'))}>
                <Icon name="file" /> Download as Word (.docx)
              </button>
            )}
            {!SOLO && !guest && (
              <button onClick={() => (close(), setDialog('access'))}>
                <Icon name="terminal" /> Work in your own tools
              </button>
            )}
            <hr />
            <button onClick={() => (close(), setDialog('submit'))}>
              <Icon name="shield" /> Check before you submit
            </button>
            <button onClick={() => (close(), setFull('reply'))}>
              <Icon name="chat" /> Reply to reviewers
            </button>
            <button onClick={() => (close(), setDialog('words'))}>
              <Icon name="list" /> Word count
            </button>
            <button onClick={() => (close(), setSettings('project'))}>
              <Icon name="settings" /> Settings
            </button>
          </>
        )}
      />

      {sync?.merging && (
        <div className="banner warn">
          <Icon name="alert" /> A GitHub merge is waiting for you. {sync.conflicts.length === 1 ? '1 file needs' : `${sync.conflicts.length} files need`} a
          decision.
          <button className="small" onClick={() => setDialog('sync')}>
            Resolve
          </button>
        </div>
      )}
      {trouble && (
        <div className="banner warn" role="alert">
          <Icon name="alert" /> Your last changes are not saved. {trouble}
          <a className="button small" href={zipUrl}>
            Download a copy
          </a>
        </div>
      )}
      {!connected && (
        <div className="banner info" role="status">
          <Spinner /> Reconnecting. Your typing is kept and will sync when the connection is back.
        </div>
      )}

      <div className="ed-body" ref={bodyRef}>
        {!phone && <Rail top={railTop} bottom={railBottom} />}
        {full === 'reply' ? (
          <Reply projectId={projectId} version={replyVersion} readOnly={locked} onOpen={goTo} onClose={() => setFull(null)} />
        ) : showHistory ? (
          <HistoryView projectId={projectId} readOnly={locked} marked={!!session.status.tex.latexdiff} onClose={() => setShowHistory(false)} />
        ) : (
          <>
            {sidePanel}
            {sidePanel && !phone && (
              <Divider label="Panel width" onDrag={dragSide} onStep={(n) => setSideWidth((w) => Math.max(200, Math.min(520, w + n * 16)))} />
            )}
            <main className="work" ref={workRef}>
              {showEditor && editorPane}
              {showEditor && showPdf && (
                <Divider
                  label="Editor width"
                  onDrag={dragSplit}
                  onStep={(n) => setSplit((x) => Math.max(0.22, Math.min(0.78, x + n * 0.02)))}
                  onReset={() => setSplit(0.5)}
                />
              )}
              {showPdf && (
                <PdfPane
                  projectId={projectId}
                  result={result}
                  running={compileState === 'running'}
                  build={pdfBuild}
                  part={pdfPart}
                  logs={logs}
                  onLogs={setLogs}
                  onCompile={() => compile()}
                  onStop={() => post(`/api/projects/${projectId}/compile/stop`).catch(toastError)}
                  onClean={compileClean}
                  onJump={goTo}
                  onExplain={project.ai && !readOnly ? explainError : undefined}
                  onBackward={backwardSearch}
                  highlight={highlight}
                  dark={theme === 'dark'}
                  onFirstPage={savePicture}
                  options={(close) => (
                    <>
                      <label className="menu-check">
                        <input type="checkbox" checked={autoCompile} onChange={(e) => setAutoCompile(e.target.checked)} /> Compile as I type
                      </label>
                      <label className="menu-check">
                        <input type="checkbox" checked={stopOnError} onChange={(e) => setStopOnError(e.target.checked)} /> Stop at the first error
                      </label>
                      <label className="menu-check" title="For documents split with \include. Keeps page numbers, references and citations.">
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
                      <hr />
                      <button onClick={() => (close(), compileClean())}>
                        <Icon name="restore" /> Compile from scratch
                      </button>
                    </>
                  )}
                />
              )}
            </main>
          </>
        )}
      </div>

      {phone && (
        <PhoneBar
          items={[
            { ...railTop[0] },
            { id: 'text', icon: 'edit', label: 'Edit', on: !panel && !full && view === 'editor', onClick: () => chooseView('editor') },
            { id: 'pdf', icon: 'pdf', label: 'PDF', on: !panel && !full && view === 'pdf', count: errorCount, onClick: () => chooseView('pdf') },
            { ...railTop[2], label: 'Review' },
            { id: 'more', icon: 'more', label: 'More', onClick: () => setCommands('only') },
          ]}
        />
      )}

      {commands && (
        <Palette
          commands={commandList}
          files={tree.filter((e) => e.type === 'file' && !/(^|\/)\.gitkeep$/.test(e.path)).map((e) => e.path)}
          outline={outline}
          only={commands === 'only'}
          onFile={(p) => goTo(p)}
          onLine={(l) => inText((ed) => ed.gotoLine(l))}
          onClose={() => setCommands(null)}
        />
      )}
      {settings && (
        <SettingsDialog
          project={project}
          tree={tree}
          prefs={prefs}
          setPrefs={setPrefs}
          autoCompile={autoCompile}
          onAutoCompile={setAutoCompile}
          readOnly={locked}
          start={settings}
          onClose={() => setSettings(null)}
          onSaved={loadProject}
        />
      )}
      {dialog === 'sync' && (
        <SyncDialog
          projectId={projectId}
          projectName={project.name}
          readOnly={locked}
          onClose={() => (setDialog(null), loadSync())}
          onOpenFile={(p) => (setDialog(null), goTo(p))}
          onStatus={setSync}
        />
      )}
      {dialog === 'share' && <ShareDialog project={project} members={members} onClose={() => setDialog(null)} onSaved={loadProject} />}
      {dialog === 'refs' && (
        <ReferencesDialog
          projectId={projectId}
          role={project.role}
          suggesting={tracking}
          symbols={symbolsRef.current}
          version={treeVersion}
          onCite={cite}
          onOpen={(f, l) => (setDialog(null), goTo(f, l))}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'access' && <AccessDialog project={project} onClose={() => setDialog(null)} onSaved={loadProject} />}
      {links.dialog}
      {dialog === 'submit' && <SubmitDialog projectId={projectId} onOpen={(f, l) => (setDialog(null), goTo(f, l))} onClose={() => setDialog(null)} />}
      {dialog === 'words' && <WordCountDialog projectId={projectId} onClose={() => setDialog(null)} />}
      {assist && (
        <AssistDialog
          projectId={projectId}
          selected={assist.text}
          onApply={(t) => {
            editor.current?.suggest(assist.from, assist.to, t);
            setAssist(null);
            reviewSuggestion();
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
            reviewSuggestion();
          }}
          onClose={() => setExplain(null)}
        />
      )}
    </div>
  );
}

/** The gap between two panes. Drag it, or focus it and use the arrow keys. */
function Divider({
  label,
  onDrag,
  onStep,
  onReset,
}: {
  label: string;
  onDrag: (e: React.PointerEvent) => void;
  onStep: (n: number) => void;
  onReset?: () => void;
}) {
  return (
    <div
      className="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      onPointerDown={onDrag}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') onStep(-1);
        else if (e.key === 'ArrowRight') onStep(1);
      }}
    />
  );
}

function FilePreview({ projectId, path }: { projectId: string; path: string }) {
  const url = `/api/projects/${projectId}/raw?path=${encodeURIComponent(path)}`;
  const src = useFile(/\.(png|jpe?g|gif|webp|pdf)$/i.test(path) ? url : null);
  if (/\.(png|jpe?g|gif|webp)$/i.test(path)) return <div className="file-preview">{src && <img src={src} alt={path} />}</div>;
  if (/\.pdf$/i.test(path)) return <div className="file-preview">{src && <iframe title={path} src={src} />}</div>;
  return (
    <div className="file-preview">
      <div className="empty">
        <Icon name="file" size={34} />
        <b>{path.split('/').pop()}</b>
        <p>This is not a text file, so it does not open here.</p>
        <a href={`${url}&download=1`}>Download it</a>
      </div>
    </div>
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
          <div className="figures">
            <div className="figure">
              <div className="big-num">{wc.words.toLocaleString()}</div>
              <div>words in the text</div>
            </div>
            <div className="figure">
              <div className="big-num">{wc.headers}</div>
              <div>words in headings</div>
            </div>
            <div className="figure">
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
