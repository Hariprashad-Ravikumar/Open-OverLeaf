import { useEffect, useState, type ReactNode } from 'react';
import { plain, type CompileResult, type LogEntry } from '../api';
import { useHere } from '../live';
import { Icon, Menu, Spinner, keys } from '../components/ui';
import { LogPanel } from './LogPanel';
import { PdfViewer, type PdfBox } from './PdfViewer';

interface Props {
  projectId: string;
  result: CompileResult | null;
  running: boolean;
  /** The PDF on screen; null until there is one. */
  build: string | null;
  part: boolean;
  logs: boolean;
  onLogs: (show: boolean) => void;
  onCompile: () => void;
  onStop: () => void;
  /** The choices under the arrow next to Compile. */
  options: (close: () => void) => ReactNode;
  onClean: () => void;
  onJump: (file: string, line: number) => void;
  onExplain?: (e: LogEntry) => void;
  onBackward: (page: number, x: number, y: number) => void;
  highlight: { boxes: PdfBox[]; nonce: number } | null;
  dark: boolean;
  onFirstPage?: (canvas: HTMLCanvasElement) => void;
}

const s = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The PDF, the button that makes it and what TeX said about it. */
export function PdfPane(p: Props) {
  const { result, running, logs } = p;
  const { fetching } = useHere();
  const errors = result?.entries.filter((e) => e.severity === 'error') ?? [];
  const warnings = result?.entries.filter((e) => e.severity === 'warning').length ?? 0;
  const [hidden, setHidden] = useState<string | null>(null);
  // A long compile says how long it has been.
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!running) return;
    const t = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running]);

  const said = fetching
    ? { kind: '', icon: 'download', text: `Getting ${fetching}` }
    : !result
      ? null
      : result.status === 'timeout'
        ? { kind: 'error', icon: 'alert', text: 'Timed out' }
        : errors.length
          ? { kind: 'error', icon: 'alert', text: s(errors.length, 'error') }
          : result.status !== 'success'
            ? { kind: 'error', icon: 'alert', text: 'Failed' }
            : warnings
              ? { kind: 'warning', icon: 'info', text: s(warnings, 'warning') }
              : { kind: 'success', icon: 'check', text: result.part ? 'This chapter only' : 'Up to date' };
  // "Up to date" is not true while the next one is on its way.
  const status = running && said?.kind === 'success' ? null : said;
  const first = errors[0];

  const lead = (
    <>
      <span role="status" className="visually-hidden">
        {running || !status ? '' : result?.pdf === false ? `No PDF. ${status.text}` : status.text}
      </span>
      <div className="compile-group">
        <button
          className="primary compile-btn"
          onClick={running ? p.onStop : p.onCompile}
          title={running ? 'Stop compiling' : `Compile (${keys('Mod+Enter')})`}
        >
          {running ? <Spinner size={13} /> : <Icon name="play" size={13} />}
          {running ? (seconds >= 3 ? `Stop, ${seconds} s` : 'Compiling') : 'Compile'}
        </button>
        <Menu
          trigger={(open, isOpen) => (
            <button className="primary compile-more" onClick={open} aria-label="Compile options" aria-haspopup="menu" aria-expanded={isOpen}>
              <Icon name="chevronDown" size={14} />
            </button>
          )}
        >
          {p.options}
        </Menu>
      </div>
      {status && (
        <button
          className={`ghost small compile-status ${status.kind} ${logs ? 'on' : ''}`}
          onClick={() => p.onLogs(!logs)}
          aria-pressed={logs}
          title={logs ? 'Back to the PDF' : 'What TeX reported'}
        >
          <Icon name={status.icon} size={14} />
          <span className="status-text">{status.text}</span>
          {errors.length > 0 && <span className="visually-hidden">Show the log</span>}
        </button>
      )}
    </>
  );

  return (
    <section className="pane pdf-pane" aria-label="PDF">
      <PdfViewer
        url={p.build ? `/api/projects/${p.projectId}/output.pdf?build=${p.build}${p.part ? '&part=1' : ''}` : null}
        downloadUrl={`/api/projects/${p.projectId}/output.pdf?download=1`}
        highlight={p.highlight}
        onBackward={p.onBackward}
        dark={p.dark}
        lead={lead}
        busy={running}
        onFirstPage={p.onFirstPage}
        covered={logs}
        cover={
          logs ? (
            <LogPanel
              projectId={p.projectId}
              result={result}
              onExplain={p.onExplain}
              onJump={p.onJump}
              onClearCache={p.onClean}
              onClose={() => p.onLogs(false)}
            />
          ) : first && !running && hidden !== result!.buildId ? (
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
                <button className="small ghost" onClick={() => p.onLogs(true)}>
                  All {errors.length}
                </button>
              )}
              <button className="icon-btn" onClick={() => setHidden(result!.buildId)} aria-label="Hide this message">
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null
        }
      />
    </section>
  );
}
