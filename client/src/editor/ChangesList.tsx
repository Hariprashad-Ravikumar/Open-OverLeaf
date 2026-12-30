import { useEffect, useState } from 'react';
import { get, timeAgo, type Member } from '../api';
import { askFirst, Avatar, Icon } from '../components/ui';
import type { Change } from '../../../shared/tracking';

interface Props {
  projectId: string;
  file: string | null;
  changes: Change[];
  members: Member[];
  meId: string;
  /** Editors decide on every suggestion; reviewers can only take back their own. */
  canDecide: boolean;
  readOnly: boolean;
  version: number;
  onSettle: (ids: string[] | null, accept: boolean) => void;
  onFocus: (c: Change) => void;
  onOpenFile: (path: string) => void;
}

const clip = (s: string) => {
  const one = s.replace(/\s*\n\s*/g, ' ↵ ');
  return one.length > 180 ? `${one.slice(0, 120)} … ${one.slice(-40)}` : one;
};

export function ChangesList({ projectId, file, changes, members, meId, canDecide, readOnly, version, onSettle, onFocus, onOpenFile }: Props) {
  const [files, setFiles] = useState<{ path: string; count: number }[]>([]);
  useEffect(() => {
    const t = setTimeout(
      () =>
        get(`/api/projects/${projectId}/changes`)
          .then(setFiles)
          .catch(() => {}),
      400,
    );
    return () => clearTimeout(t);
  }, [projectId, changes.length, file, version]);
  const others = files.filter((f) => f.path !== file);

  return (
    <div className="comment-list">
      {canDecide && changes.length > 1 && (
        <div className="row review-all">
          <button className="small" onClick={() => onSettle(null, true)}>
            <Icon name="check" size={13} /> Accept all
          </button>
          <button
            className="small"
            onClick={async () => {
              if (
                await askFirst({
                  title: `Reject all ${changes.length} suggestions?`,
                  body: 'This applies to the file that is open.',
                  action: 'Reject all',
                  danger: true,
                })
              )
                onSettle(null, false);
            }}
          >
            <Icon name="close" size={13} /> Reject all
          </button>
        </div>
      )}
      {changes.length === 0 && (
        <div className="empty small-empty">
          <Icon name="edit" size={26} />
          <p>No suggestions in this file.{readOnly ? '' : ' Switch from Editing to Suggesting above the text, and your edits wait here for a decision.'}</p>
        </div>
      )}
      {changes.map((c) => {
        const who = members.find((m) => m.id === c.user);
        return (
          <div key={c.ids.join()} className="comment-thread change-card">
            <button className="quote-btn" onClick={() => onFocus(c)} title="Show in the editor">
              <span className="comment-head">
                <Avatar name={who?.name ?? c.name} color={who?.color ?? '#64748b'} size={20} />
                <b>{who?.name ?? c.name}</b> <span className="muted small">{timeAgo(c.time)}</span>
              </span>
              <span className="change-text">
                {c.deleted && <del>{clip(c.deleted)}</del>}
                {c.inserted && <ins>{clip(c.inserted)}</ins>}
              </span>
            </button>
            {!readOnly && (canDecide || c.user === meId) && (
              <div className="row end">
                {canDecide && (
                  <button className="small" onClick={() => onSettle(c.ids, true)}>
                    <Icon name="check" size={13} /> Accept
                  </button>
                )}
                <button className="small" onClick={() => onSettle(c.ids, false)}>
                  <Icon name="close" size={13} /> {canDecide ? 'Reject' : 'Take back'}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {others.length > 0 && (
        <div className="other-files">
          <p className="muted small">In other files</p>
          {others.map((f) => (
            <button key={f.path} className="link small" onClick={() => onOpenFile(f.path)}>
              {f.path} ({f.count})
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
