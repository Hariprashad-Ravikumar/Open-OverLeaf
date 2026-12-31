import { useEffect, useRef, useState } from 'react';
import { plain, type LogEntry, type ProjectInfo, type SyncStatus } from '../../api';
import { Icon } from '../../components/ui';
import { hostIcon } from '../../components/hosts';
import { useKeptFocus } from '../../components/focus';
import type { OutlineEntry } from '../outline';
import { problemsOf, sayProblems } from '../problems';
import type { Mark } from '../typingchecks';
import { WritingCount } from '../WritingCount';

interface Props {
  project: ProjectInfo;
  /** Null until the first compile. */
  entries: LogEntry[] | null;
  /** Mistakes that were marked while someone typed. */
  marks: Mark[];
  onMark: (m: Mark) => void;
  onFix: (m: Mark) => void;
  /** Open notes in the whole project. */
  notes: number;
  /** Opens the list of all notes. A phone has it in its bar. */
  onNotes?: () => void;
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
  canSetGoal: boolean;
  onSaved: () => void;
  /** Shows the line the cursor is in on the page. */
  onShow?: () => void;
}

/** The line under the text: what is wrong, where the cursor is, how long the paper is. */
export function StatusLine(p: Props) {
  const problems = problemsOf(p.entries ?? []);
  const some = problems.errors.length + problems.warnings.length > 0;
  const says = [some && sayProblems(problems), p.marks.length && `${p.marks.length} to check`].filter(Boolean).join(', ');
  return (
    <>
      {p.listing && (
        <ProblemList
          list={[...problems.errors, ...problems.warnings]}
          marks={p.marks}
          onJump={p.onJump}
          onMark={p.onMark}
          onFix={p.canEdit ? p.onFix : undefined}
          onClose={() => p.onList(false)}
        />
      )}
      <footer className="editor-foot" aria-label="Status">
        {(p.entries || p.marks.length > 0) &&
          (says ? (
            <button
              className={`foot-btn problems ${problems.errors.length ? 'error' : ''}`}
              onClick={() => p.onList(!p.listing)}
              aria-expanded={p.listing}
              title="List the problems (F8 goes to the next one)"
            >
              {says}
            </button>
          ) : (
            <span>No problems</span>
          ))}
        {p.onNotes && (
          <button className="foot-btn" onClick={p.onNotes} data-rail="review" title="All notes of the project in one list">
            {p.notes ? `${p.notes} ${p.notes === 1 ? 'note' : 'notes'}` : 'Notes'}
          </button>
        )}
        <nav className="trail" aria-label="Where you are">
          {p.trail.map((o) => (
            <button key={`${o.file}:${o.line}`} onClick={() => p.onTrail(o)}>
              {o.title.replace(/\$/g, '')}
            </button>
          ))}
        </nav>
        <span className="spacer" />
        {p.sync?.linked && (
          <button className="foot-btn hide-xs" onClick={p.onSync} title={p.sync.host ? `Sync with ${p.sync.host.name}` : 'Git sync'}>
            <Icon name={hostIcon(p.sync.host)} size={12} /> {p.sync.branch}
            {p.sync.changes.length > 0 && `, ${p.sync.changes.length} to commit`}
          </button>
        )}
        <WritingCount projectId={p.project.id} goal={p.project.wordGoal} canEdit={p.canSetGoal} onSaved={p.onSaved} />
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

interface ListProps extends Pick<Props, 'marks' | 'onMark' | 'onJump'> {
  list: LogEntry[];
  /** Missing for people who can't change the text. */
  onFix?: (m: Mark) => void;
  onClose: () => void;
}

function ProblemList({ list, marks, onJump, onMark, onFix, onClose }: ListProps) {
  const box = useRef<HTMLDivElement>(null);
  useKeptFocus(box, () => box.current, '.problem');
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
      tabIndex={-1}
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
      {marks.map((m, i) => (
        <div key={`m${i}`} className="problem-row">
          <button className="problem" onClick={() => onMark(m)}>
            <Icon name="info" size={14} title="To check" />
            <span>{m.message}</span>
            <span className="problem-place">line {m.line}</span>
          </button>
          {m.fix && onFix && (
            <button className="small" onClick={() => onFix(m)}>
              {m.fix.label}
            </button>
          )}
        </div>
      ))}
      {!list.length && !marks.length && <p className="problem-none">No problems.</p>}
    </div>
  );
}
