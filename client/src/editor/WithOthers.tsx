import { Modal } from '../components/ui';

const README = 'https://github.com/Hariprashad-Ravikumar/Open-OverLeaf';

interface Props {
  /** The desktop app, and not a server in single-user mode. */
  desktop: boolean;
  onClose: () => void;
  onSync: () => void;
  onFolder: () => void;
}

/** In place of sharing where nobody else can come in: the desktop app answers only on this computer, and single-user mode has no accounts. */
export function WithOthers({ desktop, onClose, onSync, onFolder }: Props) {
  return (
    <Modal title="Write with co-authors" onClose={onClose}>
      <p>
        {desktop
          ? "The app answers only on this computer, so it can't give out a link that others can open."
          : 'This server runs in single-user mode. It has no accounts, so nobody else can join a project here.'}{' '}
        There are other ways to work on a project together.
      </p>
      <h3>Each in your own editor</h3>
      <div className="member-row">
        <span className="member-name muted small">
          Link the project to a repository on GitHub, GitLab or another git host. Your co-authors import it into their own Open-OverLeaf or use git, and each of
          you syncs when you want to exchange work.
        </span>
        <button className="small" onClick={onSync}>
          Git sync
        </button>
      </div>
      <div className="member-row">
        <span className="member-name muted small">
          Keep the project in step with a folder that Dropbox, Nextcloud or a similar program shares with your co-authors.
        </span>
        <button className="small" onClick={onFolder}>
          Folder sync
        </button>
      </div>
      <h3>In one text at the same time</h3>
      <p className="muted small">
        {!desktop && 'Start this server without single-user mode, at an address that the others can reach. Or put'} {desktop && 'Put'} the project on an{' '}
        <a href={`${README}#install`} target="_blank" rel="noreferrer">
          Open-OverLeaf server
        </a>{' '}
        that you or your group run, or open it in the{' '}
        <a href={`${README}#writing-together-in-the-browser-edition`} target="_blank" rel="noreferrer">
          browser edition with a relay of your own
        </a>
        . Both take the project's .zip, and both can share it with a link.
      </p>
    </Modal>
  );
}
