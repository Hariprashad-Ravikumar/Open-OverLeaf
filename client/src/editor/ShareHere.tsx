import { useEffect, useState } from 'react';
import { SAY, type SharingState } from '../../../shared/sharing';
import { relayHost } from '../../../shared/sharelink';
import { del, get, post, type ProjectInfo } from '../api';
import { askFirst, Avatar, Icon, Modal, Spinner, toastError } from '../components/ui';
import { CopyField } from './CopyField';
import { LinkReach, NoMail } from './LinkReach';

const STEPS = 'https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/tree/main/relay';
const url = (link: string) => `${location.origin}${location.pathname}#${link}`;

interface Props {
  project: ProjectInfo;
  sharing: SharingState | null;
  onClose: () => void;
  /** The project is shared now, or no longer. */
  onChanged: () => void;
}

/** Sharing in the edition without a server: a link, and a relay that belongs to whoever shares. */
export function ShareHere({ project, sharing, onClose, onChanged }: Props) {
  return (
    <Modal title="Share" onClose={onClose}>
      {sharing ? <Links project={project} s={sharing} onChanged={onChanged} /> : <LinkReach before />}
      {!sharing && <Begin project={project} onChanged={onChanged} />}
      <NoMail />
      <p className="muted small share-more">
        Without a relay, you can work on the same paper through a shared Dropbox or Drive folder, or a zip. Then you don't see each other type.
      </p>
    </Modal>
  );
}

function Begin({ project, onChanged }: { project: ProjectInfo; onChanged: () => void }) {
  /** Undefined until it is known whether there is one. */
  const [relay, setRelay] = useState<string | null | undefined>(undefined);
  const [choosing, setChoosing] = useState(false);
  const [name, setName] = useState(project.me.name === 'You' ? '' : project.me.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    get<{ address: string | null }>('/api/share/relay').then(
      (r) => setRelay(r.address),
      () => setRelay(null),
    );
  }, []);
  const make = async () => {
    setBusy(true);
    setError('');
    try {
      await post(`/api/projects/${project.id}/share`, { address: relay, name });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  if (relay === undefined)
    return (
      <p className="muted" role="status">
        <Spinner size={12} /> One moment
      </p>
    );
  if (!relay || choosing)
    return <ChooseRelay before={relay} onChosen={(a) => (setRelay(a), setChoosing(false))} onCancel={relay ? () => setChoosing(false) : undefined} />;
  return (
    <form onSubmit={(e) => (e.preventDefault(), void make())}>
      <p>
        People with the link see this project and what you type. It is encrypted in your browser with a key that is only in the link. The relay at{' '}
        <b>{relayHost(relay)}</b> stores the encrypted copy for 30 days after the last visit.
      </p>
      <label>
        Your name, as the others see it
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" placeholder="Ada Lovelace" />
      </label>
      {error && (
        <div className="banner error inline" role="alert">
          <Icon name="alert" /> <span>{error}</span>
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={busy}>
          {busy && <Spinner />} Make a link
        </button>
        <button type="button" className="ghost" onClick={() => setChoosing(true)} disabled={busy}>
          Use another relay
        </button>
      </div>
    </form>
  );
}

const KINDS = {
  server: 'Your own Open-OverLeaf server',
  cloudflare: 'A free Cloudflare relay of your own',
};
type RelayKind = keyof typeof KINDS;

/** Asks for the relay of the person who shares. It is kept in this browser for the next papers. */
function ChooseRelay({ before, onChosen, onCancel }: { before: string | null; onChosen: (address: string) => void; onCancel?: () => void }) {
  const [kind, setKind] = useState<RelayKind>('server');
  const [address, setAddress] = useState(before ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = async () => {
    setBusy(true);
    setError('');
    try {
      onChosen((await post<{ address: string }>('/api/share/relay', { address })).address);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <form className="relay-form" onSubmit={(e) => (e.preventDefault(), void attempt())}>
      <p>
        Two browsers need something between them that passes on what each of you types. Open-OverLeaf runs no such relay for everyone, so whoever shares brings
        one. It can't read your paper. The people you send the link to set nothing up.
      </p>
      <fieldset className="relay-kinds">
        <legend>Which relay do you want to use?</legend>
        {(Object.keys(KINDS) as RelayKind[]).map((k) => (
          <label key={k} className="check">
            <input type="radio" name="relay" checked={kind === k} onChange={() => setKind(k)} />
            <span>{KINDS[k]}</span>
          </label>
        ))}
      </fieldset>
      {kind === 'server' ? (
        <ol>
          <li>
            Start your server with <code>OPEN_OVERLEAF_RELAY=1</code>.
          </li>
          <li>Give it an address that starts with https, as browsers refuse anything else.</li>
          <li>Enter that address here.</li>
        </ol>
      ) : (
        <ol>
          <li>Make a Cloudflare account, or use the one you have. The free plan is enough.</li>
          <li>
            Follow the{' '}
            <a href={STEPS} target="_blank" rel="noreferrer">
              steps for the relay
            </a>
            .
          </li>
          <li>Enter the address that you get at the end. It ends in workers.dev.</li>
        </ol>
      )}
      <label>
        Address of the relay
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          required
          spellCheck={false}
          autoCapitalize="none"
          placeholder={kind === 'server' ? 'https://papers.example.org' : 'https://open-overleaf-relay.example.workers.dev'}
          aria-invalid={!!error}
        />
      </label>
      {error && (
        <div className="banner error inline" role="alert">
          <Icon name="alert" /> <span>{error}</span>
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={busy}>
          {busy && <Spinner />} Try it
        </button>
        {onCancel && (
          <button type="button" className="ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function Links({ project, s, onChanged }: { project: ProjectInfo; s: SharingState; onChanged: () => void }) {
  const owner = s.role === 'owner';
  const stop = async () => {
    const ok = await askFirst({
      title: owner ? 'Stop sharing?' : 'Leave the shared project?',
      body: owner
        ? 'People who have the project keep their copy, and those who may edit can go on together. New changes stay with you.'
        : 'Your copy stays in this browser. What you change from then on stays with you.',
      action: owner ? 'Stop sharing' : 'Leave',
      danger: true,
    });
    if (ok) await del(`/api/projects/${project.id}/share`).then(onChanged, toastError);
  };
  return (
    <>
      <p role="status">
        {s.trouble ? (
          <>
            <Icon name="alert" /> {SAY[s.trouble]}
          </>
        ) : s.state === 'shared' ? (
          'This project is shared.'
        ) : s.state === 'connecting' ? (
          'Connecting to the relay.'
        ) : (
          'The relay does not answer. What you type is kept here and goes out when it does.'
        )}
      </p>
      <div className="member-list">
        {[{ ...project.me, name: `${project.me.name} (you)` }, ...s.here].map((p) => (
          <div key={p.id} className="member-row">
            <Avatar name={p.name} color={p.color} />
            <div className="member-name">
              <b>{p.name}</b>
              <span className="muted small">{'file' in p && p.file ? `Is in ${p.file}` : 'Is here now'}</span>
            </div>
          </div>
        ))}
      </div>
      <h3>Links</h3>
      <LinkReach />
      {s.edit && (
        <div className="invite-link">
          <b>Can edit</b>
          <p className="muted small">Whoever opens it reads first. They can comment, and they can change and delete everything in this project.</p>
          <CopyField label="Link to edit" value={url(s.edit)} />
        </div>
      )}
      <div className="invite-link">
        <b>Can read</b>
        <p className="muted small">
          {s.edit
            ? 'Whoever opens it sees the paper and what you type. They can neither change it nor comment.'
            : 'You can read this project. To edit, ask whoever shared it for the other link.'}
        </p>
        <CopyField label="Link to read" value={url(s.read)} />
      </div>
      <p className="muted small">
        The key to the paper is in the link, so send it only to people who should have it. Everything goes through {s.host}, encrypted. Each person's browser
        makes its own PDF and keeps its own history.
      </p>
      <div className="row">
        <button className="small danger-outline" onClick={() => void stop()}>
          {owner ? 'Stop sharing' : 'Leave the shared project'}
        </button>
      </div>
      {owner && <p className="muted small">You can't put out one person. To do that, stop, share again and send the new link to the others.</p>}
    </>
  );
}

/** What stands beside the name of the project while it is shared. */
export function sharingSays(s: SharingState): string {
  if (s.trouble === 'spent') return 'Sharing is full for today';
  if (s.trouble === 'full') return 'The shared project is full';
  if (s.trouble === 'key') return 'Not shared, the link has a mistake';
  if (s.trouble === 'unreadable') return 'Some changes could not be read';
  if (s.state === 'shared' && !s.trouble) return s.missing ? `Shared, ${s.missing === 1 ? '1 file is' : `${s.missing} files are`} on the way` : 'Shared';
  if (s.state === 'connecting') return 'Connecting';
  return s.waiting ? `Offline, ${s.waiting === 1 ? '1 change waits' : `${s.waiting} changes wait`}` : 'Offline';
}
