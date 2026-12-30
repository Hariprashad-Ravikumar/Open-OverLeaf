import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { del, post, timeAgo, type Comment, type Member } from '../api';
import { MentionBox, MessageText, messageOf, NO_DRAFT } from '../components/Mentions';
import { askFirst, Icon, toastError } from '../components/ui';

interface Props {
  projectId: string;
  comments: Comment[];
  members: Member[];
  /** A thread that a link leads to. */
  asked: string | null;
  currentFile: string | null;
  draft: { file: string; anchor: string; quote: string } | null;
  meId: string;
  canResolve: boolean;
  isOwner: boolean;
  onCancelDraft: () => void;
  onFocusThread: (c: Comment) => void;
  onClose: () => void;
  /** The suggestions tab, and how many wait. */
  suggestions: ReactNode;
  suggestionCount: number;
  /** Open threads in the whole project. */
  commentCount: number;
  tab: 'changes' | 'comments';
  onTab: (t: 'changes' | 'comments') => void;
}

export function CommentsPanel({
  projectId,
  comments,
  members,
  asked,
  currentFile,
  draft,
  meId,
  canResolve,
  isOwner,
  onCancelDraft,
  onFocusThread,
  onClose,
  suggestions,
  suggestionCount,
  commentCount,
  tab,
  onTab,
}: Props) {
  const [showResolved, setShowResolved] = useState(false);
  const [allFiles, setAllFiles] = useState(false);
  const [text, setText] = useState(NO_DRAFT);

  const threads = useMemo(() => {
    const byThread = new Map<string, Comment[]>();
    for (const c of comments) {
      if (!byThread.has(c.threadId)) byThread.set(c.threadId, []);
      byThread.get(c.threadId)!.push(c);
    }
    return [...byThread.values()]
      .filter((t) => (allFiles || !t[0].file || t[0].file === currentFile) && (showResolved || !t[0].resolved))
      .sort((a, b) => b[b.length - 1].createdAt - a[a.length - 1].createdAt);
  }, [comments, currentFile, allFiles, showResolved]);

  // It may be in another file than the open one until that opens.
  const found = !!asked && threads.some((t) => t[0].threadId === asked);
  useEffect(() => {
    if (!found) return;
    const card = document.getElementById(`thread-${asked}`);
    card?.scrollIntoView({ block: 'center' });
    card?.focus();
  }, [found, asked]);

  const send = async (body: string, extra: Record<string, unknown>) => {
    try {
      await post(`/api/projects/${projectId}/comments`, { body, ...extra });
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };

  const sendDraft = async () => {
    if (!draft || !(await send(messageOf(text, members), draft))) return;
    setText(NO_DRAFT);
    onCancelDraft();
  };

  return (
    <>
      <div className="panel-head">
        <div className="review-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'changes'} className={tab === 'changes' ? 'active' : ''} onClick={() => onTab('changes')}>
            Suggestions{suggestionCount > 0 && <span className="count">{suggestionCount}</span>}
          </button>
          <button role="tab" aria-selected={tab === 'comments'} className={tab === 'comments' ? 'active' : ''} onClick={() => onTab('comments')}>
            Comments{commentCount > 0 && <span className="count quiet">{commentCount}</span>}
          </button>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close review" title="Close">
          <Icon name="close" />
        </button>
      </div>
      {tab === 'changes' ? suggestions : commentsView()}
    </>
  );

  function commentsView() {
    return (
      <>
        <div className="comment-filters">
          <label className="check small">
            <input type="checkbox" checked={allFiles} onChange={(e) => setAllFiles(e.target.checked)} /> All files
          </label>
          <label className="check small">
            <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Resolved
          </label>
        </div>
        {draft && (
          <div className="comment-thread draft">
            <blockquote>{draft.quote}</blockquote>
            <MentionBox
              autoFocus
              rows={3}
              value={text}
              onChange={setText}
              people={members}
              meId={meId}
              label="Your comment"
              placeholder={members.length > 1 ? 'Add a comment, @ to mention' : 'Add a comment'}
              sendOn="mod-enter"
              onSend={sendDraft}
            />
            <div className="row end">
              <button className="ghost small" onClick={onCancelDraft}>
                Cancel
              </button>
              <button className="primary small" disabled={!text.text.trim()} onClick={sendDraft}>
                Comment
              </button>
            </div>
          </div>
        )}
        <div className="comment-list">
          {threads.length === 0 && !draft && (
            <div className="empty small-empty">
              <Icon name="comment" size={26} />
              <p>
                No comments {allFiles ? 'in this project' : 'in this file'}.{' '}
                {!allFiles && commentCount > 0 ? `There are ${commentCount} in other files.` : 'Select some text and press Comment to start one.'}
              </p>
            </div>
          )}
          {threads.map((t) => (
            <Thread
              key={t[0].threadId}
              thread={t}
              members={members}
              asked={t[0].threadId === asked}
              projectId={projectId}
              meId={meId}
              canResolve={canResolve}
              isOwner={isOwner}
              showFile={allFiles}
              send={send}
              onFocus={() => onFocusThread(t[0])}
            />
          ))}
        </div>
      </>
    );
  }
}

function Thread({
  thread,
  members,
  asked,
  projectId,
  meId,
  canResolve,
  isOwner,
  showFile,
  send,
  onFocus,
}: {
  thread: Comment[];
  members: Member[];
  asked: boolean;
  projectId: string;
  meId: string;
  canResolve: boolean;
  isOwner: boolean;
  showFile: boolean;
  send: (b: string, e: Record<string, unknown>) => Promise<boolean>;
  onFocus: () => void;
}) {
  const [reply, setReply] = useState(NO_DRAFT);
  const root = thread[0];
  return (
    <div className={`comment-thread ${root.resolved ? 'resolved' : ''} ${asked ? 'asked' : ''}`} id={`thread-${root.threadId}`} tabIndex={-1}>
      {root.file ? (
        <button className="quote-btn" onClick={onFocus} title="Show in the editor">
          {showFile && <span className="muted small">{root.file}</span>}
          <blockquote>{root.quote || '(text)'}</blockquote>
        </button>
      ) : (
        <p className="muted small">About the whole paper{root.quote && `: ${root.quote}`}</p>
      )}
      {thread.map((c) => (
        <div key={c.id} className="comment">
          <div className="comment-head">
            <b>{c.userName}</b> <span className="muted small">{timeAgo(c.createdAt)}</span>
            {(c.userId === meId || isOwner) && (
              <button
                className="icon-btn tiny"
                title="Delete"
                aria-label="Delete comment"
                onClick={async () => {
                  if (c.id === root.id && !(await askFirst({ title: 'Delete the whole thread?', action: 'Delete', danger: true }))) return;
                  await del(`/api/projects/${projectId}/comments/${c.id}`).catch(toastError);
                }}
              >
                <Icon name="trash" size={12} />
              </button>
            )}
          </div>
          <MessageText body={c.body} names={c.names} people={members} meId={meId} />
        </div>
      ))}
      <div className="row">
        <MentionBox
          value={reply}
          onChange={setReply}
          people={members}
          meId={meId}
          label={`Reply to ${root.userName}`}
          placeholder="Reply"
          sendOn="enter"
          onSend={async () => {
            if (await send(messageOf(reply, members), { threadId: root.threadId })) setReply(NO_DRAFT);
          }}
        />
        {canResolve && (
          <button
            className="small"
            onClick={() => post(`/api/projects/${projectId}/comments/${root.threadId}/resolve`, { resolved: !root.resolved }).catch(toastError)}
          >
            <Icon name={root.resolved ? 'restore' : 'check'} size={13} /> {root.resolved ? 'Reopen' : 'Resolve'}
          </button>
        )}
      </div>
    </div>
  );
}
