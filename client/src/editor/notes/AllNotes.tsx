import { useEffect, useMemo, useRef, useState } from 'react';
import { useKeptFocus } from '../../components/focus';
import { askFirst, Icon } from '../../components/ui';
import { PanelHead } from '../PanelHead';
import { filterNotes, type Note, type NoteFilter } from './model';
import { NoteCard, type NoteTools } from './NoteCard';

interface Props {
  notes: Note[];
  tools: NoteTools;
  file: string | null;
  active: string | null;
  /** Suggestions in files whose notes this server can't list. */
  elsewhere: { path: string; count: number }[];
  /** Decides on every suggestion in the open file. Missing when no text is open, or for people who can't. */
  onSettleAll?: (accept: boolean) => void;
  readOnly: boolean;
  /** Starts with the resolved ones in the list. With `mine` it starts with this person's own, and those come first that something happened to. */
  resolved?: boolean | 'mine';
  /** Says where a note is, for people who know the pages and not the files. */
  where?: (n: Note) => string;
  onShow: (n: Note) => void;
  onOpenFile: (path: string) => void;
  onBack: () => void;
}

/** Every comment and suggestion of the project in one list. */
export function AllNotes({ notes, tools, file, active, elsewhere, onSettleAll, readOnly, resolved = false, where, onShow, onOpenFile, onBack }: Props) {
  const [filter, setFilter] = useState<NoteFilter>({ kind: 'all', user: resolved === 'mine' ? tools.meId : '', file: null, resolved: !!resolved });
  const set = (f: Partial<NoteFilter>) => setFilter((was) => ({ ...was, ...f }));
  const shown = useMemo(() => {
    const list = filterNotes(notes, filter);
    const news = (n: Note) => !!n.resolved || !!n.replies?.some((r) => r.user.id !== tools.meId);
    return resolved === 'mine' && filter.user === tools.meId ? [...list.filter(news), ...list.filter((n) => !news(n))] : list;
  }, [notes, filter]);
  const files = [...new Set(notes.flatMap((n) => (n.file ? [n.file] : [])))].sort();
  const me = tools.members.filter((m) => m.id === tools.meId);
  const people = [...new Map([...notes.flatMap((n) => [n.user, ...(n.replies ?? []).map((r) => r.user)]), ...me].map((u) => [u.id, u])).values()];
  const found = !!active && shown.some((n) => n.id === active);
  useEffect(() => {
    if (found) document.querySelector(`.all-notes-list [data-note="${CSS.escape(active!)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [found, active]);
  const here = notes.filter((n) => n.kind === 'suggestion' && n.file === file);
  const filtered = filter.kind !== 'all' || !!filter.user || filter.file !== null;
  const rest = elsewhere.filter((f) => f.path !== file);
  const list = useRef<HTMLDivElement>(null);
  useKeptFocus(list, () => list.current?.parentElement?.querySelector<HTMLElement>('.panel-head h2'), '.note-card');

  return (
    <>
      <PanelHead title="All notes" onBack={onBack} />
      <div className="note-filters">
        <select className="small" aria-label="Kind" value={filter.kind} onChange={(e) => set({ kind: e.target.value as NoteFilter['kind'] })}>
          <option value="all">Everything</option>
          <option value="comment">Comments</option>
          <option value="suggestion">Suggestions</option>
        </select>
        <select className="small" aria-label="Person" value={filter.user} onChange={(e) => set({ user: e.target.value })}>
          <option value="">Everyone</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {!where && (
          <select className="small" aria-label="File" value={filter.file ?? ''} onChange={(e) => set({ file: e.target.value || null })}>
            <option value="">All files</option>
            {files.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        )}
        <label className="check small">
          <input type="checkbox" checked={filter.resolved} onChange={(e) => set({ resolved: e.target.checked })} /> Resolved
        </label>
      </div>
      <div className="panel-body all-notes-list" ref={list}>
        {/* Only while the suggestions are in sight. */}
        {onSettleAll && here.length > 1 && filter.kind !== 'comment' && (
          <div className="row settle-all">
            <button className="small" title={`Every suggestion in ${file}`} onClick={() => onSettleAll(true)}>
              Accept all
            </button>
            <button
              className="small"
              title={`Every suggestion in ${file}`}
              onClick={async () => {
                const ok = await askFirst({
                  title: `Reject all ${here.length} suggestions?`,
                  body: `This applies to ${file}, the file that is open.`,
                  action: 'Reject all',
                  danger: true,
                });
                if (ok) onSettleAll(false);
              }}
            >
              Reject all
            </button>
          </div>
        )}
        {shown.map((n) => (
          <NoteCard
            key={n.id}
            note={n}
            tools={tools}
            active={n.id === active}
            quoted
            place={where ? where(n) : n.file ? `${n.file}${n.line ? `, line ${n.line}` : ''}` : 'The whole paper'}
            onShow={() => onShow(n)}
          />
        ))}
        {!shown.length && (
          <div className="empty small-empty">
            <Icon name="comment" size={26} />
            <p>
              {filtered
                ? 'Nothing fits these filters.'
                : `No open notes.${readOnly ? '' : ' Select some words and press Comment, or switch from Editing to Suggesting above the text.'}`}
            </p>
          </div>
        )}
        {rest.length > 0 && (
          <div className="other-files">
            <p className="muted small">Suggestions in other files</p>
            {rest.map((f) => (
              <button key={f.path} className="link small" onClick={() => onOpenFile(f.path)}>
                {f.path} ({f.count})
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
