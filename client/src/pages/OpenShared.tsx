import { useEffect, useState } from 'react';
import { readLink, relayHost, type SharedLink } from '../../../shared/sharelink';
import { post } from '../api';
import { Spinner } from '../components/ui';
import type { Session } from '../main';
import { navigate } from '../router';
import { TitlePage } from './TitlePage';

const read = (path: string): { link: SharedLink } | { wrong: string } => {
  try {
    const link = readLink(path);
    return link ? { link } : { wrong: 'This link is not complete. Ask for it again.' };
  } catch (e) {
    return { wrong: (e as Error).message };
  }
};

/** Someone opened a link to a shared project. Nothing is asked of the relay before they press the button. */
export function OpenSharedPage({ path, session }: { path: string; session: Session }) {
  const [at] = useState(() => read(path));
  const [looking, setLooking] = useState('link' in at);
  const [name, setName] = useState(session.user!.name === 'You' ? '' : session.user!.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Whoever has the project in this browser already goes on where they were. The key leaves the address bar.
  useEffect(() => {
    document.title = 'A shared paper · Open-OverLeaf';
    if (!('link' in at)) return;
    const { room, secret } = at.link;
    post<{ id: string | null; better: boolean }>('/api/share/known', { room, secret }).then(
      (k) => (k.id && !k.better ? navigate(`/project/${k.id}`, true) : setLooking(false)),
      () => setLooking(false),
    );
  }, []);

  if (!('link' in at))
    return (
      <TitlePage title="This link did not work" lead={at.wrong}>
        <div className="auth-actions">
          <button onClick={() => navigate('/', true)}>Go to your projects</button>
        </div>
      </TitlePage>
    );
  if (looking) return null;

  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      const { id } = await post<{ id: string }>('/api/share/open', { ...at.link, name });
      await session.refresh();
      // Many people who get a link came to read. Whoever writes goes on to Write from there.
      navigate(`/project/${id}?mode=read`, true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const edits = at.link.secret.startsWith('w.');
  return (
    <TitlePage
      title={edits ? 'Work on this paper together?' : 'Read this paper?'}
      lead={
        <>
          Somebody shared a project with you.{' '}
          {edits ? 'You can read it, comment and change it, and you see each other type.' : 'You can read it and see how it changes.'} It comes through the
          relay at <b>{relayHost(at.link.address)}</b>, which can't read it.
        </>
      }
      error={error}
      onSubmit={() => void open()}
    >
      <label>
        Your name
        <span className="hint" id="shared-note">
          The others see it. You need no account. The project is then kept in this browser, and so is the key from the link.
        </span>
        <input
          autoFocus
          autoComplete="name"
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          aria-describedby="shared-note"
          aria-invalid={!!error}
        />
      </label>
      <button className="primary big wide" disabled={busy}>
        {busy && <Spinner />} Open the paper
      </button>
    </TitlePage>
  );
}
