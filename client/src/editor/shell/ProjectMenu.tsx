import { Icon } from '../../components/ui';
import type { Mode } from '../modes';
import type { Panel } from './LeftColumn';

interface Props {
  close: () => void;
  phone: boolean;
  /** Stages that the header leaves out for this person. */
  modes: Mode[];
  onMode: (m: Mode) => void;
  onRename?: () => void;
  onCopy?: () => void;
  onShare?: () => void;
  /** Whether this person can invite others. */
  shares: boolean;
  /** The desktop app, where nobody else can come in. */
  alone?: boolean;
  /** Came to read, without an account. */
  guest: boolean;
  onSync?: () => void;
  onAccess?: () => void;
  /** For people without an account, who can't sign in elsewhere. */
  onDevice?: () => void;
  onWord?: () => void;
  onPanel: (p: Panel) => void;
  onWords: () => void;
  onSettings: () => void;
  zip: string;
  pdf?: string;
}

const MODE: Record<Mode, [icon: string, label: string]> = {
  write: ['edit', 'Open the source'],
  read: ['pdf', 'Read'],
  history: ['history', 'History'],
  submit: ['send', 'Submit'],
};

/** What opens from the project's name. */
export function ProjectMenu(p: Props) {
  const item = (icon: string, label: string, run?: () => void) =>
    run && (
      <button key={label} onClick={() => (p.close(), run())}>
        <Icon name={icon} /> {label}
      </button>
    );
  return (
    <>
      {item('edit', 'Rename', p.onRename)}
      {item('copy', 'Make a copy', p.onCopy)}
      {(p.phone || p.guest) && item(p.shares ? 'share' : 'user', p.alone ? 'Write with co-authors' : p.shares ? 'Share' : 'Who is in the project', p.onShare)}
      {p.modes.map((m) => item(...MODE[m], () => p.onMode(m)))}
      {p.phone && (
        <>
          {item('chat', 'Chat', p.alone ? undefined : p.onShare && (() => p.onPanel('chat')))}
          {item('book', 'References', () => p.onPanel('refs'))}
          {item('search', 'Search in all files', () => p.onPanel('search'))}
          {item('git', 'Git sync', p.onSync)}
        </>
      )}
      <hr />
      {!p.guest && (
        <a href={p.zip} onClick={p.close}>
          <Icon name="download" /> Download source (.zip)
        </a>
      )}
      {p.pdf && (
        <a href={p.pdf} onClick={p.close}>
          <Icon name="pdf" /> Download PDF
        </a>
      )}
      {item('file', 'Download as Word (.docx)', p.onWord)}
      {item('terminal', 'Work in your own tools', p.onAccess)}
      <hr />
      {item('user', 'Use another device as the same person', p.onDevice)}
      {item('list', 'Word count', p.onWords)}
      {item('settings', 'Settings', p.onSettings)}
    </>
  );
}
