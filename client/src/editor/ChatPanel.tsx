import { useEffect, useRef, useState } from 'react';
import { get, post, timeAgo, type Member } from '../api';
import { MentionBox, MessageText, messageOf, NO_DRAFT } from '../components/Mentions';
import { Avatar, Icon, toastError } from '../components/ui';

export interface ChatMessage {
  id: string;
  body: string;
  createdAt: number;
  userId: string;
  userName: string;
  color: string;
  names?: Record<string, string>;
}

export function ChatPanel({
  projectId,
  version,
  members,
  meId,
  onClose,
}: {
  projectId: string;
  version: number;
  members: Member[];
  meId: string;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState(NO_DRAFT);
  const list = useRef<HTMLDivElement>(null);

  const load = () => get<ChatMessage[]>(`/api/projects/${projectId}/chat`).then(setMessages).catch(toastError);
  useEffect(() => void load(), [projectId, version]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages.length]);

  const send = async () => {
    const body = messageOf(draft, members);
    if (!body) return;
    setDraft(NO_DRAFT);
    try {
      await post(`/api/projects/${projectId}/chat`, { body });
      await load();
    } catch (e) {
      setDraft(draft);
      toastError(e);
    }
  };

  return (
    <>
      <div className="panel-head">
        <h2>Chat</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close chat">
          <Icon name="close" />
        </button>
      </div>
      <div className="comment-list" ref={list}>
        {messages.length === 0 && (
          <div className="empty small-empty">
            <Icon name="chat" size={26} />
            <p>Everyone in the project sees what you write here. It stays on this server and is not pushed to GitHub.</p>
          </div>
        )}
        {messages.map((m, i) => {
          const grouped = i > 0 && messages[i - 1].userId === m.userId && m.createdAt - messages[i - 1].createdAt < 5 * 60_000;
          return (
            <div key={m.id} className={`chat-msg ${m.userId === meId ? 'mine' : ''} ${grouped ? 'grouped' : ''}`}>
              {!grouped && (
                <div className="comment-head">
                  <Avatar name={m.userName} color={m.color} size={20} /> <b>{m.userName}</b> <span className="muted small">{timeAgo(m.createdAt)}</span>
                </div>
              )}
              <MessageText body={m.body} names={m.names} people={members} meId={meId} />
            </div>
          );
        })}
      </div>
      <div className="chat-input">
        <MentionBox
          rows={2}
          value={draft}
          onChange={setDraft}
          people={members}
          meId={meId}
          placeholder="Write a message, @ to mention"
          label="Message to everyone in the project"
          sendOn="enter"
          onSend={send}
        />
        <button className="icon-btn" onClick={send} disabled={!draft.text.trim()} title="Send" aria-label="Send">
          <Icon name="send" />
        </button>
      </div>
    </>
  );
}
