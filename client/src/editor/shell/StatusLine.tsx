import { useEffect, useRef, useState } from 'react';
import { plain, type LogEntry, type ProjectInfo, type SyncStatus } from '../../api';
import { Icon } from '../../components/ui';
import type { OutlineEntry } from '../outline';
import { problemsOf, sayProblems } from '../problems';
import { WritingCount } from '../WritingCount';

interface Props {
  project: ProjectInfo;
  /** Null until the first compile. */
  entries: LogEntry[] | null;
  /** The list of problems is open. */
  listing: boolean;
  onList: (open: boolean) => void;
  onJump: (file: string, line: number) => void;
  trail: OutlineEntry[];
  onTrail: (o: OutlineEntry) => void;
  cursor: { line: number; column: number };
  sync: SyncStatus | null;
  onSync: () => void;
  canEdit: boolean;
  onSaved: () => void;
  /** Shows the line the cursor is in on the page. */
  onShow?: () => void;
}

/** The line under the text: what is wrong, where the cursor is, how long the paper is. */
export function StatusLine(p: Props) {
  const problems = problemsOf(p.entries ?? []);
  const any = problems.errors.length + problems.warnings.length > 0;
  return (
    <>
      {p.listing && <ProblemList list={[...problems.errors, ...problems.warnings]} onJump={p.onJump} onClose={() => p.onList(false)} />}
      <footer className="editor-foot" aria-label="Status">
        {p.entries &&
          (any ? (
            <button
              className={`foot-btn problems ${problems.errors.length ? 'error' : ''}`}
              onClick={() => p.onList(!p.listing)}
              aria-expanded={p.listing}
              title="List the problems (F8 goes to the next one)"
            >
              {sayProblems(problems)}
            </button>
          ) : (
            <span className="hide-s">No problems</span>
          ))}
        <nav className="trail" aria-label="Where you are">
          {p.trail.map((o) => (
            <button key={`${o.file}:${o.line}`} onClick={() => p.onTrail(o)}>
              {o.title.replace(/\$/g, '')}
            </button>
          ))}
        </nav>
        <span className="spacer" />
        {p.sync?.linked && (
          <button className="foot-btn hide-xs" onClick={p.onSync} title="GitHub sync">
            <Icon name="github" size={12} /> {p.sync.branch}
            {p.sync.changes.length > 0 && `, ${p.sync.changes.length} to commit`}
          </button>
        )}
        <WritingCount projectId={p.project.id} goal={p.project.wordGoal} canEdit={p.canEdit} onSaved={p.onSaved} />
        <span className="hide-xs">
          Line {p.cursor.line}, column {p.cursor.column + 1}
        </span>
        {p.onShow && (
          <button className="foot-btn hide-s" onClick={p.onShow} title="Show this line on the page">
            Show on the page <Icon name="arrowRight" size={12} />
          </button>
        )}
      </footer>
    </>
  );
}

function ProblemList({ list, onJump, onClose }: { list: LogEntry[]; onJump: (file: string, line: number) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('button')?.focus();
  }, []);
  const move = (by: number) => {
    const all = [...box.current!.querySelectorAll<HTMLElement>('.problem')];
    all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus();
  };
  return (
    <div
      className="problem-list"
      ref={box}
      role="region"
      aria-label="Problems"
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          move(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
          before?.focus?.();
        }
      }}
    >
      {list.map((e, i) => (
        <button key={i} className={`problem ${e.severity}`} disabled={!e.file || !e.line} onClick={() => onJump(e.file!, e.line!)}>
          <Icon name={e.severity === 'error' ? 'alert' : 'info'} size={14} title={e.severity === 'error' ? 'Error' : 'Warning'} />
          <span>{plain(e)}</span>
          {e.file && (
            <span className="problem-place">
              {e.file}
              {e.line ? `, line ${e.line}` : ''}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
