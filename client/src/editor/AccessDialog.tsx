import { useState } from 'react';
import { api, post, type ProjectInfo } from '../api';
import { Icon, Modal, copyText, toastError } from '../components/ui';

/** Ways to work on the project outside the browser: plain git, a folder on disk, and an AI assistant. */
export function AccessDialog({ project, onClose, onSaved }: { project: ProjectInfo; onClose: () => void; onSaved: () => void }) {
  const [token, setToken] = useState<{ text: string; use: 'git' | 'assistant' } | null>(null);
  const make = (use: 'git' | 'assistant') =>
    post<{ token: string }>('/api/me/tokens', { name: `${use}, ${project.name}`.slice(0, 60) }).then((r) => setToken({ text: r.token, use }), toastError);
  const shown = token && (
    <div className="banner ok inline">
      <div>
        {token.use === 'git' ? 'Your access token, shown once. Use it as the password when git asks.' : 'The access token for your assistant, shown once.'}
        <div className="row">
          <code className="token">{token.text}</code>
          <button className="icon-btn" title="Copy" aria-label="Copy the token" onClick={() => copyText(token.text)}>
            <Icon name="copy" />
          </button>
        </div>
      </div>
    </div>
  );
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
      {token?.use === 'git' ? (
        shown
      ) : (
        <div className="row">
          <span className="muted small">
            Git asks for a password: use an access token, with <b>{project.me.username}</b> as the username.
          </span>
          <div className="spacer" />
          <button onClick={() => make('git')}>Make a token</button>
        </div>
      )}
      <h3>AI assistants</h3>
      <p className="muted small">
        An assistant that speaks MCP can read your projects, compile them, comment and suggest edits. Its edits arrive as suggestions that you accept or reject.
        Give it this address, and an access token as the Bearer token.
      </p>
      <div className="row">
        <input readOnly value={`${location.origin}/mcp`} onFocus={(e) => e.target.select()} aria-label="Address for assistants" className="mono" />
        <button className="icon-btn" title="Copy" aria-label="Copy the address for assistants" onClick={() => copyText(`${location.origin}/mcp`)}>
          <Icon name="copy" />
        </button>
      </div>
      {token?.use === 'assistant' ? (
        shown
      ) : (
        <div className="row">
          <span className="muted small">The token also opens your projects over git, so give it only to an assistant you trust.</span>
          <div className="spacer" />
          <button onClick={() => make('assistant')}>Make a token</button>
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
