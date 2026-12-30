import { useEffect, useState } from 'react';
import { plain, type CompileResult, type LogEntry } from '../api';
import { Icon } from '../components/ui';

interface Props {
  projectId: string;
  result: CompileResult | null;
  onJump: (file: string, line: number) => void;
  onClearCache: () => void;
  onClose: () => void;
  /** Asks the model about an error; missing when no model is set up. */
  onExplain?: (e: LogEntry) => void;
}

export function LogPanel({ projectId, result, onJump, onClearCache, onClose, onExplain }: Props) {
  const [tab, setTab] = useState<'issues' | 'raw' | 'console'>('issues');
  const [raw, setRaw] = useState<string | null>(null);
  const [showBoxes, setShowBoxes] = useState(false);

  useEffect(() => {
    setRaw(null);
  }, [result?.buildId]);
  useEffect(() => {
    if (tab === 'raw' && raw === null)
      fetch(`/api/projects/${projectId}/output.log`)
        .then((r) => r.text())
        .then(setRaw);
  }, [tab, raw, projectId]);

  if (!result)
    return (
      <div className="log-panel">
        <div className="empty">
          <Icon name="log" size={30} />
          <b>Nothing compiled yet</b>
        </div>
      </div>
    );
  const errors = result.entries.filter((e) => e.severity === 'error');
  const warnings = result.entries.filter((e) => e.severity === 'warning');
  const boxes = result.entries.filter((e) => e.severity === 'typesetting');

  return (
    <div className="log-panel">
      <div className="log-tabs" role="tablist" aria-label="Log">
        <button role="tab" aria-selected={tab === 'issues'} className={tab === 'issues' ? 'active' : ''} onClick={() => setTab('issues')}>
          Issues
          {errors.length > 0 && <span className="count error">{errors.length}</span>}
          {warnings.length > 0 && <span className="count warning">{warnings.length}</span>}
        </button>
        <button role="tab" aria-selected={tab === 'raw'} className={tab === 'raw' ? 'active' : ''} onClick={() => setTab('raw')}>
          Raw log
        </button>
        <button role="tab" aria-selected={tab === 'console'} className={tab === 'console' ? 'active' : ''} onClick={() => setTab('console')}>
          latexmk output
        </button>
        <div className="spacer" />
        <button className="ghost small" onClick={onClearCache} title="Delete build files and compile from scratch">
          <Icon name="restore" size={14} /> <span className="wide-only">Recompile from scratch</span>
        </button>
        <button className="icon-btn" onClick={onClose} title="Back to the PDF" aria-label="Close the log">
          <Icon name="close" />
        </button>
      </div>
      {tab === 'issues' && (
        <div className="log-list">
          <div className={`log-summary ${result.status}`}>
            {result.status === 'success' && (
              <>
                {result.part ? `Only ${result.part}: compiled` : 'Compiled'} in {(result.durationMs / 1000).toFixed(1)} s
                {result.pages ? `, ${result.pages} page${result.pages === 1 ? '' : 's'}` : ''}. No errors.
              </>
            )}
            {result.status === 'failure' && (
              <>
                The PDF was made, but TeX reported {errors.length} error{errors.length === 1 ? '' : 's'}. Fix {errors.length === 1 ? 'it' : 'them'} so the
                output is reliable.
              </>
            )}
            {result.status === 'error' && <>No PDF was produced. The first error below is usually the cause.</>}
            {result.status === 'timeout' && (
              <>The compile ran out of time and was stopped. Look for an endless loop, or ask the admin to raise the time limit.</>
            )}
          </div>
          {[...errors, ...warnings].map((e, i) => (
            <Entry key={i} e={e} onJump={onJump} onExplain={e.severity === 'error' ? onExplain : undefined} />
          ))}
          {boxes.length > 0 && (
            <button className="ghost small boxes-toggle" onClick={() => setShowBoxes(!showBoxes)}>
              <Icon name={showBoxes ? 'chevronDown' : 'chevronRight'} size={12} /> {boxes.length} layout warning{boxes.length === 1 ? '' : 's'} (overfull or
              underfull boxes)
            </button>
          )}
          {showBoxes && boxes.map((e, i) => <Entry key={`b${i}`} e={e} onJump={onJump} />)}
          {errors.length === 0 && warnings.length === 0 && boxes.length === 0 && <p className="muted small pad">Nothing to report.</p>}
        </div>
      )}
      {tab === 'raw' && <pre className="raw-log">{raw ?? 'Loading...'}</pre>}
      {tab === 'console' && <pre className="raw-log">{result.output || '(empty)'}</pre>}
    </div>
  );
}

function Entry({ e, onJump, onExplain }: { e: LogEntry; onJump: (file: string, line: number) => void; onExplain?: (e: LogEntry) => void }) {
  const [open, setOpen] = useState(false);
  const canJump = !!e.file && !!e.line;
  return (
    <div className={`log-entry ${e.severity}`}>
      <div className="log-entry-head">
        <Icon name={e.severity === 'error' ? 'alert' : 'info'} size={14} />
        <span className="log-message">{plain(e)}</span>
        {canJump && (
          <button className="link small" onClick={() => onJump(e.file!, e.line!)}>
            {e.file}:{e.line}
          </button>
        )}
      </div>
      {e.hint && <div className="log-hint">{e.hint}</div>}
      {onExplain && canJump && (
        <button className="small" onClick={() => onExplain(e)}>
          <Icon name="wand" size={13} /> Explain and fix
        </button>
      )}
      {e.context && (
        <>
          <button className="link small" onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show'} log context
          </button>
          {open && <pre className="log-context">{e.context}</pre>}
        </>
      )}
    </div>
  );
}
