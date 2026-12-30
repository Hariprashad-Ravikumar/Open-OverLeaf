import { useEffect, useRef, useState } from 'react';
import { get, post, timeAgo } from '../api';
import { Avatar, Icon, toastError } from '../components/ui';

export interface ChatMessage {
  id: string;
  body: string;
  createdAt: number;
  userId: string;
  userName: string;
  color: string;
}

export function ChatPanel({ projectId, version, meId, onClose }: { projectId: string; version: number; meId: string; onClose: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null);

  const load = () => get<ChatMessage[]>(`/api/projects/${projectId}/chat`).then(setMessages).catch(toastError);
  useEffect(() => void load(), [projectId, version]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages.length]);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setText('');
    try {
      await post(`/api/projects/${projectId}/chat`, { body });
      await load();
    } catch (e) {
      setText(body);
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
              <div className="comment-body">{m.body}</div>
            </div>
          );
        })}
      </div>
      <div className="chat-input">
        <textarea
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Write a message"
          aria-label="Message to everyone in the project"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button className="icon-btn" onClick={send} disabled={!text.trim()} title="Send" aria-label="Send">
          <Icon name="send" />
        </button>
      </div>
    </>
  );
}
