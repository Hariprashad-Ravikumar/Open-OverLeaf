import { useEffect, useMemo, useState } from 'react';
import { bareName } from '../../../shared/people';
import { get, post } from '../api';
import { Icon, Modal, Spinner } from '../components/ui';
import { CopyField } from '../editor/CopyField';
import { LinkReach } from '../editor/LinkReach';
import type { Session } from '../main';
import { qrCode, qrPath } from '../qr';
import { navigate } from '../router';
import { TitlePage } from './TitlePage';

/** For someone without an account: a link that makes another device theirs. It is made when they ask for it. */
export function DeviceLink() {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const make = async () => {
    setBusy(true);
    setError('');
    try {
      const { token } = await post<{ token: string }>('/api/me/device');
      setLink(`${location.origin}/same/${token}`);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="device-link">
      {link ? (
        <>
          <LinkReach />
          <p>Point the camera of your phone or tablet at the code, or send yourself the link and open it there.</p>
          <Code text={link} />
          <CopyField label="Your link for another device" value={link} />
          <p className="muted small">It works once, until this time tomorrow. Whoever opens it can write under your name, so keep it to yourself.</p>
        </>
      ) : (
        <button disabled={busy} onClick={() => void make()}>
          {busy && <Spinner />} Make a link for another device
        </button>
      )}
      {error && (
        <p className="note-error" role="alert">
          <Icon name="alert" size={14} /> {error}
        </p>
      )}
    </div>
  );
}

/** The address as a picture for a camera. Nothing when it is too long for one. */
function Code({ text }: { text: string }) {
  const code = useMemo(() => qrCode(text), [text]);
  if (!code) return null;
  const size = code.length + 8;
  return (
    <svg
      className="qr"
      viewBox={`-4 -4 ${size} ${size}`}
      role="img"
      aria-label="The link as a code for the camera of another device"
      shapeRendering="crispEdges"
    >
      <rect x={-4} y={-4} width={size} height={size} fill="#fff" />
      <path d={qrPath(code)} fill="#000" />
    </svg>
  );
}

export const DEVICE_TITLE = 'Use another device as the same person';

export function DeviceDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={DEVICE_TITLE} onClose={onClose}>
      <p>This browser remembers you. On another device you would start as someone new, unless you open your own link there.</p>
      <DeviceLink />
    </Modal>
  );
}

/** Where that link leads. It asks first, since whoever goes on writes under this name. */
export function SamePage({ token, session }: { token: string; session: Session }) {
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const here = session.user;
  const other = here?.guest ? bareName(here.name) : null;

  useEffect(() => {
    document.title = 'Another device · Open-OverLeaf';
    get<{ name: string }>(`/api/same/${token}`).then(
      (r) => setName(r.name),
      (e) => setError(e.message),
    );
  }, [token]);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const { project } = await post<{ project: string | null }>(`/api/same/${token}`, { join: !!other });
      await session.refresh();
      navigate(project ? `/project/${project}` : '/', true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (name === null)
    return error ? (
      <TitlePage title="This link did not work" lead={error}>
        <div className="auth-actions">{here && <button onClick={() => navigate('/')}>Go to your projects</button>}</div>
      </TitlePage>
    ) : (
      <div className="center-page">
        <Spinner size={22} />
      </div>
    );
  return (
    <TitlePage
      title={`Go on as ${name}`}
      lead={
        other ? (
          <>
            You are {other} in this browser. If you are {name} as well, go on: what {other} wrote then belongs to {name}. If somebody else sent you this link,
            close this page.
          </>
        ) : (
          <>You keep your comments and projects from the other device, and what you write here has the same name.</>
        )
      }
      error={error}
      onSubmit={() => void go()}
    >
      <button className="primary big wide" disabled={busy}>
        {busy && <Spinner />} Go on as {name}
      </button>
    </TitlePage>
  );
}
