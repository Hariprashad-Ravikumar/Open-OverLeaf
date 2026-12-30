import { useState } from 'react';
import { api, post, type ProjectInfo } from '../api';
import { Modal, toastError } from '../components/ui';
import { CopyField } from './CopyField';

/** Ways to work on the project outside the browser: plain git, a folder on disk, and an AI assistant. */
export function AccessDialog({ project, onClose, onSaved }: { project: ProjectInfo; onClose: () => void; onSaved: () => void }) {
  const [token, setToken] = useState<{ text: string; use: 'git' | 'assistant' } | null>(null);
  const make = (use: 'git' | 'assistant') =>
    post<{ token: string }>('/api/me/tokens', { name: `${use}, ${project.name}`.slice(0, 60) }).then((r) => setToken({ text: r.token, use }), toastError);
  const shown = (use: 'git' | 'assistant', why: React.ReactNode) =>
    token?.use === use ? (
      <div className="token-new" role="status">
        <p className="small">Your access token. Copy it now, because it is shown only once.</p>
        <CopyField label="Access token" value={token.text} />
      </div>
    ) : (
      <div className="member-row">
        <span className="member-name muted small">{why}</span>
        <button className="small" onClick={() => make(use)}>
          Make a token
        </button>
      </div>
    );
  const canPush = project.role === 'owner' || project.role === 'editor';
  const folder = project.folderSync;
  return (
    <Modal title="Work in your own tools" onClose={onClose}>
      <h3>Git</h3>
      <p className="muted small">
        Clone this project and edit it in any editor, online or not.{' '}
        {canPush ? 'When you push, people with the file open see your changes merge in.' : 'You can clone and pull. To push you need to be able to edit.'}
      </p>
      <CopyField label="Clone command" value={`git clone ${location.origin}/git/${project.id}`} />
      {shown(
        'git',
        <>
          Git asks for a name and a password. The name is <b>{project.me.username}</b>, and the password is an access token.
        </>,
      )}
      <h3>AI assistants</h3>
      <p className="muted small">
        An assistant that speaks MCP can read your projects, compile them, comment and suggest edits. You accept or reject what it suggests. Give it this
        address, and an access token as the Bearer token.
      </p>
      <CopyField label="Address for assistants" value={`${location.origin}/mcp`} />
      {shown('assistant', 'The token also opens your projects over git, so give it only to an assistant you trust.')}
      <h3>A folder on the server</h3>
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
            <p className="muted small">
              It is <code>{folder.folder}</code> in the server's sync folder.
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
