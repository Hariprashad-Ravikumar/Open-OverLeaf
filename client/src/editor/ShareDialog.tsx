import { useEffect, useState } from 'react';
import { del, get, patch, post, timeAgo, type Member, type ProjectInfo, type Role } from '../api';
import { askFirst, Avatar, Icon, Menu, Modal, copyText, toast, toastError } from '../components/ui';
import { navigate } from '../router';

const ROLE: Record<Role, string> = { owner: 'Owner', editor: 'Can edit', reviewer: 'Can suggest', viewer: 'Can view' };
const INVITE = ['editor', 'reviewer', 'viewer'] as const;
const LINK = { editor: 'Edit link', reviewer: 'Suggest link', viewer: 'View link' };
const roleOptions = (guest: boolean) =>
  INVITE.filter((r) => !guest || r !== 'editor').map((r) => (
    <option key={r} value={r}>
      {ROLE[r]}
    </option>
  ));

interface ShareLink {
  token: string;
  role: string;
  guests: boolean;
}
interface AccessRequest {
  id: string;
  name: string;
  color: string;
  role: 'editor' | 'reviewer';
  at: number;
}
const WANTS = { editor: 'edit', reviewer: 'suggest changes' };

export function ShareDialog({ project, members, onClose, onSaved }: { project: ProjectInfo; members: Member[]; onClose: () => void; onSaved: () => void }) {
  const isOwner = project.role === 'owner';
  const url = `/api/projects/${project.id}`;
  const [list, setList] = useState(members);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [requests, setRequests] = useState<AccessRequest[]>([]);

  useEffect(() => {
    setList(members);
    // The list of members also changes when somebody asks for something.
    if (isOwner)
      get<AccessRequest[]>(`${url}/access-requests`)
        .then(setRequests)
        .catch(() => {});
  }, [members, isOwner]);

  const change = (act: Promise<Member[]>) => act.then(setList, toastError);

  const answer = (r: AccessRequest, accept: boolean) =>
    post<{ requests: AccessRequest[]; members: Member[] }>(`${url}/access-requests/${r.id}`, { accept }).then((a) => {
      setRequests(a.requests);
      setList(a.members);
    }, toastError);

  const remove = async (m: Member) => {
    const ok = await askFirst({
      title: `Remove ${m.name}?`,
      body: `They lose access at once. ${m.guest ? 'If their link is still on, they can open it again. Turn the link off to keep them out.' : 'Their comments stay.'}`,
      action: 'Remove',
      danger: true,
    });
    if (ok) await change(del(`${url}/members/${m.id}`));
  };
  const makeOwner = async (m: Member) => {
    const ok = await askFirst({
      title: `Make ${m.name} the owner?`,
      body: 'They decide who is in the project from then on, and only they can delete it. You stay in it and can edit.',
      action: 'Make them the owner',
    });
    if (!ok) return;
    try {
      setList(await post<Member[]>(`${url}/owner`, { userId: m.id }));
      toast(`${m.name} owns this project now`, 'success');
      onSaved();
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <Modal title="Share" onClose={onClose}>
      <p className="muted small">
        People with an account on this Open-OverLeaf server can edit with you live. Co-authors on their own Open-OverLeaf, or using git, work through GitHub
        sync instead. "Can suggest" lets someone comment and propose edits that an editor accepts or rejects.
      </p>
      {!isOwner && <AskForMore project={project} onSaved={onSaved} />}
      {requests.length > 0 && (
        <section className="requests" aria-label="Requests for more access">
          {requests.map((r) => (
            <div key={r.id} className="member-row">
              <Avatar name={r.name} color={r.color} />
              <div>
                <b>{r.name}</b> asks to {WANTS[r.role]}
                <div className="muted small">{timeAgo(r.at)}</div>
              </div>
              <div className="spacer" />
              <button className="primary small" onClick={() => answer(r, true)} aria-label={`Accept the request of ${r.name}`}>
                Accept
              </button>
              <button className="small" onClick={() => answer(r, false)} aria-label={`Decline the request of ${r.name}`}>
                Decline
              </button>
            </div>
          ))}
        </section>
      )}
      {isOwner && (
        <div className="row share-add">
          <input placeholder="Their username on this server" value={username} onChange={(e) => setUsername(e.target.value)} aria-label="Username" />
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role">
            {roleOptions(false)}
          </select>
          <button
            className="primary"
            disabled={!username.trim()}
            onClick={() => change(post<Member[]>(`${url}/members`, { username, role }).then((l) => (setUsername(''), l)))}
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
                {m.name} {m.id === project.me.id && <span className="muted">(you)</span>}
              </div>
              {(m.guest || m.username) && <div className="muted small">{m.guest ? 'Came through a link, without an account' : `@${m.username}`}</div>}
            </div>
            <div className="spacer" />
            {m.role === 'owner' || !isOwner ? (
              <span className="muted small">{ROLE[m.role]}</span>
            ) : (
              <>
                <select value={m.role} aria-label={`Role for ${m.name}`} onChange={(e) => change(patch(`${url}/members/${m.id}`, { role: e.target.value }))}>
                  {roleOptions(m.guest)}
                </select>
                <Menu
                  align="right"
                  trigger={(open, isOpen) => (
                    <button
                      className={`icon-btn ${isOpen ? 'on' : ''}`}
                      onClick={open}
                      aria-label={`More for ${m.name}`}
                      aria-haspopup="menu"
                      aria-expanded={isOpen}
                    >
                      <Icon name="more" />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      {!m.guest && (
                        <button onClick={() => (close(), void makeOwner(m))}>
                          <Icon name="user" /> Make the owner
                        </button>
                      )}
                      <button className="danger" onClick={() => (close(), void remove(m))}>
                        <Icon name="close" /> Remove from the project
                      </button>
                    </>
                  )}
                </Menu>
              </>
            )}
          </div>
        ))}
      </div>
      {isOwner && <Links url={url} guestLinks={project.guestLinks} hasGuests={list.some((m) => m.guest)} />}
    </Modal>
  );
}

/** For people who can see less than they need. */
function AskForMore({ project, onSaved }: { project: ProjectInfo; onSaved: () => void }) {
  const { role, me, asked } = project;
  if (role === 'editor') return null;
  const url = `/api/projects/${project.id}/access-request`;
  const act = (p: Promise<unknown>, done: string) => p.then(() => (toast(done, 'success'), onSaved()), toastError);
  const ask = (want: 'reviewer' | 'editor') => act(post(url, { role: want }), 'The owner has your request');
  return (
    <div className="requests">
      <div className="member-row">
        {asked ? (
          <>
            <span>You asked to {WANTS[asked]}. The owner has not answered yet.</span>
            <div className="spacer" />
            <button className="small" onClick={() => act(del(url), 'Request taken back')}>
              Take it back
            </button>
          </>
        ) : (
          <>
            <span>{role === 'viewer' ? 'You can read this project and comment.' : 'Your edits here are suggestions.'}</span>
            <div className="spacer" />
            {role === 'viewer' && (
              <button className="small" onClick={() => ask('reviewer')}>
                Ask to suggest
              </button>
            )}
            {me.guest ? (
              <button className="small" onClick={() => navigate('/account')}>
                Make an account to edit
              </button>
            ) : (
              <button className="small" onClick={() => ask('editor')}>
                Ask to edit
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Links({ url, guestLinks, hasGuests }: { url: string; guestLinks: boolean; hasGuests: boolean }) {
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  useEffect(() => {
    get<ShareLink[]>(`${url}/share-links`).then(setLinks, toastError);
  }, [url]);
  const linkUrl = (t: string) => `${location.origin}/join/${t}`;
  const put = (l: ShareLink) => setLinks((all) => [...(all ?? []).filter((x) => x.role !== l.role), l]);
  /** Guests go with the link they came through, so say so before it happens. */
  const sure = async (l: ShareLink, title: string, action: string) =>
    !l.guests || !hasGuests || (await askFirst({ title, body: 'Guests who came through it lose access at once. Their comments stay.', action, danger: true }));

  return (
    <>
      <h3>Invite links</h3>
      <p className="muted small">Anyone who opens a link joins the project. They need an account here, unless you say otherwise.</p>
      {links &&
        INVITE.map((r) => {
          const l = links.find((x) => x.role === r);
          return (
            <div key={r} className="invite-link">
              <div className="row">
                <span className="link-label">{LINK[r]}</span>
                {l ? (
                  <>
                    <input readOnly value={linkUrl(l.token)} onFocus={(e) => e.target.select()} aria-label={LINK[r]} />
                    <button className="icon-btn" title="Copy" aria-label={`Copy the ${LINK[r].toLowerCase()}`} onClick={() => copyText(linkUrl(l.token))}>
                      <Icon name="copy" />
                    </button>
                    <button
                      className="icon-btn danger"
                      title="Turn off this link"
                      aria-label={`Turn off the ${LINK[r].toLowerCase()}`}
                      onClick={async () => {
                        if (await sure(l, 'Turn off this link?', 'Turn it off'))
                          await del(`${url}/share-links/${l.token}`).then(() => setLinks(links.filter((x) => x.token !== l.token)), toastError);
                      }}
                    >
                      <Icon name="trash" />
                    </button>
                  </>
                ) : (
                  <button onClick={() => post<ShareLink>(`${url}/share-links`, { role: r }).then(put, toastError)}>
                    <Icon name="link" /> Make link
                  </button>
                )}
              </div>
              {l && r !== 'editor' && guestLinks && (
                <label className="check small">
                  <input
                    type="checkbox"
                    checked={l.guests}
                    onChange={async (e) => {
                      const guests = e.target.checked;
                      if (guests || (await sure(l, 'Ask for an account again?', 'Ask for an account')))
                        await patch<ShareLink>(`${url}/share-links/${l.token}`, { guests }).then(put, toastError);
                    }}
                  />
                  Anyone with the link, no account needed. They give a name and show up as a guest.
                </label>
              )}
            </div>
          );
        })}
    </>
  );
}
