import type { ReactNode } from 'react';
import { Avatar, Icon, isMac, Logo, Menu, Spinner, keys } from '../components/ui';
import { Link } from '../router';
import { MODES, modeShortcut, type Mode } from './modes';

export interface Presence {
  id: string;
  name: string;
  color: string;
  file?: string;
}

interface Props {
  name: string;
  readOnly: boolean;
  /** Others only look who is in it, or ask for more. */
  canShare: boolean;
  /** The person can't leave comments either. */
  silent?: boolean;
  connected: boolean;
  /** How the sharing between browsers goes, for a project that is shared in that way. */
  sharing?: { says: string; bad: boolean };
  others: Presence[];
  modes: Mode[];
  mode: Mode;
  /** Open comments and suggestions, shown beside Read. */
  notes: number;
  phone: boolean;
  /** The menu that opens from the project's name. */
  menu: (close: () => void) => ReactNode;
  /** Whether the left column is there. Missing where a mode has none. */
  column?: boolean;
  onColumn: () => void;
  onMode: (m: Mode) => void;
  onPalette: () => void;
  onShare?: () => void;
  /** The desktop app can't share, and says there how to write with others. */
  alone?: boolean;
  /** Goes to where someone writes. Missing for people who only read. */
  onFollow?: (p: Presence) => void;
}

const here = (o: Presence) => (o.file ? `${o.name} is in ${o.file}` : `${o.name} is here`);
const NAMES = Object.fromEntries(MODES) as Record<Mode, string>;

/** The one bar over every mode: the paper, what stage it is in, and who is here. */
export function TopBar(p: Props) {
  const { name, others, phone, mode } = p;
  return (
    <header className="topbar" data-region="header">
      <div className="topbar-start">
        <Link to="/" className="brand" title="All projects">
          <Logo size={24} />
          <span className="visually-hidden">All projects</span>
        </Link>
        {!phone && p.column === undefined && <span className="column-place" aria-hidden />}
        {!phone && p.column !== undefined && (
          <button
            className="icon-btn"
            onClick={p.onColumn}
            aria-pressed={p.column}
            title={`${p.column ? 'Hide' : 'Show'} the contents and files (Ctrl+\\)`}
            aria-label="Contents and files"
          >
            <Icon name="column" size={17} />
          </button>
        )}
        <Menu
          trigger={(open, isOpen) => (
            <button className={`project-title ${isOpen ? 'on' : ''}`} onClick={open} title={name} aria-haspopup="menu" aria-expanded={isOpen}>
              <span>{name}</span>
              <Icon name="chevronDown" size={14} />
            </button>
          )}
        >
          {p.menu}
        </Menu>
        {p.readOnly && <span className="tag">{p.silent ? 'Read only' : 'Read and comment'}</span>}
        {p.sharing && (
          <button className={`conn share-state ${p.sharing.bad ? 'down' : ''}`} onClick={p.onShare} title="How this project is shared">
            <span role="status">{p.sharing.says}</span>
          </button>
        )}
        {!p.connected && (
          <span className="conn down" role="status">
            <Spinner size={11} /> Offline
          </span>
        )}
      </div>
      {!phone && (
        <nav className="modes" aria-label="Stages of the paper">
          {p.modes.map((m) => (
            <button
              key={m}
              className={m === mode ? 'on' : ''}
              aria-current={m === mode ? 'page' : undefined}
              data-mode={m}
              title={`${NAMES[m]} (${modeShortcut(m, isMac)})`}
              onClick={() => p.onMode(m)}
            >
              {NAMES[m]}
              {m === 'read' && p.notes > 0 && (
                <>
                  <span className="mode-count" aria-hidden>
                    {p.notes > 99 ? '99+' : p.notes}
                  </span>
                  <span className="visually-hidden">
                    , {p.notes} open {p.notes === 1 ? 'note' : 'notes'}
                  </span>
                </>
              )}
            </button>
          ))}
        </nav>
      )}
      <div className="topbar-end">
        <button className="palette-btn" onClick={p.onPalette} aria-label="Search files and commands" title={`Search files and commands (${keys('Mod+K')})`}>
          <Icon name="search" size={14} />
          <span>Search</span>
          <kbd>{keys('Mod+K')}</kbd>
        </button>
        {others.length > 0 && (
          <div className="presence">
            {others.slice(0, 4).map((o) =>
              p.onFollow ? (
                <button key={o.id} className="avatar-btn" onClick={() => p.onFollow!(o)} title={here(o)} aria-label={here(o)}>
                  <Avatar name={o.name} color={o.color} size={26} />
                </button>
              ) : (
                <span key={o.id} className="avatar-btn" role="img" title={`${o.name} is here`} aria-label={`${o.name} is here`}>
                  <Avatar name={o.name} color={o.color} size={26} />
                </span>
              ),
            )}
            {others.length > 4 && <span className="presence-more">+{others.length - 4}</span>}
          </div>
        )}
        {p.onShare && !phone && <button onClick={p.onShare}>{p.alone ? 'Co-authors' : p.canShare ? 'Share' : 'People'}</button>}
      </div>
    </header>
  );
}
