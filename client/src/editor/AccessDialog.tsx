import { useState } from 'react';
import { post, type ProjectInfo } from '../api';
import { Modal, toastError } from '../components/ui';
import { CopyField } from './CopyField';
import { FolderSync } from './FolderSync';

interface Props {
  project: ProjectInfo;
  /** Where git finds the server. */
  address: string;
  onClose: () => void;
  onSaved: () => void;
}

/** Ways to work on the project outside the browser: plain git, a folder on disk, and an AI assistant. */
export function AccessDialog({ project, address, onClose, onSaved }: Props) {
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
  // The other two need a server to talk to.
  if (__BROWSER_EDITION__)
    return (
      <Modal title="Work in your own tools" onClose={onClose}>
        <FolderSync project={project} onSaved={onSaved} />
      </Modal>
    );
  return (
    <Modal title="Work in your own tools" onClose={onClose}>
      <h3>Git</h3>
      <p className="muted small">
        Clone this project and edit it in any editor, online or not.{' '}
        {canPush ? 'When you push, people with the file open see your changes merge in.' : 'You can clone and pull. To push you need to be able to edit.'}
      </p>
      <CopyField label="Clone command" value={`git clone ${address}/git/${project.id}`} />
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
      <CopyField label="Address for assistants" value={`${address}/mcp`} />
      {shown('assistant', 'The token also opens your projects over git, so give it only to an assistant you trust.')}
      <FolderSync project={project} onSaved={onSaved} />
    </Modal>
  );
}
