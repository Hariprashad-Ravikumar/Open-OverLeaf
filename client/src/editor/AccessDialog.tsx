import { useState } from 'react';
import { api, post, type ProjectInfo } from '../api';
import { Icon, Modal, copyText, toastError } from '../components/ui';

/** Ways to work on the project outside the browser: plain git, and a folder on disk. */
export function AccessDialog({ project, onClose, onSaved }: { project: ProjectInfo; onClose: () => void; onSaved: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const url = `${location.origin}/git/${project.id}`;
  const canPush = project.role === 'owner' || project.role === 'editor';
  const folder = project.folderSync;
  return (
    <Modal title="Work in your own tools" onClose={onClose}>
      <h3>Git</h3>
      <p className="muted small">
        Clone this project and edit it in any editor, online or not.{' '}
        {canPush ? 'When you push, people with the file open see your changes merge in.' : 'You can clone and pull; pushing needs edit access.'}
      </p>
      <div className="row">
        <input readOnly value={`git clone ${url}`} onFocus={(e) => e.target.select()} aria-label="Clone command" className="mono" />
        <button className="icon-btn" title="Copy" onClick={() => copyText(`git clone ${url}`)}>
          <Icon name="copy" />
        </button>
      </div>
      {token ? (
        <div className="banner ok inline">
          <div>
            Your access token, shown once. Use it as the password when git asks.
            <div className="row">
              <code className="token">{token}</code>
              <button className="icon-btn" title="Copy" onClick={() => copyText(token)}>
                <Icon name="copy" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="row">
          <span className="muted small">
            Git asks for a password: use an access token, with <b>{project.me.username}</b> as the username.
          </span>
          <div className="spacer" />
          <button
            onClick={() => post<{ token: string }>('/api/me/tokens', { name: `git, ${project.name}`.slice(0, 60) }).then((r) => setToken(r.token), toastError)}
          >
            Make a token
          </button>
        </div>
      )}
      <h3>Folder sync</h3>
      {folder.available ? (
        <>
          <p className="muted small">
            Keeps this project in step with a folder on the server's disk, both ways. If Dropbox, Nextcloud, Syncthing or iCloud syncs that folder, the project
            is on all your computers.
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={!!folder.folder}
              disabled={project.role !== 'owner'}
              onChange={(e) => api('PUT', `/api/projects/${project.id}/folder-sync`, { on: e.target.checked }).then(onSaved, toastError)}
            />{' '}
            Sync this project with a folder
          </label>
          {folder.folder && (
            <p className="small">
              Folder: <code>{folder.folder}</code>, inside the server's sync folder.
            </p>
          )}
        </>
      ) : (
        <p className="muted small">
          Off on this server. The admin can turn it on by pointing <code>OPEN_OVERLEAF_SYNC_DIR</code> at a folder, for example one inside Dropbox.
        </p>
      )}
    </Modal>
  );
}
