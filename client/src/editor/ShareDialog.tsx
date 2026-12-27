import { useEffect, useState } from 'react';
import { del, get, patch, post, type Member } from '../api';
import { Avatar, Icon, Modal, copyText, toastError } from '../components/ui';

export function ShareDialog({
  projectId,
  isOwner,
  members,
  meId,
  onClose,
}: {
  projectId: string;
  isOwner: boolean;
  members: Member[];
  meId: string;
  onClose: () => void;
}) {
  const [list, setList] = useState(members);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<'editor' | 'viewer'>('editor');
  const [links, setLinks] = useState<{ token: string; role: string }[]>([]);

  useEffect(() => setList(members), [members]);
  useEffect(() => {
    if (isOwner)
      get(`/api/projects/${projectId}/share-links`)
        .then(setLinks)
        .catch(() => {});
  }, [isOwner]);

  const linkUrl = (t: string) => `${location.origin}/join/${t}`;

  return (
    <Modal title="Share" onClose={onClose}>
      <p className="muted small">
        People with an account on this Open-OverLeaf server can edit with you live. Co-authors on their own Open-OverLeaf, or using git, work through GitHub
        sync instead.
      </p>
      {isOwner && (
        <div className="row">
          <input placeholder="Their username on this server" value={username} onChange={(e) => setUsername(e.target.value)} aria-label="Username" />
          <select value={role} onChange={(e) => setRole(e.target.value as 'editor' | 'viewer')} aria-label="Role">
            <option value="editor">Can edit</option>
            <option value="viewer">Can view</option>
          </select>
          <button
            className="primary"
            disabled={!username.trim()}
            onClick={async () => {
              try {
                setList(await post(`/api/projects/${projectId}/members`, { username, role }));
                setUsername('');
              } catch (e) {
                toastError(e);
              }
            }}
          >
            Add
          </button>
        </div>
      )}
      <div className="member-list">
        {list.map((m) => (
          <div key={m.id} className="member-row">
            <Avatar name={m.name} color={m.color} />
            <div>
              <div>
                {m.name} {m.id === meId && <span className="muted">(you)</span>}
              </div>
              <div className="muted small">@{m.username}</div>
            </div>
            <div className="spacer" />
            {m.role === 'owner' || !isOwner ? (
              <span className="muted small">{m.role === 'owner' ? 'Owner' : m.role === 'editor' ? 'Can edit' : 'Can view'}</span>
            ) : (
              <>
                <select
                  value={m.role}
                  aria-label={`Role for ${m.name}`}
                  onChange={async (e) => {
                    try {
                      setList(await patch(`/api/projects/${projectId}/members/${m.id}`, { role: e.target.value }));
                    } catch (err) {
                      toastError(err);
                    }
                  }}
                >
                  <option value="editor">Can edit</option>
                  <option value="viewer">Can view</option>
                </select>
                <button
                  className="icon-btn danger"
                  title="Remove"
                  aria-label={`Remove ${m.name}`}
                  onClick={async () => {
                    try {
                      setList(await del(`/api/projects/${projectId}/members/${m.id}`));
                    } catch (err) {
                      toastError(err);
                    }
                  }}
                >
                  <Icon name="close" />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      {isOwner && (
        <>
          <h3>Invite links</h3>
          <p className="muted small">Anyone with an account here who opens the link joins the project.</p>
          {(['editor', 'viewer'] as const).map((r) => {
            const l = links.find((x) => x.role === r);
            return (
              <div key={r} className="row">
                <span className="link-label">{r === 'editor' ? 'Edit link' : 'View link'}</span>
                {l ? (
                  <>
                    <input readOnly value={linkUrl(l.token)} onFocus={(e) => e.target.select()} aria-label={`${r} link`} />
                    <button className="icon-btn" title="Copy" onClick={() => copyText(linkUrl(l.token))}>
                      <Icon name="copy" />
                    </button>
                    <button
                      className="icon-btn danger"
                      title="Turn off this link"
                      onClick={async () => {
                        await del(`/api/projects/${projectId}/share-links/${l.token}`);
                        setLinks(links.filter((x) => x.token !== l.token));
                      }}
                    >
                      <Icon name="trash" />
                    </button>
                  </>
                ) : (
                  <button
                    onClick={async () => {
                      const n = await post<{ token: string; role: string }>(`/api/projects/${projectId}/share-links`, { role: r });
                      setLinks([...links.filter((x) => x.role !== r), n]);
                    }}
                  >
                    <Icon name="link" /> Make link
                  </button>
                )}
              </div>
            );
          })}
        </>
      )}
    </Modal>
  );
}
