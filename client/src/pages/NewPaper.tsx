import { useEffect, useRef, useState } from 'react';
import { get, post } from '../api';
import { AddressHint, HostChoice, RepoList, TokenHint, useHosts } from '../components/hosts';
import { Icon, Modal, Spinner, toastError } from '../components/ui';
import { navigate } from '../router';

interface Template {
  id: string;
  name: string;
  description: string;
  group: string;
}

export function NewPaper({ template, onClose, title = 'New project', onBack }: { template: string; onClose: () => void; title?: string; onBack?: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { id } = await post<{ id: string }>('/api/projects', { name: name.trim() || 'Untitled', template });
      navigate(`/project/${id}`);
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          {onBack && (
            <button className="ghost modal-back" onClick={onBack}>
              <Icon name="arrowLeft" /> Other templates
            </button>
          )}
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={create} disabled={busy}>
            {busy && <Spinner />} Create
          </button>
        </>
      }
    >
      <label>
        Name of the project
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="My paper" onKeyDown={(e) => e.key === 'Enter' && create()} />
      </label>
    </Modal>
  );
}

/** Every template with the picture of its first page, in groups. */
export function Templates({ onClose }: { onClose: () => void }) {
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Template | null>(null);
  const load = () => (setError(null), get<Template[]>('/api/templates').then(setTemplates, (e: Error) => setError(e.message)));
  useEffect(() => void load(), []);
  if (chosen) return <NewPaper template={chosen.id} title={`New project: ${chosen.name}`} onClose={onClose} onBack={() => setChosen(null)} />;
  const groups = [...new Set(templates?.map((t) => t.group))];
  return (
    <Modal title="Start from a template" onClose={onClose} wide className="templates">
      {error && (
        <p role="alert">
          Could not load the templates. {error}{' '}
          <button className="small" onClick={load}>
            Try again
          </button>
        </p>
      )}
      {!templates && !error && (
        <div className="center-pad">
          <Spinner />
        </div>
      )}
      {groups.map((g) => (
        <section key={g} aria-label={g}>
          <h3>{g}</h3>
          <div className="template-grid">
            {templates!
              .filter((t) => t.group === g)
              .map((t) => (
                <button key={t.id} className="template-card" onClick={() => setChosen(t)}>
                  <span className="template-thumb">
                    <img
                      src={`${import.meta.env.BASE_URL}templates/${t.id}.webp`}
                      alt=""
                      loading="lazy"
                      onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
                    />
                  </span>
                  <strong>{t.name}</strong>
                  <span className="muted">{t.description}</span>
                </button>
              ))}
          </div>
        </section>
      ))}
    </Modal>
  );
}

export function ImportGit({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const hosts = useHosts();
  const [origin, setOrigin] = useState('');
  const host = hosts?.find((h) => h.origin === origin) ?? hosts?.[0];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const go = async () => {
    if (busy || !url.trim()) return;
    setBusy(true);
    setError('');
    try {
      const { id } = await post<{ id: string }>('/api/projects/import-git', { url, branch: branch || undefined });
      navigate(`/project/${id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      field.current?.focus();
    }
  };
  const onEnter = (e: React.KeyboardEvent) => e.key === 'Enter' && void go();
  return (
    <Modal
      title="Import from git"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={go} disabled={busy || !url.trim()}>
            {busy ? <Spinner /> : <Icon name="download" />} Import
          </button>
        </>
      }
    >
      <p className="muted">The new project stays linked to the repository, so you can pull your co-authors' changes and push yours.</p>
      <label>
        Repository
        <input
          ref={field}
          value={url}
          onChange={(e) => (setUrl(e.target.value), setError(''))}
          onKeyDown={onEnter}
          placeholder="https://git.example.org/ada/paper.git"
          aria-invalid={!!error}
          aria-describedby="import-error import-hint"
        />
      </label>
      <p id="import-error" className={error ? 'field-error' : 'visually-hidden'} role="alert">
        {error}
      </p>
      <AddressHint id="import-hint" value={url} />
      <label>
        Branch
        <input value={branch} onChange={(e) => setBranch(e.target.value)} onKeyDown={onEnter} aria-describedby="import-branch" />
        <span className="muted" id="import-branch">
          Leave empty for the default one.
        </span>
      </label>
      {hosts &&
        (host ? (
          <>
            <HostChoice hosts={hosts} origin={host.origin} onChange={setOrigin} />
            <RepoList host={host} picked={url} onPick={(address) => (setUrl(address), setError(''))} />
          </>
        ) : (
          <TokenHint />
        ))}
    </Modal>
  );
}
