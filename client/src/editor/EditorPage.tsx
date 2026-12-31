import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, get, patch, plain, post, saveFile, type Comment, type LogEntry } from '../api';
import { pictureOf, sendPicture } from '../firstpage';
import { textsOf } from '../keep';
import { useHere } from '../live';
import { TitlePage } from '../pages/TitlePage';
import { navigate, useLocation } from '../router';
import { useLastResort } from '../components/focus';
import { hostIcon, shortHost } from '../components/hosts';
import { heardWaiting } from '../components/WaitingList';
import { DeviceDialog } from '../pages/Device';
import { Icon, Spinner, askText, isMac, keys, toast, toastError, useTheme } from '../components/ui';
import { AccessDialog } from './AccessDialog';
import { FolderBar } from './FolderSync';
import { AssistDialog } from './AssistDialog';
import { ChatPanel } from './ChatPanel';
import type { CodeEditorHandle, EditorPrefs } from './CodeEditor';
import { Contents } from './Contents';
import { ExplainDialog } from './ExplainDialog';
import { FileTree } from './FileTree';
import { HistoryView } from './HistoryView';
import { useMedia, usePersisted, usePhone, useTablet, dragger } from './hooks';
import { useLinks } from './LinkedFiles';
import { modeKey, modesFor, MODES, type Mode } from './modes';
import { AllNotes } from './notes/AllNotes';
import { noteField, type NoteMargin } from './notes/margin';
import { noteSays, step, type Note } from './notes/model';
import { NewNote, NoteCard, type NoteTools } from './notes/NoteCard';
import { NotesMargin } from './notes/NotesMargin';
import { useNotes } from './notes/useNotes';
import { foliosOf } from '../../../shared/folios';
import { headingAt, headingOnPage, titleParts, trailTo, type OutlineEntry } from './outline';
import { PageTab } from './page/PageTab';
import { printPdf } from './page/print';
import { ReadView } from './page/ReadView';
import { Palette } from './Palette';
import { PanelHead } from './PanelHead';
import { PdfPane } from './PdfPane';
import { NO_PROSE, useProse } from './prose/useProse';
import { WritingPanel } from './prose/WritingPanel';
import type { PdfBox, PdfViewerHandle } from './PdfViewer';
import { usePlace } from './place';
import { nextProblem, problemsOf } from './problems';
import { References, type RefsTab } from './references/References';
import { SearchPanel, type SearchHit } from './SearchPanel';
import { SettingsDialog, type SettingsTab } from './SettingsDialog';
import { ShareDialog } from './ShareDialog';
import { WithOthers } from './WithOthers';
import { ShareHere, sharingSays } from './ShareHere';
import { commandsFor } from './shell/commands';
import { Divider } from './shell/Divider';
import { LeftColumn, type Panel, type Tool } from './shell/LeftColumn';
import { PhoneBar } from './shell/PhoneBar';
import { ProjectMenu } from './shell/ProjectMenu';
import { Opening } from './shell/Opening';
import { moveRegion } from './shell/regions';
import { Sheet } from './shell/Sheet';
import { StatusLine } from './shell/StatusLine';
import { useCompile } from './shell/useCompile';
import { useEvents, type News } from './shell/useEvents';
import { useMode } from './shell/useMode';
import { useOutline } from './shell/useOutline';
import { useProject } from './shell/useProject';
import { SubmitView, type SubmitPart } from './SubmitView';
import { SyncDialog } from './SyncDialog';
import type { Mark } from './typingchecks';
import { TopBar, type Presence } from './TopBar';
import { WordCountWindow } from './WritingCount';
import { useWriting } from './WritingTools';
import { isTexFile, WritePane } from './WritePane';
import type { SharingState } from '../../../shared/sharing';
import type { Change } from '../../../shared/tracking';
import type { Session } from '../main';

/** This is the edition without a server. */
const HERE = __BROWSER_EDITION__;
/** On a laptop this leaves 60 letters to a line, notes beside them, and a page that can be read. */
const SPLIT = 0.6;
const COLUMN = { min: 200, max: 520, refs: 360 };

export default function EditorPage({ projectId, session }: { projectId: string; session: Session }) {
  const loc = useLocation();
  // The pages alone, for a second screen.
  if (new URLSearchParams(loc.split('?')[1]).get('view') === 'pages') return <PageTab projectId={projectId} />;
  return <Project projectId={projectId} session={session} />;
}

/** A paper through its stages: Write, Read, History and Submit. */
function Project({ projectId, session }: { projectId: string; session: Session }) {
  const paper = useProject(projectId);
  const { project, tree, treeVersion, members, comments, sync, symbols, file, tabs } = paper;
  const phone = usePhone();
  const tablet = useTablet();
  const low = useMedia('(max-height: 420px)');
  const [mode, go] = useMode(project, projectId, phone);
  const [presence, setPresence] = useState<Presence[]>([]);
  /** The connection of the open text, and the one for news about the project. */
  const [textUp, setTextUp] = useState(true);
  const [newsUp, setNewsUp] = useState(true);
  const connected = textUp && newsUp;
  const c = useCompile(projectId, file, connected);

  // ------------------------------------------------------------ what is on screen
  const [wideColumn, setWideColumn] = usePersisted('ool.column', true);
  const [smallColumn, setSmallColumn] = useState(false);
  /** A narrow window starts with more room for the text. */
  const [column, setColumn] = tablet || phone ? [smallColumn, setSmallColumn] : [wideColumn, setWideColumn];
  const [columnWidth, setColumnWidth] = usePersisted('ool.columnWidth', 232);
  /** What stands in the column in place of the contents. */
  const [panel, setPanel] = useState<Panel | null>(null);
  // Before there were stages, this was a choice between three layouts.
  const [pageHidden, setPageHidden] = usePersisted('ool.pageHidden', localStorage.getItem('ool.view') === '"editor"');
  const [split, setSplit] = usePersisted('ool.split', SPLIT);
  const [focus, setFocus] = useState<null | 'text' | 'both'>(null);
  const [listing, setListing] = useState(false);
  const [dialog, setDialog] = useState<null | 'sync' | 'share' | 'words' | 'access' | 'device'>(null);
  const [settings, setSettings] = useState<SettingsTab | null>(null);
  const [commands, setCommands] = useState<null | 'all' | 'only'>(null);
  const [assist, setAssist] = useState<{ text: string; from: number; to: number; ask?: string } | null>(null);
  const [explain, setExplain] = useState<{ entry: LogEntry; from: number; to: number; text: string } | null>(null);
  /** The half of Submit someone asked for by name. */
  const [submitPart, setSubmitPart] = useState<SubmitPart>();
  const [refsStart, setRefsStart] = useState<RefsTab>();
  const [presenting, setPresenting] = useState(false);
  const [asked, setAsked] = useState(0);

  // ------------------------------------------------------------ how someone writes
  const [prefs, setPrefs] = usePersisted<EditorPrefs>('ool.prefs', { fontSize: 13, vim: false, wrap: true });
  const [visual, setVisual] = usePersisted('ool.visual', false);
  const [symbolBar, setSymbolBar] = usePersisted('ool.palette', false);
  const [suggesting, setSuggesting] = usePersisted(`ool.suggesting.${projectId}`, false);
  const [cursor, setCursor] = useState({ line: 1, column: 0 });
  const [text, setText] = useState('');
  const [changes, setChanges] = useState<Change[]>([]);
  const [theme, toggleTheme] = useTheme();
  const editor = useRef<CodeEditorHandle>(null);
  const margin = useRef<NoteMargin | null>(null);
  const viewer = useRef<PdfViewerHandle>(null);
  const [highlight, setHighlight] = useState<{ boxes: PdfBox[]; nonce: number } | null>(null);
  const [page, setPage] = useState(1);

  /** For reading: when someone came to see what became of their notes, and when somebody read the paper. */
  const [settled, setSettled] = useState(0);
  const [finished, setFinished] = useState(0);
  /** Whether the list of all notes starts with the resolved ones in it. */
  const [withResolved, setWithResolved] = useState<boolean | 'mine'>(false);
  /** The version that a reader wants to compare the paper with. */
  const [changedSince, setChangedSince] = useState<string | null>(null);
  const [chatVersion, setChatVersion] = useState(0);
  const [unread, setUnread] = useState(0);
  const [replyVersion, setReplyVersion] = useState(0);
  const [syncBusy, setSyncBusy] = useState(false);
  /** How this project is shared with other browsers. Null while it is in this one alone. */
  const [sharing, setSharing] = useState<SharingState | null>(null);
  useEffect(() => setSharing(project?.sharing ?? null), [project?.sharing]);

  const stage = MODES.find(([m]) => m === mode)![1];
  useEffect(() => {
    if (project) document.title = `${project.name}, ${stage} · Open-OverLeaf`;
  }, [project?.name, stage]);

  const { problem: trouble } = useHere();
  const base = `/api/projects/${projectId}`;
  const role = project?.role ?? 'viewer';
  const readOnly = role === 'viewer';
  /** Reviewers can type, but only as suggestions. Everything else that changes the project is closed to them. */
  const locked = readOnly || role === 'reviewer';
  /** Guests have no projects of their own, no git hosts and no tokens, so what needs those is left out. */
  const guest = !!project?.me.guest;
  /** Changing the project itself, more than its files, takes an account. */
  const fixedSettings = locked || guest;
  /** Whoever only reads can comment on a server. A relay can't tell a comment from an edit, so there they can't. */
  const silent = HERE && readOnly;
  const mustSuggest = role === 'reviewer' || !!project?.trackAll;
  const tracking = !readOnly && (mustSuggest || suggesting);
  const modes = modesFor({ role, guest });
  const isTex = isTexFile(file);
  const writes = mode === 'write';
  /** Someone who came to read, and not to see the source. */
  const reads = !writes && (guest || role === 'viewer');
  /** The open file is in the editor now, which knows its suggestions better than the server. */
  const editing = writes && !!tree.find((e) => e.path === file)?.text;
  const links = useLinks(projectId, treeVersion, tree);

  // ------------------------------------------------------------ loading and news
  useEffect(() => {
    void paper.loadProject().then((p) => {
      if (!p) return;
      void paper.loadComments();
      void paper.loadSymbols();
      if (p.remote) void paper.loadSync();
      void c.start(p);
    });
  }, [projectId]);

  const showsChat = column && panel === 'chat' && (writes || mode === 'read');
  const onNews = (ev: News) => {
    switch (ev.type) {
      case 'presence':
        return setPresence(ev.users);
      case 'tree':
        void paper.loadTree();
        void paper.loadSymbols();
        return paper.filesChanged();
      case 'renamed':
        return paper.renamed(ev.from, ev.to);
      case 'settings':
        return void paper.loadProject();
      case 'sharing':
        return setSharing(ev.state);
      case 'members':
        return void paper.loadMembers();
      case 'comments':
        return void paper.loadComments();
      case 'reply':
        return setReplyVersion((v) => v + 1);
      case 'chat':
        setChatVersion((v) => v + 1);
        if (!showsChat && ev.from !== project?.me.id) setUnread((n) => n + 1);
        return;
      case 'waiting':
        return heardWaiting(ev.item);
      case 'finished':
        return setFinished((n) => n + 1);
      case 'notice':
        return toast(ev.text, ev.kind ?? 'info', ev.kind === 'error' ? 60_000 : 9000);
      case 'elsewhere':
        return paper.close('It is open in another tab. Close it there, then reload this page.');
      case 'gone':
        return paper.close('It was deleted in another tab.');
      case 'pushed':
        return toast(`${ev.by} pushed changes with git`);
      case 'compile':
        return c.heard(ev);
      case 'sync':
        setSyncBusy(ev.state === 'running');
        if (ev.state === 'idle') void paper.loadSync();
        return;
      case 'history':
        return void paper.loadSync();
    }
  };
  useEvents(projectId, !!project, file, {
    onNews,
    onLost: () => setNewsUp(false),
    onBack: () => {
      setNewsUp(true);
      // Catch up with what happened while the connection was gone.
      void paper.loadProject();
      void paper.loadTree();
      void paper.loadSymbols();
      void paper.loadComments();
      paper.filesChanged();
      c.back();
      setChatVersion((v) => v + 1);
      setReplyVersion((v) => v + 1);
    },
    onRefused: () => {
      toast('Your access changed. Open the project again.', 'error');
      if (me) void textsOf(me).then((t) => t.forget(projectId));
      navigate('/');
    },
  });
  useEffect(() => setChanges([]), [file, writes]);
  const me = project?.me;
  const [keeps, setKeeps] = useState(true);
  useEffect(() => void (me && textsOf(me).then((t) => setKeeps(t.lasts))), [me?.id]);
  /** The last file that opened, to go back to when another one can't. */
  const lastText = useRef<string | null>(null);
  /** Opens a file. Without a connection, one that was never open here would only take the place of one that is. */
  const setFile = (path: string | null) => {
    if (connected || !path || path === file || !me) return paper.setFile(path);
    void textsOf(me).then(async (t) => {
      if (await t.knows(projectId, path)) paper.setFile(path);
      else toast(`${path} was never open on this device, so it needs the server. Open it again when the connection is back.`, 'info', 8000);
    });
  };

  // ------------------------------------------------------------ getting around
  /** Goes up when a part of the column opens, which then takes the focus: its heading says where someone is. */
  const [arrived, setArrived] = useState(0);
  const screen = useRef<HTMLDivElement>(null);
  const find = (sel: string) => screen.current?.querySelector<HTMLElement>(sel);
  useEffect(() => {
    // The search takes the focus into its field by itself.
    if (arrived && panel !== 'search')
      (document.querySelector<HTMLElement>('.sheet .panel-head h2') ?? find('.left-column h2 button, .left-column h2'))?.focus();
  }, [arrived]);
  const openPanel = (p: Panel | null, resolved: boolean | 'mine' = false) => {
    setWithResolved(resolved);
    setArrived((n) => n + 1);
    if (mode !== 'write' && mode !== 'read') go('write');
    setFocus(null);
    setPanel(p);
    setColumn(true);
    if (p === 'chat') setUnread(0);
    if (p === 'search') setAsked((n) => n + 1);
  };
  /** Opens what Submit points to. */
  const fromSubmit = (to: 'references' | 'notes') => {
    setRefsStart(to === 'references' ? 'check' : undefined);
    openPanel(to === 'references' ? 'refs' : 'notes');
  };
  /** The panel that was closed with its button. The focus goes back to what opened it. */
  const [left, setLeft] = useState<{ panel: Panel | null } | null>(null);
  useEffect(() => {
    if (left)
      (
        find(`[data-rail="${left.panel === 'notes' && !phone ? 'review' : left.panel}"]`) ??
        find('.left-column button, .phone-bar .on') ??
        find('[data-region-start]')
      )?.focus();
  }, [left]);
  const closePanel = () => {
    setRefsStart(undefined);
    setPanel(null);
    if (phone) setSmallColumn(false);
    setLeft({ panel });
  };
  /** Escape goes back to what someone was at: the text, or the page. */
  const leavePanel = () => {
    if (!writes || phone) return closePanel();
    setPanel(null);
    editor.current?.focus();
  };
  // Whatever goes away with the focus in it: the text or the pages take it.
  useLastResort(() => {
    if (phone && !focus) return find('.phone-bar .on') ?? find('[data-region-start]');
    if (!writes) return find('[data-region-start]');
    editor.current?.focus();
  });
  const chooseMode = (m: Mode) => {
    setFocus(null);
    if (phone) setSmallColumn(false);
    setSubmitPart(undefined);
    setChangedSince(null);
    go(m);
    // Whoever pressed Write goes on in the text, unless something there took the focus.
    if (m === 'write' && !writes) inText((ed) => document.activeElement?.closest('.modes, .phone-bar') && ed.focus());
  };

  /** Does something in the text. A file that was closed, or hidden behind the page, needs a moment to open. */
  const inText = (act: (ed: CodeEditorHandle) => void, path: string | null | undefined = file) => {
    if (!writes) go('write');
    if (phone) setSmallColumn(false);
    if (!path) return;
    setFile(path);
    const from = document.activeElement;
    // A window that closes meanwhile gives the focus back, and that is nobody going anywhere.
    const closing = from?.closest('.modal, .palette, .menu, .sheet');
    let tries = 60;
    const look = () => {
      const ed = editor.current;
      if (ed?.opened() !== path) return void (tries-- && setTimeout(look, 50));
      const now = document.activeElement as HTMLElement | null;
      act(ed);
      // Someone who went somewhere else while the file opened stays there, or what they write would land in the text.
      const went = now && now !== from && now !== document.body && !now.closest('.cm-content');
      if (went && (!closing || now.closest('input, textarea, select, .modal, .palette, .menu'))) now.focus({ preventScroll: true });
    };
    look();
  };
  // Focus is about the text, so whoever presses it goes on there.
  useEffect(() => void (focus && inText((ed) => ed.focus())), [!!focus]);
  const goTo = (path: string, line?: number) => inText((ed) => (line ? ed.gotoLine(line) : ed.focus()), path);
  const openHit = (h: SearchHit) => inText((ed) => ed.selectSpan(h.line, h.column, h.length), h.file);
  const showPage = () => {
    setPageHidden(false);
    setFocus((f) => (f === 'text' ? 'both' : f));
    if (phone) go('read');
  };

  /** Where a line of the source is on the pages. */
  const forward = async (path: string, line: number, column: number, quiet = false) => {
    try {
      const boxes = await get<PdfBox[]>(
        `${base}/synctex/forward?file=${encodeURIComponent(path)}&line=${line}&column=${column}${c.pdf?.mine ? '&part=1' : ''}`,
      );
      if (!boxes.length) return quiet ? undefined : toast('That line is not on the pages. Compile first, or move to a line with text.');
      c.setLogs(false);
      if (writes) showPage();
      setHighlight({ boxes, nonce: Date.now() });
    } catch (e) {
      if (!quiet) toastError(e);
    }
  };
  const showOnPage = () => void (file && forward(file, cursor.line, cursor.column));
  const backward = async (at: number, x: number, y: number) => {
    try {
      const r = await get<{ file: string; line: number } | null>(`${base}/synctex/backward?page=${at}&x=${x}&y=${y}${c.pdf?.mine ? '&part=1' : ''}`);
      if (r) goTo(r.file, r.line);
    } catch (e) {
      toastError(e);
    }
  };

  const outline = useOutline(projectId, file, text, treeVersion, c.pdf?.build ?? null);
  const here = mode === 'read' ? headingOnPage(outline, page) : headingAt(outline, file, cursor.line);
  const trail = useMemo(() => trailTo(outline, headingAt(outline, file, cursor.line)), [outline, file, cursor.line]);
  const openEntry = (o: OutlineEntry) => {
    if (reads) go('read');
    else if (mode !== 'read') return goTo(o.file, o.line);
    if (phone) setSmallColumn(false);
    if (o.page !== null) viewer.current?.goTo(o.page, 0, true);
    void forward(o.file, o.line, 0, o.page !== null);
  };
  const folios = useMemo(() => foliosOf(outline, Math.max(0, ...outline.map((o) => o.page ?? 0))), [outline]);
  /** "2 Model, page 4", for people who know the paper and not its files. */
  const whereIs = (n: Note) => {
    if (!n.file) return 'The whole paper';
    const head = outline[headingAt(outline, n.file, n.line ?? 0)];
    const at = n.spot?.page ?? n.boxes?.[0]?.page;
    const number = at ? folios[at - 1] : null;
    return (
      [
        head &&
          `${head.number ?? ''} ${titleParts(head.title)
            .map((x) => x.text)
            .join('')}`.trim(),
        at && (number ? `page ${number}` : `sheet ${at}`),
      ]
        .filter(Boolean)
        .join(', ') || 'In the paper'
    );
  };

  // ------------------------------------------------------------ notes
  /** `focus` counts up each time the note should take the focus. */
  const [active, setActiveNote] = useState<{ id: string; focus: number } | null>(null);
  const setActive = useCallback(
    (id: string | null, focus = false) => setActiveNote((was) => (id ? (was?.id === id && !focus ? was : { id, focus: focus ? Date.now() : 0 }) : null)),
    [],
  );
  const [draft, setDraft] = useState<{ file: string; anchor: string; quote: string } | null>(null);
  const [drafting, setDrafting] = useState(false);
  const settleHere = (ids: string[] | null, accept: boolean) => editor.current?.settle(ids, accept);
  const notes = useNotes({
    projectId,
    file,
    comments,
    changes,
    members,
    settleHere: editing ? settleHere : null,
    loadComments: paper.loadComments,
    version: `${c.pdf?.build} ${mode} ${treeVersion} ${panel === 'notes'}`,
    ready: !!project,
  });
  const noteOrder = () => {
    if (!writes) return notes.all.filter((n) => !n.resolved).map((n) => n.id);
    const anchors = margin.current?.view.state.field(noteField).anchors ?? [];
    return anchors.filter((a) => a.kind !== 'draft').map((a) => a.id);
  };
  /** The cursor went into the words of a note. Without room beside the text, only its mark opens it, or it would cover what someone types. */
  const pickNote = (id: string | null) => {
    if (!id || margin.current?.state.layout === 'wide') setActive(id);
  };
  const showNote = (id: string) => {
    setActive(id, true);
    const view = margin.current?.view;
    const at = view?.state.field(noteField).anchors.find((a) => a.id === id);
    // The text follows, and the focus stays with the note.
    if (writes && at) editor.current?.reveal(at.from);
  };
  const nextNote = (by: 1 | -1) => {
    const ids = noteOrder();
    let from = active?.id ?? null;
    if (writes && !from) {
      // From the cursor on, not from the top of the file.
      const view = margin.current?.view;
      const head = view?.state.selection.main.head ?? 0;
      const anchors = view?.state.field(noteField).anchors.filter((a) => a.kind !== 'draft') ?? [];
      const i = by > 0 ? anchors.findIndex((a) => a.from >= head) : anchors.findLastIndex((a) => a.from < head);
      if (i >= 0) return showNote(anchors[i].id);
      from = null;
    }
    const id = step(ids, from, by);
    if (id) showNote(id);
    else toast(writes ? 'There are no open notes in this file' : 'There are no open notes');
  };
  const tools: NoteTools = {
    members,
    meId: project?.me.id ?? '',
    isOwner: role === 'owner',
    canDecide: !locked,
    canResolve: !readOnly,
    silent,
    ...notes.actions,
    settle: (n, accept) => {
      const next = step(noteOrder(), n.id, 1);
      notes.actions.settle(n, accept);
      if (active?.id !== n.id) return;
      if (next && next !== n.id) showNote(next);
      else {
        setActive(null);
        if (writes) editor.current?.focus();
      }
    },
  };
  const goToNote = (n: Note) => {
    setActive(n.id);
    if (phone) setPanel(null);
    if (!writes || !n.file) {
      if (n.file && !n.boxes?.length && n.line) void forward(n.file, n.line, 0, true);
      return;
    }
    const change = changes.find((x) => x.ids.join() === n.id);
    const thread = comments.find((x) => x.id === n.id);
    inText((ed) => {
      const r = change ?? (thread && ed.resolveAnchor(thread.anchor));
      if (r) ed.selectRange(r.from, r.to);
      else if (n.line) ed.gotoLine(n.line);
    }, n.file);
  };
  const startComment = () => {
    if (silent) return toast('With the link to read you can look at everything, but not comment.');
    const a = writes ? editor.current?.commentAnchor() : null;
    if (!a || !file) return toast(writes ? 'Select some text first, then add a comment.' : 'Select some words on the page first.');
    setActive(null);
    setDraft({ file, ...a });
  };
  const sendDraft = async (body: string) => {
    if (!draft) return;
    setDrafting(true);
    try {
      const made = await post<Partial<Comment>>(`${base}/comments`, { body, ...draft });
      await paper.loadComments();
      setDraft(null);
      setActive(made.threadId ?? null);
      editor.current?.focus();
    } catch (e) {
      toastError(e);
    } finally {
      setDrafting(false);
    }
  };
  const dropDraft = () => {
    setDraft(null);
    editor.current?.focus();
  };

  usePlace(!!project, async (p) => {
    if (p.open === 'share') return setDialog('share');
    if (p.open === 'chat') return openPanel('chat');
    if (p.open === 'outcome') return setSettled((n) => n + 1);
    if (p.open === 'suggestions') openPanel('notes');
    const thread = p.thread && (await get<Comment[]>(`${base}/comments`).catch(() => [])).find((x) => x.id === p.thread);
    if (thread) {
      setActive(thread.threadId, true);
      if (writes && thread.file) {
        inText((ed) => {
          const r = ed.resolveAnchor(thread.anchor);
          if (r) ed.reveal(r.from);
        }, thread.file);
      }
    } else if (p.file && tree.some((e) => e.path === p.file)) goTo(p.file);
  });

  // ------------------------------------------------------------ problems, writing help
  const problems = problemsOf(c.result?.entries);
  /** What the checks found in the open file while someone typed. */
  const [marks, setMarks] = useState<Mark[]>([]);
  useEffect(() => setMarks([]), [file, writes]);
  const openMark = (m: Mark) =>
    inText((ed) => {
      ed.selectRange(m.from, m.from);
      ed.say(`${m.message}${m.fix ? ` ${keys('Shift+F10')}: ${m.fix.label}` : ''}`);
    });
  const goToProblem = (by: 1 | -1) => {
    const e = nextProblem(problems, writes ? file : null, cursor.line, by, writes ? (editor.current?.marks() ?? []) : []);
    if (!e) return toast('There are no problems to go to');
    if ('from' in e) return openMark(e);
    inText((ed) => {
      ed.gotoLine(e.line!);
      ed.say(plain(e));
    }, e.file!);
  };
  const errorFiles = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of c.result?.entries ?? []) if (e.severity === 'error' && e.file) m.set(e.file, (m.get(e.file) ?? 0) + 1);
    return m;
  }, [c.result]);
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
  // From a .bib file or a picture, the main document is where a citation can go.
  const cite = (key: string) => inText((ed) => ed.cite(key), isTex ? file : project?.mainFile);
  const writing = useWriting({
    projectId,
    file,
    isTex,
    readOnly,
    suggesting: tracking,
    visual,
    editor,
    symbols,
    loadSymbols: paper.loadSymbols,
    inText,
    onComment: startComment,
    onMarks: () => setMarks(editor.current?.marks() ?? []),
    onShowInPdf: c.pdf ? showOnPage : undefined,
    onRewrite: project?.ai ? startAssist : undefined,
  });

  const prose = useProse({
    project,
    projectId,
    file,
    tree,
    // What co-authors wrote in the other files counts again each time that the list opens.
    version: `${treeVersion} ${panel === 'writing'}`,
    prefs: prefs.prose ?? NO_PROSE,
    setPrefs: (prose) => setPrefs((p) => ({ ...p, prose })),
    editor,
    inText,
    onPanel: () => openPanel('writing'),
    desktop: !!session.status.desktop,
    onRewrite:
      project?.ai && !readOnly
        ? (from, to) => {
            const ed = editor.current;
            if (ed) setAssist({ text: ed.text().slice(from, to), from, to, ask: 'Make this sentence clearer. Keep every fact, number, command and citation.' });
          }
        : undefined,
  });

  // ------------------------------------------------------------ keys
  const widen = (by: number) => setSplit((x) => Math.max(0.22, Math.min(0.78, x + by)));
  const toggleColumn = () => {
    setFocus(null);
    setColumn(!column || !!focus);
  };
  const onKey = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (mod && !e.altKey && !e.shiftKey && (key === 'enter' || key === 's')) {
      // In a comment, the same keys send it.
      if (key === 'enter' && (e.target as HTMLElement).closest?.('.note-card')) return;
      e.preventDefault();
      return void c.compile();
    }
    // On a Mac, Control+K deletes to the end of the line.
    if (key === 'k' && !e.shiftKey && !e.altKey && (isMac ? e.metaKey : e.ctrlKey)) {
      e.preventDefault();
      return setCommands((was) => (was ? null : 'all'));
    }
    if (document.querySelector('.modal, .palette, .present')) return;
    const m = modeKey(e, isMac);
    if (m && (modes.header.includes(m) || modes.menu.includes(m))) return (done(), chooseMode(m));
    if (mod && e.shiftKey && !e.altKey && key === 'f') return (e.preventDefault(), openPanel('search'));
    if (mod && e.shiftKey && !e.altKey && key === 'enter') return (done(), setFocus(focus ? null : 'text'), focus ? undefined : go('write'));
    if (e.ctrlKey && !e.altKey && !e.shiftKey && key === '\\') return (done(), toggleColumn());
    if (mod || e.altKey) return;
    if (key === 'f6') return (done(), moveRegion(e.shiftKey ? -1 : 1));
    if (key === 'f8') return (done(), goToProblem(e.shiftKey ? -1 : 1));
    if (key === 'f9') return (done(), nextNote(e.shiftKey ? -1 : 1));
  };
  const keysNow = useRef(onKey);
  keysNow.current = onKey;
  useEffect(() => {
    const on = (e: KeyboardEvent) => keysNow.current(e);
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, []);
  // Escape leaves focus, once nothing closer to the cursor had a use for it.
  useEffect(() => {
    if (!focus) return;
    const on = (e: KeyboardEvent) =>
      e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.modal, .menu, .palette, .cm-tooltip, .cm-panel') && setFocus(null);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [focus]);

  // The projects page shows the top of the first page. A minute between pictures is plenty.
  const pictureAt = useRef(0);
  const savePicture = async (canvas: HTMLCanvasElement) => {
    if (fixedSettings || c.pdf?.mine || Date.now() - pictureAt.current < 60_000) return;
    pictureAt.current = Date.now();
    const picture = await pictureOf(canvas);
    if (picture) await sendPicture(projectId, picture).catch(() => {});
  };

  const work = useRef<HTMLElement>(null);

  if (paper.loadError)
    return (
      <TitlePage
        title="This project could not be opened"
        lead={/not found/i.test(paper.loadError) ? 'It may have been deleted, or it is not shared with the account you use here.' : paper.loadError}
      >
        <div className="auth-actions">
          <button onClick={() => navigate('/')}>Back to your projects</button>
        </div>
      </TitlePage>
    );
  if (!project) return <Opening />;

  // ------------------------------------------------------------ actions with a name
  const rename = async () => {
    const name = (await askText({ title: 'Rename the project', label: 'Name', value: project.name, action: 'Rename' }))?.trim();
    if (!name || name === project.name) return;
    await patch(base, { name }).catch(toastError);
    void paper.loadProject();
  };
  const copyProject = async () => {
    try {
      const { id } = await post<{ id: string }>(`${base}/copy`, { name: `${project.name} (copy)` });
      toast('Copy made', 'success', 7000, { label: 'Open it', run: () => navigate(`/project/${id}`) });
    } catch (e) {
      toastError(e);
    }
  };
  const exportAs = async (to: string) => {
    toast('Converting the document');
    await saveFile(`${base}/export?to=${to}`).then((name) => toast(`Saved ${name}`, 'success'), toastError);
  };
  // The link has to be in the page for its click to be noticed.
  const download = (url: string) => {
    const a = document.createElement('a');
    a.href = url;
    document.body.append(a);
    a.click();
    a.remove();
  };
  const withNotes = notes.onPage && !HERE;
  const toSync = sync?.linked ? sync.changes.length + sync.behind : 0;
  // Nobody else can come in: the desktop app answers one window, and a server in single-user mode has no accounts.
  const alone = !!session.status.desktop || (!HERE && session.status.singleUser);
  const closed = [
    ...(HERE ? ['chat', 'sync'] : alone ? ['chat'] : []),
    ...(silent ? ['comment'] : []),
    // Nobody finds a command that the server would refuse them.
    ...(fixedSettings ? ['clean'] : []),
    ...(guest ? ['sync', 'clone', 'submit', 'claims', 'reply', 'm-submit'] : []),
    ...(guest && locked ? ['zip', 'problems', 'next-problem', 'jump', 'log'] : []),
  ];
  const commandList = [
    ...commandsFor({
      phone,
      dark: theme === 'dark',
      mode,
      modes: [...modes.header, ...modes.menu],
      hasPdf: !!c.pdf,
      writable: isTex && !readOnly,
      tracking,
      fixedTracking: locked || project.trackAll,
      visual,
      ai: project.ai,
      pandoc: !!session.status.tex.pandoc,
      withNotes,
      closed,
      base,
      go: chooseMode,
      compile: () => void c.compile(),
      clean: () => void c.clean(),
      showLog: () => {
        chooseMode('write');
        showPage();
        c.setLogs(true);
      },
      forward: showOnPage,
      panel: openPanel,
      problems: () => {
        chooseMode('write');
        setListing(true);
      },
      nextProblem: goToProblem,
      nextNote,
      focus: (what) => {
        go('write');
        setFocus(what);
      },
      closeFile: file && tabs.length > 1 ? () => paper.closeTab(file) : undefined,
      moveTab: (by) => {
        const to = file && tabs[tabs.indexOf(file) + by];
        if (to) paper.moveTab(file, to);
      },
      widen: (by) => widen(by * 0.1),
      toggleColumn,
      togglePage: () => setPageHidden(!pageHidden),
      pageHidden,
      present: () => {
        if (!writes) go('read');
        else showPage();
        setPresenting(true);
      },
      submit: (part) => {
        chooseMode('submit');
        setSubmitPart(part);
      },
      words: () => setDialog('words'),
      share: () => setDialog('share'),
      alone,
      print: (withNotes) => void printPdf(withNotes ? `${base}/notes.pdf?inline=1` : `${base}/output.pdf?build=${c.pdf?.build}${c.pdf?.mine ? '&part=1' : ''}`),
      device: guest ? () => setDialog('device') : undefined,
      sync: () => setDialog('sync'),
      access: () => setDialog('access'),
      settings: setSettings,
      theme: toggleTheme,
      setVisual,
      setTracking: setSuggesting,
      symbols: () => setSymbolBar(true),
      comment: startComment,
      assist: startAssist,
      inText,
      download,
      exportAs: (to) => void exportAs(to),
      home: () => navigate('/'),
    }),
    ...writing.commands,
    ...prose.commands,
  ];

  // ------------------------------------------------------------ the left column
  const columnTools: Tool[] = [
    { id: 'refs', icon: 'book', label: 'References', onClick: () => openPanel('refs') },
    ...(writes
      ? [
          {
            id: 'writing',
            icon: 'check',
            label: 'Writing',
            count: prose.marks.filter((m) => m.file === file).length,
            counts: 'to look at in this file',
            onClick: () => openPanel('writing'),
          },
        ]
      : []),
    ...(HERE || alone ? [] : [{ id: 'chat', icon: 'chat', label: 'Chat', count: unread, counts: 'unread', onClick: () => openPanel('chat') }]),
    ...(HERE || guest
      ? []
      : [
          {
            id: 'github',
            icon: syncBusy ? 'sync' : hostIcon(sync?.host),
            label: shortHost(sync?.host),
            count: toSync,
            counts: 'changes to sync',
            busy: syncBusy,
            onClick: () => setDialog('sync'),
          },
        ]),
    { id: 'settings', icon: 'settings', label: 'Settings', onClick: () => setSettings('project') },
  ];
  const allNotes = (
    <AllNotes
      key={String(withResolved)}
      resolved={withResolved}
      where={reads ? whereIs : undefined}
      notes={notes.all}
      tools={tools}
      file={file}
      active={active?.id ?? null}
      elsewhere={notes.onPage ? [] : notes.elsewhere}
      onSettleAll={editing && !locked ? (accept) => settleHere(null, accept) : undefined}
      readOnly={readOnly}
      onShow={goToNote}
      onOpenFile={(p) => goTo(p)}
      onBack={closePanel}
    />
  );
  const columnBody =
    panel === 'search' ? (
      <SearchPanel
        projectId={projectId}
        readOnly={readOnly}
        suggesting={tracking}
        version={treeVersion}
        text={text}
        asked={asked}
        onOpen={openHit}
        onClose={closePanel}
      />
    ) : panel === 'chat' ? (
      <ChatPanel projectId={projectId} version={chatVersion} members={members} meId={project.me.id} onClose={closePanel} />
    ) : panel === 'refs' ? (
      <>
        <PanelHead title="References" onBack={closePanel} />
        <References
          projectId={projectId}
          role={role}
          guest={guest}
          suggesting={tracking}
          symbols={symbols.current}
          version={treeVersion}
          start={refsStart}
          key={refsStart}
          onCite={cite}
          onOpen={(f, l) => goTo(f, l)}
        />
      </>
    ) : panel === 'writing' ? (
      <WritingPanel prose={prose} file={file} ed={() => editor.current} onClose={closePanel} />
    ) : panel === 'notes' ? (
      allNotes
    ) : (
      <LeftColumn
        contents={
          <Contents
            outline={outline}
            here={here}
            onOpen={openEntry}
            empty={isTex || mode === 'read' ? 'Headings show here once the paper has some.' : 'Open a .tex file to see its headings.'}
          />
        }
        files={
          mode === 'read' && !phone
            ? null
            : (folded, fold) => (
                <FileTree
                  projectId={projectId}
                  tree={tree}
                  current={file}
                  mainFile={project.mainFile}
                  readOnly={locked}
                  dirtyPaths={new Set(sync?.linked ? sync.changes.map((x) => x.path) : [])}
                  links={links}
                  mayLink={!guest}
                  folded={folded}
                  onFold={fold}
                  onSearch={() => openPanel('search')}
                  onOpen={(p) => goTo(p)}
                  onSetMain={async (p) => {
                    await patch(base, { mainFile: p }).catch(toastError);
                    void paper.loadProject();
                  }}
                />
              )
        }
        tools={columnTools}
      />
    );
  const paperMode = writes || mode === 'read';
  const showsColumn = paperMode && column && !focus && !(phone && panel === 'notes');
  const width = panel === 'refs' || panel === 'writing' ? Math.max(columnWidth, COLUMN.refs) : columnWidth;
  const leftColumn = showsColumn && (
    <>
      <aside
        className={`left-column ${panel ? 'has-panel' : ''}`}
        data-region="column"
        style={phone ? undefined : { width }}
        aria-label={panel ? { search: 'Search', chat: 'Chat', refs: 'References', notes: 'All notes', writing: 'Writing' }[panel] : 'Contents and files'}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.defaultPrevented || !(panel || phone)) return;
          e.stopPropagation();
          leavePanel();
        }}
      >
        {columnBody}
      </aside>
      {!phone && (
        <Divider
          label="Width of the column"
          value={{ now: width, min: COLUMN.min, max: COLUMN.max, text: `${width} pixels` }}
          onDrag={(e) => {
            const left = e.clientX - width;
            dragger((x) => setColumnWidth(Math.round(Math.max(COLUMN.min, Math.min(COLUMN.max, x - left)))))(e);
          }}
          onStep={(n) => setColumnWidth((w) => Math.max(COLUMN.min, Math.min(COLUMN.max, w + n * 16)))}
          onReset={() => setColumnWidth(232)}
        />
      )}
    </>
  );

  // ------------------------------------------------------------ Write
  const showsPage = !phone && (focus ? focus === 'both' : !pageHidden);
  const marginOf = (m: NoteMargin) => {
    margin.current = m;
    return (
      <NotesMargin
        margin={m}
        notes={notes.here}
        tools={tools}
        active={active?.id ?? null}
        focus={active?.focus ?? 0}
        onActive={setActive}
        onLeave={() => editor.current?.focus()}
        draft={draft?.file === file ? draft : null}
        drafting={drafting}
        onDraft={(body) => void sendDraft(body)}
        onDropDraft={dropDraft}
        phone={phone}
      />
    );
  };
  const writeView = (
    <main className="work" ref={work}>
      <div className="work-text" style={{ flexBasis: showsPage ? `${split * 100}%` : '100%' }}>
        <WritePane
          editorRef={editor}
          ed={() => editor.current}
          project={project}
          file={file}
          tree={tree}
          tabs={tabs}
          errors={errorFiles}
          onOpen={(p) => goTo(p)}
          onCloseTab={paper.closeTab}
          onMoveTab={paper.moveTab}
          links={links}
          readOnly={readOnly}
          locked={locked}
          tracking={tracking}
          mustSuggest={mustSuggest}
          onTracking={setSuggesting}
          visual={visual}
          onVisual={setVisual}
          symbolBar={symbolBar}
          onSymbolBar={setSymbolBar}
          phone={phone}
          bare={!!focus}
          onShowPage={pageHidden && !phone ? () => setPageHidden(false) : undefined}
          prefs={prefs}
          symbols={() => symbols.current}
          outline={outline}
          entries={c.result?.entries ?? []}
          comments={comments}
          draft={draft?.file === file ? draft.anchor : null}
          notes={marginOf}
          activeNote={active?.id ?? null}
          onPickNote={pickNote}
          noteSays={(id) => {
            const n = notes.here.find((x) => x.id === id);
            return n ? noteSays(n) : null;
          }}
          writing={writing.host}
          prose={prose.host}
          onTable={writing.insertTable}
          onReferences={() => openPanel('refs')}
          onComment={startComment}
          onAssist={project.ai ? startAssist : undefined}
          onCompile={() => void c.compile()}
          onChanges={setChanges}
          onCursor={(line, col) => setCursor({ line, column: col })}
          onText={(t, initial) => {
            setText(t);
            if (initial) lastText.current = file;
            else c.edited();
          }}
          onStatus={setTextUp}
          onGone={(reason, offline) => {
            toast(reason, 'info', 8000);
            // Without a connection, the file from before is still here.
            setFile(offline ? (lastText.current === file ? null : lastText.current) : project.mainFile);
          }}
          onFind={() => setCommands('all')}
          status={
            <StatusLine
              project={project}
              entries={c.result?.entries ?? null}
              marks={marks}
              onMark={openMark}
              onFix={(m) => {
                const view = editor.current?.view();
                if (view) m.fix?.run(view);
              }}
              notes={notes.open}
              onNotes={phone ? undefined : () => openPanel('notes')}
              listing={listing}
              onList={setListing}
              onJump={goTo}
              trail={trail}
              onTrail={(o) => goTo(o.file, o.line)}
              cursor={cursor}
              sync={sync}
              onSync={() => setDialog('sync')}
              canEdit={!locked}
              canSetGoal={!fixedSettings}
              onSaved={() => void paper.loadProject()}
              onShow={isTex && c.pdf && !phone ? showOnPage : undefined}
            />
          }
        />
      </div>
      {showsPage && (
        <>
          <Divider
            label="Width of the text"
            value={{ now: split * 100, min: 22, max: 78, text: `${Math.round(split * 100)} percent` }}
            onDrag={(e) => {
              const r = work.current!.getBoundingClientRect();
              dragger((x) => setSplit(Math.max(0.22, Math.min(0.78, (x - r.left) / r.width))))(e);
            }}
            onStep={(n) => widen(n * 0.02)}
            onReset={() => setSplit(SPLIT)}
          />
          <PdfPane
            projectId={projectId}
            file={file}
            compiling={c}
            onJump={goTo}
            onExplain={project.ai && !readOnly ? explainError : undefined}
            onBackward={(n, x, y) => void backward(n, x, y)}
            highlight={highlight}
            dark={theme === 'dark'}
            withNotes={withNotes}
            undecided={notes.all.filter((n) => n.kind === 'suggestion').length}
            outline={outline}
            onFirstPage={(canvas) => void savePicture(canvas)}
            present={presenting}
            onPresenting={() => setPresenting(false)}
          >
            {!focus && (
              <button className="icon-btn" onClick={() => setPageHidden(true)} title="Hide the page" aria-label="Hide the page">
                <Icon name="close" size={15} />
              </button>
            )}
          </PdfPane>
        </>
      )}
    </main>
  );

  const phoneNote = phone && writes && active ? notes.here.find((n) => n.id === active.id) : undefined;
  return (
    <div className={`ed mode-${mode} ${phone ? 'phone' : ''} ${focus ? `focus-${focus}` : ''}`} ref={screen}>
      {/* Submit has a heading of its own. */}
      {mode !== 'submit' && (
        <h1 className="visually-hidden">
          {project.name}, {stage}
        </h1>
      )}
      {!focus && (
        <TopBar
          name={project.name}
          readOnly={readOnly}
          canShare={HERE || role === 'owner'}
          silent={silent}
          sharing={sharing ? { says: sharingSays(sharing), bad: !!sharing.trouble || sharing.state !== 'shared' } : undefined}
          connected={connected}
          others={presence.filter((p) => p.id !== project.me.id)}
          modes={modes.header}
          mode={mode}
          notes={notes.open}
          phone={phone}
          column={paperMode ? column : undefined}
          onColumn={toggleColumn}
          onMode={chooseMode}
          onPalette={() => setCommands('all')}
          onShare={guest ? undefined : () => setDialog('share')}
          alone={alone}
          onFollow={reads ? undefined : (p) => p.file && goTo(p.file)}
          menu={(close) => (
            <ProjectMenu
              close={close}
              phone={phone}
              modes={phone ? MODES.map(([m]) => m).filter((m) => m !== 'read' && m !== 'write') : modes.menu}
              onMode={chooseMode}
              onRename={fixedSettings ? undefined : () => void rename()}
              onCopy={guest ? undefined : () => void copyProject()}
              onShare={() => setDialog('share')}
              onChat={HERE || alone ? undefined : () => openPanel('chat')}
              shares={HERE || role === 'owner'}
              alone={alone}
              guest={guest}
              onSync={HERE || guest ? undefined : () => setDialog('sync')}
              onAccess={guest ? undefined : () => setDialog('access')}
              onDevice={guest ? () => setDialog('device') : undefined}
              onWord={session.status.tex.pandoc ? () => void exportAs('docx') : undefined}
              onPanel={openPanel}
              onWords={() => setDialog('words')}
              onSettings={() => setSettings('project')}
              zip={`${base}/download.zip`}
              pdf={c.pdf ? `${base}/output.pdf?download=1` : undefined}
            />
          )}
        />
      )}
      {focus && (
        <button className="small leave-focus" onClick={() => setFocus(null)} title="Escape">
          Leave focus
        </button>
      )}

      {sync?.merging && (
        <div className="banner warn" role="status">
          <Icon name="alert" /> A merge is waiting for you. {sync.conflicts.length === 1 ? '1 file needs' : `${sync.conflicts.length} files need`} a decision.
          <button className="small" onClick={() => setDialog('sync')}>
            Resolve
          </button>
        </div>
      )}
      {trouble && (
        <div className="banner warn" role="alert">
          <Icon name="alert" /> Your last changes are not saved. {trouble}
          <a className="button small" href={`${base}/download.zip`}>
            Download a copy
          </a>
        </div>
      )}
      <FolderBar project={project} onLook={() => setDialog('access')} />
      {!connected && (
        <div className="banner info" role="status">
          <Spinner /> No connection to the server.{' '}
          {keeps
            ? "What you type is safe on this device, and is sent when the connection is back. Keep this page open: it can't load again until then."
            : 'Keep this tab open: this browser lets nothing be stored, so what you type is only in this tab until the connection is back.'}
        </div>
      )}

      <div className="ed-body">
        {leftColumn}
        {mode === 'history' ? (
          <main className="stage" data-region="page">
            <HistoryView key={changedSince} projectId={projectId} readOnly={fixedSettings} marked={!!session.status.tex.latexdiff} since={changedSince} />
          </main>
        ) : mode === 'submit' ? (
          <main className="stage" data-region="page">
            <SubmitView
              projectId={projectId}
              readOnly={fixedSettings}
              me={project.me}
              replyVersion={replyVersion}
              start={submitPart}
              onOpen={goTo}
              onGo={fromSubmit}
            />
          </main>
        ) : mode === 'read' ? (
          <main className="stage">
            <ReadView
              projectId={projectId}
              role={role}
              writes={modes.header.includes('write')}
              settled={settled}
              finished={finished}
              outline={outline}
              onNotes={(mine) => openPanel('notes', mine && 'mine')}
              onChanges={(version) => (setChangedSince(version), go('history'))}
              compiling={c}
              notes={notes.all}
              onPage={notes.onPage}
              tools={tools}
              active={active?.id ?? null}
              focus={active?.focus ?? 0}
              onActive={setActive}
              dark={theme === 'dark'}
              phone={phone}
              suggesting={tracking}
              highlight={highlight}
              reload={() => void notes.reload().then(paper.loadComments)}
              onOpen={goTo}
              onProblems={() => {
                chooseMode('write');
                setListing(true);
              }}
              onCurrentPage={setPage}
              onFirstPage={(canvas) => void savePicture(canvas)}
              viewer={viewer}
              present={presenting}
              onPresenting={() => setPresenting(false)}
            />
          </main>
        ) : (
          writeView
        )}
      </div>

      {phone && !focus && (
        <PhoneBar
          items={[
            {
              id: 'read',
              icon: 'pdf',
              label: 'Read',
              on: mode === 'read' && !column && panel !== 'notes',
              count: reads || guest ? 0 : problems.errors.length,
              onClick: () => (setPanel(null), chooseMode('read')),
            },
            ...(modes.header.includes('write')
              ? [
                  {
                    id: 'write',
                    icon: 'edit',
                    label: 'Write',
                    on: writes && !column && panel !== 'notes',
                    onClick: () => (setPanel(null), chooseMode('write')),
                  },
                ]
              : []),
            {
              id: 'contents',
              icon: 'outline',
              label: 'Contents',
              on: column && paperMode && !panel,
              onClick: () => (column && paperMode && !panel ? setSmallColumn(false) : openPanel(null)),
            },
            {
              id: 'notes',
              icon: 'comment',
              label: 'Notes',
              on: panel === 'notes',
              count: notes.open,
              onClick: () => (panel === 'notes' ? closePanel() : openPanel('notes')),
            },
            // The bars leave little of a window that is low, as it is at a zoom of 400%.
            ...(low && writes ? [{ id: 'focus', icon: 'fit', label: 'Focus', onClick: () => setFocus('text') }] : []),
            { id: 'more', icon: 'more', label: 'More', onClick: () => setCommands('only') },
          ]}
        />
      )}
      {phone && panel === 'notes' && paperMode && (
        <Sheet label="All notes" onClose={closePanel}>
          {allNotes}
        </Sheet>
      )}
      {phoneNote && (
        <Sheet label="Note" onClose={() => setActive(null)}>
          <NoteCard note={phoneNote} tools={tools} active onClose={() => setActive(null)} />
        </Sheet>
      )}
      {phone && writes && draft && (
        <Sheet label="New comment" onClose={dropDraft}>
          <NewNote quote={draft.quote} tools={tools} busy={drafting} onSend={(body) => void sendDraft(body)} onCancel={dropDraft} />
        </Sheet>
      )}

      {commands && (
        <Palette
          commands={commandList}
          files={reads ? [] : tree.filter((e) => e.type === 'file' && !/(^|\/)\.gitkeep$/.test(e.path)).map((e) => e.path)}
          outline={outline}
          only={commands === 'only'}
          onFile={(p) => goTo(p)}
          onLine={(l, f) => {
            const o = reads && outline.find((x) => x.file === f && x.line === l);
            if (o) return openEntry(o);
            return f ? goTo(f, l) : inText((ed) => ed.gotoLine(l));
          }}
          onClose={() => setCommands(null)}
        />
      )}
      {settings && (
        <SettingsDialog
          project={project}
          tree={tree}
          prefs={prefs}
          setPrefs={setPrefs}
          autoCompile={c.auto}
          onAutoCompile={c.setAuto}
          readOnly={fixedSettings}
          desktop={!!session.status.desktop}
          start={settings}
          onClose={() => setSettings(null)}
          onSaved={() => void paper.loadProject()}
        />
      )}
      {dialog === 'sync' && (
        <SyncDialog
          projectId={projectId}
          projectName={project.name}
          readOnly={locked}
          onClose={() => {
            setDialog(null);
            void paper.loadSync();
          }}
          onOpenFile={(p) => (setDialog(null), goTo(p))}
          onStatus={paper.setSync}
        />
      )}
      {dialog === 'share' && alone && (
        <WithOthers desktop={!!session.status.desktop} onClose={() => setDialog(null)} onSync={() => setDialog('sync')} onFolder={() => setDialog('access')} />
      )}
      {dialog === 'share' && HERE && (
        <ShareHere project={project} sharing={sharing} onClose={() => setDialog(null)} onChanged={() => void paper.loadProject()} />
      )}
      {dialog === 'share' && !HERE && !alone && (
        <ShareDialog project={project} members={members} present={presence} onClose={() => setDialog(null)} onSaved={() => void paper.loadProject()} />
      )}
      {dialog === 'access' && (
        <AccessDialog
          project={project}
          address={session.status.address ?? location.origin}
          onClose={() => setDialog(null)}
          onSaved={() => void paper.loadProject()}
        />
      )}
      {dialog === 'device' && <DeviceDialog onClose={() => setDialog(null)} />}
      {links.dialog}
      {dialog === 'words' && (
        <WordCountWindow
          projectId={projectId}
          goal={project.wordGoal}
          canEdit={!fixedSettings}
          onSaved={() => void paper.loadProject()}
          onClose={() => setDialog(null)}
        />
      )}
      {writing.dialogs}
      {assist && (
        <AssistDialog
          projectId={projectId}
          selected={assist.text}
          ask={assist.ask}
          onApply={(t) => {
            editor.current?.suggest(assist.from, assist.to, t);
            setAssist(null);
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
          }}
          onClose={() => setExplain(null)}
        />
      )}
    </div>
  );
}
