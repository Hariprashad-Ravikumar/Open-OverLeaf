import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, get, post, timeAgo, type Role } from '../../api';
import { Icon, toast, toastError } from '../../components/ui';
import { LogPanel } from '../LogPanel';
import { usePersisted } from '../hooks';
import type { Note } from '../notes/model';
import { NewNote, NoteCard, type NoteTools } from '../notes/NoteCard';
import { Stack } from '../notes/Placed';
import { PagesMenu, useCompileText } from '../PdfPane';
import { PdfViewer, type PageSide, type PdfBox, type PdfViewerHandle } from '../PdfViewer';
import { Sheet } from '../shell/Sheet';
import type { Compiling } from '../shell/useCompile';
import { boxTop } from './geometry';
import { selectedWords, type PageWords } from './layer';
import type { Laid } from './Page';
import { PageMarks } from './PageMarks';
import { Present, usePresent } from './Present';
import { SourceBox } from './SourceBox';
import type { Pdf } from './usePdf';

/** Notes stand beside the page when there is room for both. */
const COLUMN = 324;
const NARROW = 860;

interface Props {
  projectId: string;
  role: Role;
  compiling: Compiling;
  notes: Note[];
  /** False on a server that knows nothing of places on the page. */
  onPage: boolean;
  tools: NoteTools;
  active: string | null;
  focus: number;
  onActive: (id: string | null, focus?: boolean) => void;
  dark: boolean;
  phone: boolean;
  /** Edits become suggestions. */
  suggesting: boolean;
  highlight: { boxes: PdfBox[]; nonce: number } | null;
  /** Asks for the notes again. */
  reload: () => void;
  onOpen: (file: string, line: number) => void;
  /** Lists what TeX complained about, where it can be put right. */
  onProblems: () => void;
  onCurrentPage: (page: number) => void;
  onFirstPage?: (canvas: HTMLCanvasElement) => void;
  /** Lets the contents turn the pages. */
  viewer: React.RefObject<PdfViewerHandle | null>;
  present: boolean;
  onPresenting: () => void;
}

type Making = { what: 'remark'; at: PageWords | null } | { what: 'source'; at: { page: number; x: number; y: number; quote?: string }; suggest: boolean };

/** The paper to read, with its remarks beside it. */
export function ReadView(p: Props) {
  const { projectId, role, compiling: c, notes, tools, active, onActive, phone } = p;
  const base = `/api/projects/${projectId}`;
  const mayRemark = p.onPage;
  const maySuggest = p.onPage && role !== 'viewer';
  const mayEdit = p.onPage && (role === 'owner' || role === 'editor');
  const box = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  const [words, setWords] = useState<PageWords | null>(null);
  const [pencil, setPencil] = useState<{ page: number; x: number; y: number } | null>(null);
  const [making, setMaking] = useState<Making | null>(null);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = usePersisted('ool.readHint', true);
  const [showing, setShowing] = useState<Pdf | null>(null);
  const pdf = useRef<Pdf | null>(null);
  const laid = useRef(new Map<number, Laid>());
  const says = useCompileText(c);
  /** A phone has no other place for the log. */
  const log = phone && c.logs && role !== 'viewer';
  const open = notes.filter((n) => !n.resolved);
  /** Before the first layout there is no width to go by. */
  const narrow = phone || (width > 0 && width < NARROW);
  const makingNow = useRef(making);
  makingNow.current = making;

  useEffect(() => {
    const el = box.current!;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const present = usePresent(p.present, p.onPresenting, pdf, setShowing);

  // The browser's own selection, so that it works with a finger too.
  useEffect(() => {
    if (!mayRemark) return;
    let t = 0;
    const look = () => {
      const s = getSelection();
      if (!s || s.isCollapsed || !s.rangeCount) return setWords(null);
      const range = s.getRangeAt(0);
      const start = range.startContainer;
      const page = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>('.pdf-page');
      const mine = page && box.current?.contains(page) ? laid.current.get(Number(page.dataset.page)) : undefined;
      setWords(mine ? selectedWords(range, mine.text, mine.el, mine.scale) : null);
      if (mine) setPencil(null);
    };
    const soon = () => {
      clearTimeout(t);
      t = window.setTimeout(look, 180);
    };
    document.addEventListener('selectionchange', soon);
    return () => {
      clearTimeout(t);
      document.removeEventListener('selectionchange', soon);
    };
  }, [mayRemark]);

  const start = (next: Making) => {
    setMaking(next);
    setPencil(null);
    setWords(null);
    onActive(null);
    getSelection()?.removeAllRanges();
  };
  const send = async (body: string) => {
    if (making?.what !== 'remark') return;
    setBusy(true);
    try {
      const at = making.at;
      const place = at ? { page: at.page, x: at.x, y: at.y, quote: at.quote, before: at.before, after: at.after } : {};
      const r = await post<{ note?: Note; id?: string; exact?: boolean }>(`${base}/notes`, { ...place, body });
      setMaking(null);
      if (at && r.exact === false) toast('The remark stands at the paragraph. These words are not in the source as they are on the page.');
      p.reload();
      // The new note takes the focus as soon as it is there.
      onActive(r.note?.id ?? r.id ?? null, true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const makingCard = making && (
    <>
      {making.what === 'remark' ? (
        <NewNote tools={tools} quote={making.at?.quote} busy={busy} onSend={(b) => void send(b)} onCancel={() => setMaking(null)} />
      ) : (
        <SourceBox
          projectId={projectId}
          at={making.at}
          suggest={making.suggest}
          onOpen={p.onOpen}
          onClose={() => setMaking(null)}
          onSaved={() => {
            setMaking(null);
            p.reload();
            void c.compile();
          }}
        />
      )}
    </>
  );
  const card = (n: Note) => (
    <NoteCard
      note={n}
      tools={tools}
      active={n.id === active}
      focus={n.id === active ? p.focus : 0}
      quoted={!n.boxes?.length}
      onOpen={() => onActive(n.id)}
      onClose={() => onActive(null)}
      place={n.file === null ? 'The whole paper' : undefined}
    />
  );

  const draw = ({ tops, scale }: PageSide): ReactNode => {
    const items: { id: string; want: number; note: Note | null }[] = open.map((n) => ({ id: n.id, want: boxTop(n.boxes, tops, scale) ?? 0, note: n }));
    if (making) items.push({ id: 'making', want: making.at ? (tops[making.at.page - 1] ?? 0) + Math.max(0, making.at.y - 8) * scale : 0, note: null });
    items.sort((a, b) => a.want - b.want);
    if (!items.length) return <p className="read-none">No comments yet. {mayRemark && 'Select words on the page to leave one.'}</p>;
    return (
      <Stack items={items} active={making ? 'making' : active} gap={20} label="Notes on the paper">
        {({ note }) => (note ? card(note) : makingCard)}
      </Stack>
    );
  };

  const over = (page: number, scale: number, l: Laid | null) => {
    const picked = words?.page === page && !making && (
      <div
        className={`page-pop page-tools ${phone ? 'low' : ''}`}
        role="toolbar"
        aria-label="The selected words"
        style={phone ? undefined : { left: words.x * scale, top: words.bottom * scale + 6 }}
      >
        <button className="small ghost" onMouseDown={(e) => e.preventDefault()} onClick={() => start({ what: 'remark', at: words })}>
          Remark
        </button>
        {maySuggest && (
          <button className="small ghost" onMouseDown={(e) => e.preventDefault()} onClick={() => start({ what: 'source', at: words, suggest: true })}>
            Suggest a change
          </button>
        )}
        {mayEdit && !p.suggesting && (
          <button className="small ghost" onMouseDown={(e) => e.preventDefault()} onClick={() => start({ what: 'source', at: words, suggest: false })}>
            Edit
          </button>
        )}
      </div>
    );
    const here = narrow && !phone && active ? open.find((n) => n.id === active && n.boxes?.[0]?.page === page) : undefined;
    return (
      <>
        <PageMarks page={page} scale={scale} laid={l} notes={open} active={active} onActive={(id) => onActive(id, true)} />
        {picked}
        {pencil?.page === page && !making && (
          <button
            className="page-pop pencil"
            style={{ top: pencil.y * scale - 14 }}
            onClick={() => start({ what: 'source', at: pencil, suggest: !mayEdit || p.suggesting })}
            aria-label={mayEdit && !p.suggesting ? 'Edit this paragraph' : 'Suggest a change to this paragraph'}
            title={mayEdit && !p.suggesting ? 'Edit this paragraph' : 'Suggest a change to this paragraph'}
          >
            <Icon name="edit" size={15} />
          </button>
        )}
        {here && (
          <div className="page-pop page-note" style={{ top: here.boxes![0].v * scale + 8 }}>
            {card(here)}
          </div>
        )}
        {narrow && !phone && making && (making.at?.page ?? 1) === page && (
          <div className="page-pop page-note" style={{ top: making.at ? ('bottom' in making.at ? making.at.bottom : making.at.y + 12) * scale + 8 : 8 }}>
            {makingCard}
          </div>
        )}
      </>
    );
  };

  const now = open.find((n) => n.id === active);
  // Choosing a note, in the list or with the keyboard, brings its words into view.
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!active || seen.current === active) return void (seen.current = active);
    seen.current = active;
    const b = now?.boxes?.[0];
    if (!b || !box.current) return;
    const page = box.current.querySelector<HTMLElement>(`[data-page="${b.page}"]`)?.getBoundingClientRect();
    const frame = box.current.querySelector('.pdf-scroll')!.getBoundingClientRect();
    const y = page ? page.top + (b.v / (pdf.current?.sizes[b.page - 1]?.height ?? 1)) * page.height : -1;
    if (y < frame.top + 40 || y > frame.bottom - 80) p.viewer.current?.goTo(b.page, b.v - b.height);
  }, [active, now]);

  const onPoint = useCallback(
    (page: number, x: number, y: number) => {
      // The first click only puts an open note away.
      if (makingNow.current) return;
      setPencil(maySuggest ? { page, x, y } : null);
      onActive(null);
    },
    [maySuggest, onActive],
  );

  return (
    <section className="pane read-pane" aria-label="The paper" data-region="page" ref={box}>
      <PdfViewer
        ref={p.viewer}
        url={c.pdf && `${base}/output.pdf?build=${c.pdf.build}${c.pdf.mine ? '&part=1' : ''}`}
        highlight={p.highlight}
        dark={p.dark}
        busy={c.running}
        maxWidth={phone ? undefined : 900}
        onFirstPage={p.onFirstPage}
        onPdf={(next) => ((pdf.current = next), present())}
        onPage={p.onCurrentPage}
        onLaid={(n, l) => (l ? laid.current.set(n, l) : laid.current.delete(n))}
        onPoint={onPoint}
        covered={log}
        onUncover={() => c.setLogs(false)}
        cover={log && <LogPanel projectId={projectId} result={c.result} onJump={p.onOpen} onClearCache={c.clean} />}
        beside={narrow ? null : { room: COLUMN, draw }}
        over={over}
        above={
          hint && mayRemark ? (
            // In the middle of the pages, which have the notes beside them.
            <p className="read-hint" style={{ marginRight: narrow ? 0 : COLUMN }}>
              Select any words on the page to leave a remark.
              <button className="icon-btn tiny" onClick={() => setHint(false)} aria-label="Hide this hint">
                <Icon name="close" size={13} />
              </button>
            </p>
          ) : null
        }
        tools={
          <a className="icon-btn" href={`${base}/output.pdf?download=1`} title="Download the PDF" aria-label="Download the PDF">
            <Icon name="download" />
          </a>
        }
        more={(close, doc) => (
          <PagesMenu projectId={projectId} build={c.pdf} withNotes={p.onPage && !__BROWSER_EDITION__} close={close} onPresent={() => setShowing(doc)} />
        )}
        end={
          <>
            {c.running ? (
              <span className="compile-status running">{says.text}</span>
            ) : (
              says.kind === 'error' &&
              role !== 'viewer' && (
                <button className="compile-status error" onClick={p.onProblems} title="List the problems">
                  {says.text}
                </button>
              )
            )}
            {mayRemark && (
              <button className="small ghost" onClick={() => start({ what: 'remark', at: null })}>
                <span className="read-long">Remark on the whole paper</span>
                <span className="read-short">Remark</span>
              </button>
            )}
            {role === 'owner' ? <WhoRead projectId={projectId} /> : <Finished projectId={projectId} />}
          </>
        }
        none={
          !c.running && !c.pdf ? (
            <div className="empty">
              <Icon name="pdf" size={34} />
              <b>There is no PDF yet</b>
              <p>{says.kind === 'error' ? 'The last compile did not make one.' : 'Compile the paper to read it here.'}</p>
              <button onClick={() => void c.compile()}>Compile</button>
            </div>
          ) : undefined
        }
      />
      {phone && now && (
        <Sheet label="Note" onClose={() => onActive(null)}>
          {card(now)}
        </Sheet>
      )}
      {phone && making && (
        <Sheet label="New note" onClose={() => setMaking(null)}>
          {makingCard}
        </Sheet>
      )}
      {showing && <Present pdf={showing} start={p.viewer.current?.current() ?? 1} onClose={(page) => (setShowing(null), p.viewer.current?.goTo(page))} />}
    </section>
  );
}

interface Reader {
  user?: { name: string };
  name?: string;
  at: number;
}
const readerName = (r: Reader) => r.user?.name ?? r.name ?? 'Someone';

/** Tells the owner that this person is through. */
function Finished({ projectId }: { projectId: string }) {
  const [state, setState] = useState<'none' | 'ready' | 'busy' | 'done'>('ready');
  if (state === 'none') return null;
  return (
    <button
      className="small"
      disabled={state !== 'ready'}
      onClick={() => {
        setState('busy');
        post(`/api/projects/${projectId}/finished`).then(
          () => {
            setState('done');
            toast('The owner hears that you have read it.', 'success');
          },
          (e) => {
            setState(e instanceof ApiError && e.status === 404 ? 'none' : 'ready');
            toastError(e);
          },
        );
      }}
    >
      {state === 'done' ? 'Read' : 'I have read it'}
    </button>
  );
}

/** For the owner: who has read the paper, and when. */
function WhoRead({ projectId }: { projectId: string }) {
  const [list, setList] = useState<Reader[]>([]);
  useEffect(() => {
    get<Reader[]>(`/api/projects/${projectId}/finished`).then(
      (l) => setList(Array.isArray(l) ? [...l].sort((a, b) => b.at - a.at) : []),
      () => {},
    );
  }, [projectId]);
  const [last] = list;
  if (!last) return null;
  const all = list.map((r) => `${readerName(r)}, ${timeAgo(r.at)}`).join('\n');
  return (
    <span className="muted small read-by" title={all}>
      {readerName(last)} has read it, {timeAgo(last.at)}
      {list.length > 1 && <span className="visually-hidden">. Also {all}</span>}
    </span>
  );
}
