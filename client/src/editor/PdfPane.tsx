import { useEffect, useRef, useState, type ReactNode } from 'react';
import { plain, type LogEntry } from '../api';
import { Icon, keys, Menu } from '../components/ui';
import { LogPanel } from './LogPanel';
import { PdfViewer, type PdfBox, type PdfViewerHandle } from './PdfViewer';
import { Present, usePresent } from './page/Present';
import type { Pdf } from './page/usePdf';
import { compileSays, problemsOf } from './problems';
import type { Compiling } from './shell/useCompile';
import { useHere } from '../live';

/** What the compile says, as a sentence. A long one says how long it has been. */
export function useCompileText(c: Compiling): { text: string; kind: string } {
  const { fetching } = useHere();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!c.running) return;
    const t = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [c.running]);
  if (fetching) return { kind: 'running', text: `Getting ${fetching}` };
  return compileSays(c, seconds);
}

interface MenuProps {
  projectId: string;
  build: { build: string; mine: boolean } | null;
  /** Whether the server can make a PDF with the remarks in it. */
  withNotes: boolean;
  /** Suggestions that nobody decided on yet. The pages show them as if they were accepted. */
  undecided?: number;
  /** Whether a tab that follows each compile is of use to this person. */
  follows?: boolean;
  onPrint?: (withNotes: boolean) => void;
  close: () => void;
  onPresent: () => void;
}

/** What can be done with the finished pages. The same in Write and in Read. */
export function PagesMenu({ projectId, build, withNotes, undecided = 0, follows = true, onPrint, close, onPresent }: MenuProps) {
  const base = `/api/projects/${projectId}`;
  return (
    <>
      {undecided > 0 && <p className="menu-says">Includes {undecided === 1 ? '1 undecided suggestion' : `${undecided} undecided suggestions`}</p>}
      <a href={`${base}/output.pdf?download=1`} onClick={close}>
        <Icon name="download" /> Download the PDF
      </a>
      {withNotes && (
        <a href={`${base}/notes.pdf`} onClick={close}>
          <Icon name="comment" /> Download the PDF with the notes
        </a>
      )}
      {onPrint && (
        <button onClick={() => (close(), onPrint(false))}>
          <Icon name="print" /> Print <span className="menu-note">{keys('Mod+P')}</span>
        </button>
      )}
      {onPrint && withNotes && (
        <button onClick={() => (close(), onPrint(true))}>
          <Icon name="print" /> Print with the notes
        </button>
      )}
      {__BROWSER_EDITION__ || !follows ? (
        <a href={`${base}/output.pdf?build=${build?.build}`} target="_blank" rel="noreferrer" onClick={close}>
          <Icon name="external" /> Open in a new tab
        </a>
      ) : (
        <a href={`/project/${projectId}?view=pages`} target="_blank" rel="noreferrer" onClick={close}>
          <Icon name="external" /> Open in a tab that follows each compile
        </a>
      )}
      <button onClick={() => (close(), onPresent())}>
        <Icon name="monitor" /> Present full screen
      </button>
    </>
  );
}

interface Props {
  projectId: string;
  compiling: Compiling;
  onJump: (file: string, line: number) => void;
  onExplain?: (e: LogEntry) => void;
  onBackward: (page: number, x: number, y: number) => void;
  highlight: { boxes: PdfBox[]; nonce: number } | null;
  dark: boolean;
  withNotes: boolean;
  undecided: number;
  onFirstPage?: (canvas: HTMLCanvasElement) => void;
  /** Someone asked for the full screen. */
  present: boolean;
  onPresenting: () => void;
  /** Goes at the far right: closing the page. */
  children?: ReactNode;
}

/** The page beside the text, the button that makes it and what TeX said about it. */
export function PdfPane(p: Props) {
  const { compiling: c } = p;
  const viewer = useRef<PdfViewerHandle>(null);
  const [showing, setShowing] = useState<Pdf | null>(null);
  const pdf = useRef<Pdf | null>(null);
  const present = usePresent(p.present, p.onPresenting, pdf, setShowing);
  const { errors } = problemsOf(c.result?.entries);
  const [hidden, setHidden] = useState<string | null>(null);
  const says = useCompileText(c);
  const first = errors[0];
  const url = c.pdf && `/api/projects/${p.projectId}/output.pdf?build=${c.pdf.build}${c.pdf.mine ? '&part=1' : ''}`;

  const end = (
    <>
      <button
        className={`compile-status ${says.kind} ${c.logs ? 'on' : ''}`}
        onClick={() => c.setLogs(!c.logs)}
        aria-pressed={c.logs}
        title={c.logs ? 'Back to the pages' : 'What TeX reported'}
      >
        {says.text}
      </button>
      {/* The seconds of a long compile are not worth hearing one by one. */}
      <span role="status" className="visually-hidden">
        {c.running ? '' : c.result?.pdf === false ? `No PDF. ${says.text}` : says.text}
      </span>
      <div className={`compile-group ${!c.auto && c.stale && !c.running ? 'due' : ''}`}>
        <button
          className="small compile-btn"
          onClick={c.running ? c.stop : () => void c.compile()}
          title={c.running ? 'Stop compiling' : `Compile (${keys('Mod+Enter')})`}
        >
          {c.running ? 'Stop' : 'Compile'}
        </button>
        <Menu
          align="right"
          trigger={(open, isOpen) => (
            <button className="small compile-more" onClick={open} aria-label="Compile options" aria-haspopup="menu" aria-expanded={isOpen}>
              <Icon name="chevronDown" size={14} />
            </button>
          )}
        >
          {(close) => <CompileMenu c={c} close={close} />}
        </Menu>
      </div>
      {p.children}
    </>
  );

  return (
    <section className="pane pdf-pane" aria-label="Pages" data-region="page">
      <PdfViewer
        ref={viewer}
        url={url}
        highlight={p.highlight}
        onBackward={p.onBackward}
        dark={p.dark}
        end={end}
        more={(close, open) => (
          <PagesMenu projectId={p.projectId} build={c.pdf} withNotes={p.withNotes} undecided={p.undecided} close={close} onPresent={() => setShowing(open)} />
        )}
        onPdf={(next) => ((pdf.current = next), present())}
        busy={c.running}
        onFirstPage={p.onFirstPage}
        covered={c.logs}
        cover={
          c.logs ? (
            <LogPanel
              projectId={p.projectId}
              result={c.result}
              onExplain={p.onExplain}
              onJump={p.onJump}
              onClearCache={c.clean}
              onClose={() => c.setLogs(false)}
            />
          ) : first && !c.running && hidden !== c.result!.buildId ? (
            <div className="error-strip" role="alert">
              <Icon name="alert" size={16} />
              <div className="error-strip-text">
                <b>{plain(first)}</b>
                {first.hint && <span>{first.hint}</span>}
              </div>
              {first.file && first.line && (
                <button className="small" onClick={() => p.onJump(first.file!, first.line!)}>
                  {first.file}, line {first.line}
                </button>
              )}
              {errors.length > 1 && (
                <button className="small ghost" onClick={() => c.setLogs(true)}>
                  All {errors.length}
                </button>
              )}
              <button className="icon-btn" onClick={() => setHidden(c.result!.buildId)} aria-label="Hide this message">
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null
        }
      />
      {showing && <Present pdf={showing} start={viewer.current?.current() ?? 1} onClose={(page) => (setShowing(null), viewer.current?.goTo(page))} />}
    </section>
  );
}

function CompileMenu({ c, close }: { c: Compiling; close: () => void }) {
  const box = (label: string, on: boolean, set: (on: boolean) => void, title?: string) => (
    <label className="menu-check" title={title}>
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /> {label}
    </label>
  );
  return (
    <>
      {box('Compile as I type', c.auto, c.setAuto)}
      {box('Stop at the first error', c.stopOnError, c.setStopOnError)}
      {box('Only the chapter I have open', c.only, c.setOnly, 'For documents split with \\include. Keeps page numbers, references and citations.')}
      {box(
        'Draft: skip pictures',
        c.draft,
        c.setDraft,
        'Boxes stand in for the pictures, so a paper with many of them compiles faster. Others keep the full paper.',
      )}
      <hr />
      <button onClick={() => (close(), void c.clean())}>
        <Icon name="restore" /> Compile from scratch
      </button>
    </>
  );
}
