import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { chapterAt } from '../../../../shared/folios';
import { post, type Role } from '../../api';
import { Icon, keys, Menu, toast, toastError } from '../../components/ui';
import { LogPanel } from '../LogPanel';
import { useMedia, usePersisted } from '../hooks';
import { keep, readKept, useKept } from '../notes/kept';
import type { Note } from '../notes/model';
import { NewNote, NoteCard, type NoteTools } from '../notes/NoteCard';
import { Stack } from '../notes/Placed';
import { PagesMenu, useCompileText } from '../PdfPane';
import { PdfViewer, type PageSide, type PdfBox, type PdfViewerHandle } from '../PdfViewer';
import { Sheet } from '../shell/Sheet';
import type { OutlineEntry } from '../outline';
import type { Compiling } from '../shell/useCompile';
import { NO_OUTCOME } from '../../../../shared/outcome';
import { useAge, useSince } from './age';
import { foundOn } from './find';
import { boxTop, columnFor, keepOn, noteBox } from './geometry';
import { selectedWords, type PageWords } from './layer';
import type { Laid, Met } from './Page';
import { PageMarks, type Chosen } from './PageMarks';
import { Present, usePresent } from './Present';
import { printKeys, printPdf } from './print';
import { Finished, OutcomeLine, useOutcome, useReaders, WhoRead } from './Reading';
import { SourceBox } from './SourceBox';
import type { Pdf } from './usePdf';

interface Props {
  projectId: string;
  role: Role;
  /** Whether Write is one of this person's stages. */
  writes: boolean;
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
  /** The contents, which know the printed numbers of the pages. */
  outline: OutlineEntry[];
  /** Opens the list of all notes, or only of this person's own, with those first that something happened to. */
  onNotes: (mine: boolean) => void;
  /** Shows what changed since a version. */
  onChanges: (version: string) => void;
  /** Goes up when someone comes to see what became of their notes. */
  settled: number;
  /** Goes up when somebody has read the paper. */
  finished: number;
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

/** A place on a page, with the words there if there are any. */
interface At {
  page: number;
  x: number;
  y: number;
  quote?: string;
  before?: string;
  after?: string;
  /** Below the last of the words. */
  bottom?: number;
}
/** What is being written. A comment on the whole paper has no place of its own and stands where it was begun. */
type Making = { what: 'comment'; at: At | null; from: { page: number; y: number } } | { what: 'source'; at: At; suggest: boolean };

/** The paper to read, with its notes beside it. */
export function ReadView(p: Props) {
  const { projectId, role, compiling: c, notes, tools, active, onActive, phone } = p;
  const base = `/api/projects/${projectId}`;
  const mayComment = p.onPage && !tools.silent;
  const maySuggest = p.onPage && role !== 'viewer';
  const mayEdit = p.onPage && (role === 'owner' || role === 'editor');
  const box = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  const [words, setWords] = useState<PageWords | null>(null);
  /** Where someone clicked without selecting anything. */
  const [spot, setSpot] = useState<(At & { words: boolean }) | null>(null);
  // Words that nobody sent yet are still there after a reload, in the box they were typed in.
  const kept = { comment: `new.${projectId}`, source: `source.${projectId}` };
  const writing = () => !!(readKept(kept.comment) || readKept(kept.source));
  const [makingKept, setMaking] = useKept<Making | null>(`making.${projectId}`, null, (m) => !m);
  const [begun] = useState(writing);
  const [touched, setTouched] = useState(false);
  const making = touched || begun ? makingKept : null;
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = usePersisted('ool.readHint', true);
  const [showing, setShowing] = useState<Pdf | null>(null);
  const pdf = useRef<Pdf | null>(null);
  /** The same one, for what has to wait until the pages are there. */
  const [opened, setOpened] = useState<Pdf | null>(null);
  const laid = useRef(new Map<number, Laid>());
  const says = useCompileText(c);
  /** A phone has no other place for the log. */
  const log = phone && c.logs && role !== 'viewer';
  const touch = useMedia('(pointer: coarse)');
  const [resolved, setResolved] = useState(false);
  const open = notes.filter((n) => !n.resolved);
  /** The one that is being looked at shows in any case. */
  const shown = notes.filter((n) => !n.resolved || resolved || n.id === active);
  const done = notes.length - open.length;
  /** Before the first layout there is no width to go by. */
  const room = phone ? 0 : columnFor(width || Infinity);
  const [beside, setBeside] = usePersisted('ool.notesBeside', true);
  const column = beside ? room : 0;
  const narrow = !column;
  const owner = tools.members.find((m) => m.role === 'owner')?.name ?? 'the owner';
  const outcome = useOutcome(projectId, notes);
  const { readers, reload: askReaders } = useReaders(projectId, p.finished);
  const age = useAge(projectId, c);
  const since = useSince(projectId, !mayEdit && !__BROWSER_EDITION__, `${p.finished} ${c.pdf?.build} ${readers?.length}`);
  const makingNow = useRef(making);
  makingNow.current = making;

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const present = usePresent(p.present, p.onPresenting, pdf, setShowing);

  // The browser's own selection, so that it works with a finger too.
  useEffect(() => {
    if (!mayComment) return;
    let t = 0;
    const look = () => {
      const s = getSelection();
      if (!s || s.isCollapsed || !s.rangeCount) return setWords(null);
      const range = s.getRangeAt(0);
      const start = range.startContainer;
      const page = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>('.pdf-page');
      const mine = page && box.current?.contains(page) ? laid.current.get(Number(page.dataset.page)) : undefined;
      setWords(mine ? selectedWords(range, mine.text, mine.el, mine.scale) : null);
      if (mine) setSpot(null);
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
  }, [mayComment]);

  const start = (next: Making) => {
    if (making && writing()) return toast('Send or cancel what you are writing first.');
    setTouched(true);
    setMaking(next);
    setSpot(null);
    setWords(null);
    onActive(null);
    getSelection()?.removeAllRanges();
  };
  const comment = (at: At | null) => start({ what: 'comment', at, from: p.viewer.current?.here() ?? { page: 1, y: 0 } });
  /** Shows this person's notes in the list, those first that something happened to. Resolved ones stand beside the page as well. */
  const showSettled = (on: boolean) => {
    setResolved(on);
    if (on) p.onNotes(true);
  };
  useEffect(() => {
    if (p.settled && width) showSettled(true);
  }, [p.settled, !!width]);

  const print = (withNotes: boolean, range?: { from: number; to: number }) =>
    void printPdf(
      withNotes
        ? `${base}/notes.pdf?inline=1${range ? `&pages=${range.from}-${range.to}` : ''}`
        : `${base}/output.pdf?build=${c.pdf?.build}${c.pdf?.mine ? '&part=1' : ''}`,
    );
  const printNow = useRef<(() => void) | null>(null);
  printNow.current = c.pdf ? () => print(false) : null;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!printKeys(e) || !printNow.current || document.querySelector('.modal, .present')) return;
      e.preventDefault();
      printNow.current();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  const send = async (body: string) => {
    if (making?.what !== 'comment') return;
    setBusy(true);
    try {
      const at = making.at;
      const place = at ? { page: at.page, x: at.x, y: at.y, quote: at.quote, before: at.before, after: at.after } : {};
      const r = await post<{ note?: Note; id?: string; exact?: boolean; part?: boolean }>(`${base}/notes`, { ...place, body });
      keep(kept.comment, null);
      setMaking(null);
      if (at?.quote && r.exact === false)
        toast(r.part ? 'The comment stands at the first of the two passages.' : 'The comment stands at the paragraph, not at the exact words.');
      p.reload();
      // The new note takes the focus as soon as it is there.
      onActive(r.note?.id ?? r.id ?? null, true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  // A note without a place on the page stands where someone was reading when they opened it.
  const now = shown.find((n) => n.id === active);
  const [stand, setStand] = useState<{ id: string; page: number; y: number } | null>(null);
  const placeless = !!now && !noteBox(now);
  useLayoutEffect(() => setStand(placeless ? { id: now!.id, ...(p.viewer.current?.here() ?? { page: 1, y: 0 }) } : null), [now?.id, placeless]);

  const makingCard = making && (
    <>
      {making.what === 'comment' ? (
        <NewNote kept={kept.comment} tools={tools} quote={making.at?.quote} busy={busy} onSend={(b) => void send(b)} onCancel={() => setMaking(null)} />
      ) : (
        <SourceBox
          projectId={projectId}
          at={making.at}
          suggest={making.suggest}
          decides={mayEdit ? undefined : owner}
          onOpen={p.writes ? p.onOpen : undefined}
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
    const down = (at: { page: number; y: number }) => (tops[at.page - 1] ?? 0) + Math.max(0, at.y - 8) * scale;
    const items: { id: string; want: number; note: Note | null }[] = shown.map((n) => ({
      id: n.id,
      want: boxTop([noteBox(n)!].filter(Boolean), tops, scale) ?? (stand?.id === n.id ? down(stand) : 0),
      note: n,
    }));
    if (making) items.push({ id: 'making', want: down(making.at ?? (making.what === 'comment' ? making.from : making.at)), note: null });
    items.sort((a, b) => a.want - b.want);
    return (
      <>
        {items.length ? (
          <Stack items={items} active={making ? 'making' : active} gap={20} label="Notes on the paper">
            {({ note }) => (note ? card(note) : makingCard)}
          </Stack>
        ) : (
          <p className="read-none">
            {done ? 'No open comments.' : 'No comments yet.'} {mayComment && 'Select words on the page to leave one.'}
          </p>
        )}
        {done > 0 && (
          <button className="link small show-resolved" aria-expanded={resolved} onClick={() => setResolved(!resolved)}>
            {resolved ? 'Hide resolved' : `Show resolved (${done})`}
          </button>
        )}
      </>
    );
  };

  const tool = (label: string, next: () => void) => (
    <button className="small ghost" onMouseDown={(e) => e.preventDefault()} onClick={next}>
      {label}
    </button>
  );
  const wordTools = (at: At) => (
    <>
      {tool('Comment', () => comment(at))}
      {maySuggest && tool('Suggest a change', () => start({ what: 'source', at, suggest: true }))}
      {mayEdit && !p.suggesting && tool('Edit', () => start({ what: 'source', at, suggest: false }))}
    </>
  );
  /** What someone writes about stays marked while they write. */
  const chosen = (page: number): Chosen | null => (making?.at?.page === page ? { ...making.at, kind: making.what === 'comment' ? 'comment' : 'insert' } : null);
  const over = (page: number, scale: number, l: Laid | null) => {
    const wide = (pdf.current?.sizes[page - 1]?.width ?? 612) * scale;
    const low = phone || touch;
    const spotHere = spot?.page === page && !making && spot;
    const pop = (top: number, body: ReactNode) => (
      <div className="page-pop page-note" style={{ top }}>
        {body}
      </div>
    );
    const floats = narrow && !phone;
    const note = floats && now && !making && (noteBox(now) ? noteBox(now)!.page === page : stand?.id === now.id && stand.page === page) ? now : null;
    const makes = floats && making ? (making.at ?? (making.what === 'comment' ? making.from : null)) : null;
    const pencil = mayEdit && !p.suggesting ? 'Edit this paragraph' : 'Suggest a change to this paragraph';
    return (
      <>
        <PageMarks page={page} scale={scale} laid={l} notes={shown} active={active} onActive={(id) => onActive(id, true)} draft={chosen(page)} />
        {words?.page === page && !making && (
          <PageBar label="The selected words" low={low} at={{ x: words.x * scale, y: words.bottom * scale + 6 }} width={wide}>
            {wordTools(words)}
          </PageBar>
        )}
        {spotHere && !spotHere.words && (
          <PageBar label="This place on the page" at={{ x: spotHere.x * scale - 40, y: spotHere.y * scale + 10 }} width={wide}>
            {tool('Comment here', () => comment({ page, x: spotHere.x, y: spotHere.y, bottom: spotHere.y }))}
          </PageBar>
        )}
        {spotHere && maySuggest && (
          <button
            className="page-pop pencil"
            style={{ top: spotHere.y * scale - 14 }}
            onClick={() => start({ what: 'source', at: { page, x: spotHere.x, y: spotHere.y }, suggest: !mayEdit || p.suggesting })}
            aria-label={pencil}
            title={pencil}
          >
            <Icon name="edit" size={15} />
          </button>
        )}
        {note && pop((noteBox(note)?.v ?? stand!.y) * scale + 8, card(note))}
        {makes?.page === page && pop((making!.at ? (making!.at.bottom ?? making!.at.y + 12) : makes.y) * scale + 8, makingCard)}
      </>
    );
  };

  // Choosing a note, in the list, with the keyboard or from the news, brings its words into view. For the news, the pages and
  // the places of the notes have to arrive first.
  const seen = useRef<string | null>(null);
  const place = now && noteBox(now);
  const known = !!now?.boxes;
  useEffect(() => {
    if (!active) return void (seen.current = null);
    if (seen.current === active || !opened || !known || !box.current) return;
    seen.current = active;
    if (!place) return;
    const page = box.current.querySelector<HTMLElement>(`[data-page="${place.page}"]`)?.getBoundingClientRect();
    const frame = box.current.querySelector('.pdf-scroll')!.getBoundingClientRect();
    const y = page ? page.top + (place.v / (opened.sizes[place.page - 1]?.height ?? 1)) * page.height : -1;
    if (y < frame.top + 40 || y > frame.bottom - 80) p.viewer.current?.goTo(place.page, place.v - place.height);
  }, [active, known, !!place, opened]);

  const activeNow = useRef(active);
  activeNow.current = active;
  const onPoint = useCallback(
    (page: number, x: number, y: number, met: Met) => {
      if (makingNow.current) return;
      if (met.note) {
        setSpot(null);
        return onActive(met.note, true);
      }
      // The first click only puts an open note away.
      const away = !!activeNow.current && !met.words;
      setSpot(mayComment && !away ? { page, x, y, words: met.words } : null);
      onActive(null);
    },
    [mayComment, onActive],
  );
  /** The words that the search stands at, as if someone had selected them. */
  const searched = (page: number): At | null => {
    const l = laid.current.get(page);
    const range = foundOn(page);
    const at = l && range ? selectedWords(range, l.text, l.el, l.scale) : null;
    if (!at) toast('This page is still being drawn. Try again in a moment.');
    return at;
  };
  const undecided = open.filter((n) => n.kind === 'suggestion').length;

  return (
    <section className="pane read-pane" aria-label="The paper" data-region="page" ref={box}>
      <PdfViewer
        ref={p.viewer}
        url={c.pdf && `${base}/output.pdf?build=${c.pdf.build}${c.pdf.mine ? '&part=1' : ''}`}
        highlight={p.highlight}
        dark={p.dark}
        busy={c.running}
        outline={p.outline}
        remember={projectId}
        maxWidth={phone ? undefined : 900}
        onFirstPage={p.onFirstPage}
        onPdf={(next) => ((pdf.current = next), setOpened(next), present())}
        onPage={p.onCurrentPage}
        onLaid={(n, l) => (l ? laid.current.set(n, l) : laid.current.delete(n))}
        onPoint={onPoint}
        covered={log}
        onUncover={() => c.setLogs(false)}
        cover={log && <LogPanel projectId={projectId} result={c.result} onJump={p.onOpen} onClearCache={c.clean} />}
        beside={narrow ? null : { room: column, draw }}
        found={
          mayComment && !making
            ? (page) => (
                <>
                  <button className="small" onClick={() => ((at) => at && comment(at))(searched(page))}>
                    Comment on this
                  </button>
                  {maySuggest && (
                    <button className="small ghost" onClick={() => ((at) => at && start({ what: 'source', at, suggest: true }))(searched(page))}>
                      Suggest a change
                    </button>
                  )}
                </>
              )
            : undefined
        }
        over={over}
        above={
          <>
            <p className="print-hint">To print every page of the paper, use Print in the menu above the pages.</p>
            <div role="status">
              {age && (
                <p className="read-age">
                  {age}{' '}
                  {!c.running && (
                    <button className="link" onClick={() => void c.whole(true)}>
                      Make new pages
                    </button>
                  )}
                </p>
              )}
            </div>
            {/* Whoever writes here sees it happen, unless they come to look. */}
            {(outcome ? outcome.since || !mayEdit || resolved : since) && (
              <OutcomeLine
                projectId={projectId}
                outcome={outcome ?? NO_OUTCOME}
                open={resolved}
                onOpen={showSettled}
                onShow={(page, y) => p.viewer.current?.goTo(page, y)}
                since={since?.at ?? null}
                onChanges={() => p.onChanges(since!.version)}
              />
            )}
            {hint && mayComment && open.length > 0 && (
              // In the middle of the pages, which have the notes beside them.
              <p className="read-hint" style={{ marginRight: narrow ? 0 : column }}>
                Select words, or click a figure, to leave a comment.
                <button className="icon-btn tiny" onClick={() => setHint(false)} aria-label="Hide this hint">
                  <Icon name="close" size={13} />
                </button>
              </p>
            )}
          </>
        }
        tools={
          undecided ? (
            // The pages show suggestions as if they were accepted. Whoever takes them along says whether that is right.
            <Menu
              trigger={(show, isOpen) => (
                <button className="icon-btn" onClick={show} title="Download the PDF" aria-label="Download the PDF" aria-haspopup="menu" aria-expanded={isOpen}>
                  <Icon name="download" />
                </button>
              )}
            >
              {(close) => (
                <>
                  <a href={`${base}/output.pdf?download=1`} onClick={close}>
                    <Icon name="download" /> With the {undecided === 1 ? 'undecided suggestion' : `${undecided} undecided suggestions`}
                  </a>
                  <a href={`${base}/output.pdf?clean=1&download=1`} onClick={close}>
                    <Icon name="download" /> Without {undecided === 1 ? 'it' : 'them'}
                  </a>
                </>
              )}
            </Menu>
          ) : (
            <a className="icon-btn" href={`${base}/output.pdf?download=1`} title="Download the PDF" aria-label="Download the PDF">
              <Icon name="download" />
            </a>
          )
        }
        more={(close, doc) => {
          const chapter = chapterAt(p.outline, p.viewer.current?.current() ?? 1, doc.sizes.length);
          return (
            <>
              {room > 0 && (
                <button onClick={() => (close(), setBeside(!beside))}>
                  <Icon name="comment" /> {beside ? 'Hide the notes beside the page' : 'Show the notes beside the page'}
                </button>
              )}
              <PagesMenu
                projectId={projectId}
                build={c.pdf}
                withNotes={p.onPage && !__BROWSER_EDITION__}
                undecided={undecided}
                follows={role !== 'viewer' && p.writes}
                onPrint={print}
                chapter={chapter}
                close={close}
                onPresent={() => setShowing(doc)}
              />
            </>
          );
        }}
        end={
          <>
            {c.running ? (
              <span className="compile-status running">{says.text}</span>
            ) : (
              says.kind === 'error' &&
              p.writes && (
                <button className="compile-status error" onClick={p.onProblems} title="List the problems">
                  {says.text}
                </button>
              )
            )}
            {!phone && (
              <button className="small ghost" onClick={() => p.onNotes(false)}>
                {open.length ? `Notes (${open.length})` : 'Notes'}
              </button>
            )}
            {mayComment && (
              <Menu
                align="right"
                trigger={(show, isOpen) => (
                  <button className="small ghost" onClick={show} aria-haspopup="menu" aria-expanded={isOpen}>
                    Comment <Icon name="chevronDown" size={13} />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <button
                      onClick={() => {
                        close();
                        p.viewer.current?.find();
                        toast('Type the words you want to comment on, then press "Comment on this".', 'info', 7000);
                      }}
                    >
                      <Icon name="search" /> Comment on a passage
                    </button>
                    <button onClick={() => (close(), comment(null))}>
                      <Icon name="comment" /> Comment on the whole paper
                    </button>
                  </>
                )}
              </Menu>
            )}
            {readers &&
              // Telling somebody takes a server.
              !(__BROWSER_EDITION__ && role !== 'owner') &&
              (role === 'owner' ? (
                <WhoRead readers={readers} tools={tools} />
              ) : (
                <Finished
                  projectId={projectId}
                  tools={tools}
                  owner={owner}
                  notes={notes}
                  mine={readers.find((x) => x.user?.id === tools.meId)}
                  onDone={() => (askReaders(), p.reload())}
                />
              ))}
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

/** A few buttons at a place on the page. It never leaves the page, and on a touch screen it stands at the bottom, out of the way of the fingers. */
function PageBar({ label, at, width, low, children }: { label: string; at: { x: number; y: number }; width: number; low?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(at.x);
  useLayoutEffect(() => setLeft(keepOn(at.x, box.current!.offsetWidth, width)), [at.x, width]);
  return (
    <div ref={box} className={`page-pop page-tools ${low ? 'low' : ''}`} role="toolbar" aria-label={label} style={low ? undefined : { left, top: at.y }}>
      {children}
    </div>
  );
}
