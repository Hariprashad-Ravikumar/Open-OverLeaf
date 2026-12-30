import type { ReactNode } from 'react';
import { Avatar, Icon, Logo, Menu, Spinner, keys } from '../components/ui';
import { Link } from '../router';

export type View = 'split' | 'editor' | 'pdf';

export interface Presence {
  id: string;
  name: string;
  color: string;
  file?: string;
}

interface Props {
  name: string;
  readOnly: boolean;
  connected: boolean;
  others: Presence[];
  view: View;
  phone: boolean;
  history: boolean;
  /** The menu that opens from the project's name. */
  menu: (close: () => void) => ReactNode;
  onView: (v: View) => void;
  onPalette: () => void;
  onHistory: () => void;
  onShare?: () => void;
  onFollow: (p: Presence) => void;
}

const VIEWS: [View, string, string][] = [
  ['editor', 'Editor only', 'edit'],
  ['split', 'Editor and PDF', 'split'],
  ['pdf', 'PDF only', 'pdf'],
];

export function TopBar({ name, readOnly, connected, others, view, phone, history, menu, onView, onPalette, onHistory, onShare, onFollow }: Props) {
  return (
    <header className="topbar">
      <Link to="/" className="brand" title="All projects">
        <Logo size={24} />
        <span className="visually-hidden">All projects</span>
      </Link>
      <Menu
        trigger={(open, isOpen) => (
          <button className={`project-title ${isOpen ? 'on' : ''}`} onClick={open} title={name} aria-haspopup="menu" aria-expanded={isOpen}>
            <span>{name}</span>
            <Icon name="chevronDown" size={14} />
          </button>
        )}
      >
        {menu}
      </Menu>
      {readOnly && <span className="tag">View only</span>}
      {!connected && (
        <span className="conn down" role="status">
          <Spinner size={11} /> Offline
        </span>
      )}
      <button className="palette-btn" onClick={onPalette} aria-label="Files and commands">
        <Icon name="search" size={14} />
        <span>Files and commands</span>
        <kbd>{keys('Mod+K')}</kbd>
      </button>
      <div className="topbar-end">
        {others.length > 0 && (
          <div className="presence">
            {others.slice(0, 4).map((p) => (
              <button key={p.id} className="avatar-btn" onClick={() => onFollow(p)} title={p.file ? `${p.name} is in ${p.file}` : p.name}>
                <Avatar name={p.name} color={p.color} size={26} />
              </button>
            ))}
            {others.length > 4 && <span className="presence-more">+{others.length - 4}</span>}
          </div>
        )}
        {!phone && (
          <Menu
            align="right"
            trigger={(open, isOpen) => (
              <button className={`icon-btn ${isOpen ? 'on' : ''}`} onClick={open} title="Layout" aria-label="Layout">
                <Icon name={VIEWS.find((v) => v[0] === view)![2]} size={17} />
              </button>
            )}
          >
            {(close) =>
              VIEWS.map(([id, label, icon]) => (
                <button key={id} onClick={() => (close(), onView(id))} title={label} role="menuitemradio" aria-checked={view === id}>
                  <Icon name={icon} /> {label}
                  {view === id && (
                    <span className="menu-note">
                      <Icon name="check" size={14} />
                    </span>
                  )}
                </button>
              ))
            }
          </Menu>
        )}
        <button className={`ghost phone-hide ${history ? 'on' : ''}`} onClick={onHistory} title="Every saved version" aria-pressed={history}>
          <Icon name="history" size={17} /> <span className="wide-only">History</span>
        </button>
        {onShare && (
          <button className="primary phone-hide" onClick={onShare}>
            <Icon name="share" size={15} /> Share
          </button>
        )}
      </div>
    </header>
  );
}
