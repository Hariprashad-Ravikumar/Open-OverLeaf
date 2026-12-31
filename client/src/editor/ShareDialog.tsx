import { useEffect, useState } from 'react';
import { bareName } from '../../../shared/people';
import { del, get, patch, post, timeAgo, type Member, type ProjectInfo, type Role } from '../api';
import { askFirst, Avatar, Icon, Menu, Modal, Spinner, toast, toastError } from '../components/ui';
import { CopyField } from './CopyField';
import { LinkReach, NoMail } from './LinkReach';
import type { Presence } from './TopBar';

const ROLE: Record<Role, string> = { owner: 'Owner', editor: 'Can edit', reviewer: 'Can suggest', viewer: 'Can view' };
const INVITE = ['editor', 'reviewer', 'viewer'] as const;
const LINK = {
  editor: { to: 'To edit', lets: 'Whoever opens it can change the text and the files.' },
  reviewer: { to: 'To suggest', lets: 'Whoever opens it can comment and propose edits. The text changes when someone who can edit accepts them.' },
  viewer: { to: 'To read', lets: 'Whoever opens it can read the paper and leave comments.' },
};
/** What someone may do once they are added. */
const MAY = {
  editor: 'They can change the text and the files, and you see each other type.',
  reviewer: 'They can comment and propose edits. The text changes when someone who can edit accepts them.',
  viewer: 'They can read the paper and leave comments.',
};
const roleOptions = INVITE.map((r) => (
  <option key={r} value={r}>
    {ROLE[r]}
  </option>
));
/** What a link to edit without an account comes down to. */
const OPEN_EDIT = 'Anyone with this link can change and delete files.';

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

interface Props {
  project: ProjectInfo;
  members: Member[];
  /** Who has the project open now, and in which file. */
  present: Presence[];
  onClose: () => void;
  onSaved: () => void;
}

export function ShareDialog({ project, members, present, onClose, onSaved }: Props) {
  const isOwner = project.role === 'owner';
  const url = `/api/projects/${project.id}`;
  const [list, setList] = useState(members);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<(typeof INVITE)[number]>('editor');
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  /** What is wrong with the name someone typed, and what went wrong with anything else here. */
  const [unknown, setUnknown] = useState('');
  const [error, setError] = useState('');
  const failed = (e: unknown) => setError((e as Error).message);

  useEffect(() => {
    setList(members);
    // The list of members also changes when somebody asks for something.
    if (isOwner)
      get<AccessRequest[]>(`${url}/access-requests`)
        .then(setRequests)
        .catch(() => {});
  }, [members, isOwner]);

  const change = (act: Promise<Member[]>) => act.then((l) => (setList(l), setError('')), failed);
  const add = () =>
    post<Member[]>(`${url}/members`, { username, role }).then(
      (l) => (setList(l), setUsername(''), setUnknown('')),
      (e: Error) => setUnknown(e.message),
    );

  const answer = (r: AccessRequest, accept: boolean) =>
    post<{ requests: AccessRequest[]; members: Member[] }>(`${url}/access-requests/${r.id}`, { accept }).then((a) => {
      setRequests(a.requests);
      setList(a.members);
      setError('');
    }, failed);

  const remove = async (m: Member) => {
    const ok = await askFirst({
      title: `Remove ${m.name}?`,
      body: `They lose access at once. ${m.guest ? 'If their link is still on, they can open it again. Turn the link off to keep them out.' : 'Their comments stay.'}`,
      action: 'Remove',
      danger: true,
    });
    if (ok) await change(del(`${url}/members/${m.id}`));
  };
  const whereIs = (m: Member) => {
    const p = m.id !== project.me.id && present.find((x) => x.id === m.id);
    return p && (p.file ? `Has ${p.file} open now` : 'Is here now');
  };
  /** A guest who gave the same name on a laptop and a tablet stands here twice. */
  const twin = (m: Member) => (isOwner && m.guest ? list.find((x) => x.guest && x.id !== m.id && bareName(x.name) === bareName(m.name)) : undefined);
  const join = async (m: Member, into: Member) => {
    const name = bareName(m.name);
    const ok = await askFirst({
      title: `Is this one ${name} on two devices?`,
      body: 'Their comments and suggestions then have one author, and both devices go on as that person. This can not be undone.',
      action: 'Yes, make them one person',
    });
    if (ok) await change(post<Member[]>(`${url}/members/${m.id}/merge`, { into: into.id }));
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
      failed(e);
    }
  };

  return (
    <Modal title={isOwner ? 'Share' : 'Who is in the project'} onClose={onClose}>
      {requests.length > 0 && (
        <section className="requests" aria-label="Requests for more access">
          {requests.map((r) => (
            <div key={r.id} className="member-row">
              <Avatar name={r.name} color={r.color} />
              <div className="member-name">
                <span>
                  <b>{r.name}</b> asks to {WANTS[r.role]}
                </span>
                <span className="muted small">{timeAgo(r.at)}</span>
              </div>
              <button className="small" onClick={() => answer(r, true)} aria-label={`Accept the request of ${r.name}`}>
                Accept
              </button>
              <button className="small ghost" onClick={() => answer(r, false)} aria-label={`Decline the request of ${r.name}`}>
                Decline
              </button>
            </div>
          ))}
        </section>
      )}
      {isOwner && <h3>Who can get in</h3>}
      {!isOwner && <AskForMore project={project} onSaved={onSaved} />}
      {isOwner && (
        <form
          className="share-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (username.trim()) void add();
          }}
        >
          <div className="row">
            <input
              placeholder="Their username on this server"
              value={username}
              onChange={(e) => (setUsername(e.target.value), setUnknown(''))}
              aria-label="Username"
              aria-invalid={!!unknown}
              aria-describedby="share-unknown"
            />
            <select value={role} onChange={(e) => setRole(e.target.value as typeof role)} aria-label="What they can do">
              {roleOptions}
            </select>
            <button className="primary" disabled={!username.trim()}>
              Add
            </button>
          </div>
          <p id="share-unknown" className={unknown ? 'field-error' : 'visually-hidden'} role="alert">
            {unknown}
          </p>
          <p className="muted small">{MAY[role]}</p>
        </form>
      )}
      {error && (
        <div className="banner error inline" role="alert">
          <Icon name="alert" /> <span>{error}</span>
        </div>
      )}
      <div className="member-list">
        {list.map((m) => (
          <div key={m.id} className="member-row">
            <Avatar name={m.name} color={m.color} />
            <div className="member-name">
              <span>
                {m.name} {m.id === project.me.id && <span className="muted">(you)</span>}
              </span>
              {(m.guest || m.username) && (
                <span className="muted small">
                  {m.guest ? `Came through a link, without an account${twin(m) ? '. There are two with this name' : ''}` : `@${m.username}`}
                </span>
              )}
              {whereIs(m) && <span className="muted small">{whereIs(m)}</span>}
            </div>
            {m.role === 'owner' || !isOwner ? (
              <span className="muted small">{ROLE[m.role]}</span>
            ) : (
              <>
                <select value={m.role} aria-label={`Role for ${m.name}`} onChange={(e) => change(patch(`${url}/members/${m.id}`, { role: e.target.value }))}>
                  {roleOptions}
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
                      {twin(m) && (
                        <button onClick={() => (close(), void join(m, twin(m)!))}>
                          <Icon name="user" /> Same person as the other one
                        </button>
                      )}
                      <button className="danger" onClick={() => (close(), void remove(m))}>
                        <Icon name="trash" /> Remove from the project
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
      <NoMail />
      <p className="muted small share-more">Co-authors who use git, or have an Open-OverLeaf of their own, work with you through git sync.</p>
    </Modal>
  );
}

/** For people who can see less than they need. */
function AskForMore({ project, onSaved }: { project: ProjectInfo; onSaved: () => void }) {
  const { role, asked } = project;
  if (role === 'editor') return null;
  const url = `/api/projects/${project.id}/access-request`;
  const act = (p: Promise<unknown>, done: string) => p.then(() => (toast(done, 'success'), onSaved()), toastError);
  const ask = (want: 'reviewer' | 'editor') => act(post(url, { role: want }), 'The owner has your request');
  return (
    <div className="requests">
      <div className="member-row">
        {asked ? (
          <>
            <span className="member-name">You asked to {WANTS[asked]}. The owner has not answered yet.</span>
            <button className="small" onClick={() => act(del(url), 'Request taken back')}>
              Take it back
            </button>
          </>
        ) : (
          <>
            <span className="member-name">{role === 'viewer' ? 'You can read this project and comment.' : 'Your edits here are suggestions.'}</span>
            {role === 'viewer' && (
              <button className="small" onClick={() => ask('reviewer')}>
                Ask to suggest
              </button>
            )}
            <button className="small" onClick={() => ask('editor')}>
              Ask to edit
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Who gets in with a link. Someone who only reads has no need for an account. */
const WHO = { anyone: 'Anyone, with just a name', accounts: 'People with an account here' };
type Who = keyof typeof WHO;

function Links({ url, guestLinks, hasGuests }: { url: string; guestLinks: boolean; hasGuests: boolean }) {
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [error, setError] = useState('');
  /** The link that is about to be made, once it is clear who will open it. */
  const [asking, setAsking] = useState<{ role: (typeof INVITE)[number]; who: Who } | null>(null);
  const load = () => {
    setError('');
    get<ShareLink[]>(`${url}/share-links`).then(setLinks, (e) => setError((e as Error).message));
  };
  useEffect(load, [url]);
  const put = (l: ShareLink) => setLinks((all) => [...(all ?? []).filter((x) => x.role !== l.role), l]);
  /** Guests go with the link they came through, so say so before it happens. */
  const sure = async (l: ShareLink, title: string, action: string) =>
    !l.guests || !hasGuests || (await askFirst({ title, body: 'Guests who came through it lose access at once. Their comments stay.', action, danger: true }));
  const turnOff = async (l: ShareLink) => {
    if (await sure(l, 'Turn off this link?', 'Turn it off'))
      await del(`${url}/share-links/${l.token}`).then(() => setLinks((all) => (all ?? []).filter((x) => x.token !== l.token)), toastError);
  };
  const make = (role: string, guests: boolean) => post<ShareLink>(`${url}/share-links`, { role, guests }).then((l) => (put(l), setAsking(null)), toastError);
  const change = async (l: ShareLink, who: Who) => {
    const go =
      who === 'anyone'
        ? l.role !== 'editor' || (await askFirst({ title: 'Let anyone edit?', body: OPEN_EDIT, action: 'Let anyone edit', danger: true }))
        : await sure(l, 'Ask for an account from now on?', 'Ask for an account');
    if (go) await patch<ShareLink>(`${url}/share-links/${l.token}`, { guests: who === 'anyone' }).then(put, toastError);
  };

  return (
    <>
      <h3>Links</h3>
      <p className="muted small">
        {guestLinks
          ? 'Whoever opens a link joins the project. For each link you say whether they need an account on this server.'
          : 'Whoever opens a link joins the project. They need an account on this server.'}
      </p>
      <LinkReach />
      {error && (
        <div className="banner error inline" role="alert">
          <Icon name="alert" /> <span>{error}</span>
          <button className="small" onClick={load}>
            Try again
          </button>
        </div>
      )}
      {!links && !error && (
        <p className="muted small" role="status">
          <Spinner size={12} /> Looking for links
        </p>
      )}
      {links &&
        INVITE.map((r) => {
          const l = links.find((x) => x.role === r);
          const { to, lets } = LINK[r];
          return (
            <div key={r} className="invite-link">
              <div className="member-row">
                <div className="member-name">
                  <b>{to}</b>
                  <span className="muted small">{lets}</span>
                </div>
                {l ? (
                  <button className="small danger-outline" onClick={() => void turnOff(l)} aria-label={`Turn off the link ${to.toLowerCase()}`}>
                    Turn off
                  </button>
                ) : (
                  asking?.role !== r && (
                    <button
                      className="small"
                      onClick={() => (guestLinks ? setAsking({ role: r, who: r === 'editor' ? 'accounts' : 'anyone' }) : void make(r, false))}
                      aria-label={`Make a link ${to.toLowerCase()}`}
                    >
                      Make a link
                    </button>
                  )
                )}
              </div>
              {asking?.role === r && !l && (
                <form className="link-who" onSubmit={(e) => (e.preventDefault(), void make(r, asking.who === 'anyone'))}>
                  <fieldset>
                    <legend>Who will open it?</legend>
                    {(Object.keys(WHO) as Who[]).map((who) => (
                      <label key={who} className="check">
                        <input
                          type="radio"
                          name="who"
                          autoFocus={who === asking.who}
                          checked={who === asking.who}
                          onChange={() => setAsking({ role: r, who })}
                        />
                        <span>
                          {WHO[who]}
                          <span className="muted small">
                            {who === 'anyone'
                              ? `They type their name and the paper opens. Others see "(guest)" behind it.${r === 'editor' ? ` ${OPEN_EDIT}` : ''}`
                              : 'Everyone else gets a page that asks them to sign in.'}
                          </span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                  <div className="row">
                    <button className="small primary">Make the link</button>
                    <button type="button" className="small ghost" onClick={() => setAsking(null)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}
              {l && <CopyField label={`Link ${to.toLowerCase()}`} value={`${location.origin}/join/${l.token}`} />}
              {l?.guests && r === 'editor' && <p className="small">{OPEN_EDIT}</p>}
              {l && guestLinks && (
                <label className="inline link-for">
                  Who can open it
                  <select className="small" value={l.guests ? 'anyone' : 'accounts'} onChange={(e) => void change(l, e.target.value as Who)}>
                    {(Object.keys(WHO) as Who[]).map((who) => (
                      <option key={who} value={who}>
                        {WHO[who]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          );
        })}
    </>
  );
}
