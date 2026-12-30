import { Icon, keys } from '../components/ui';

export type Panel = 'files' | 'search' | 'review' | 'chat';

export interface RailItem {
  id: string;
  icon: string;
  label: string;
  count?: number;
  busy?: boolean;
  onClick: () => void;
  on?: boolean;
  shortcut?: string;
}

/** The strip of icons on the left. The first group opens a panel or a window, the second sits at the bottom. */
export function Rail({ top, bottom }: { top: RailItem[]; bottom: RailItem[] }) {
  const button = (i: RailItem) => (
    <button
      key={i.id}
      className={`rail-btn ${i.on ? 'on' : ''}`}
      onClick={i.onClick}
      title={i.shortcut ? `${i.label} (${keys(i.shortcut)})` : i.label}
      aria-label={i.count ? `${i.label}, ${i.count}` : i.label}
      aria-pressed={i.on === undefined ? undefined : i.on}
      data-rail={i.id}
    >
      <Icon name={i.icon} size={19} />
      {!!i.count && <span className="count">{i.count > 99 ? '99+' : i.count}</span>}
    </button>
  );
  return (
    <nav className="rail" aria-label="Project tools">
      {top.map(button)}
      <div className="spacer" />
      {bottom.map(button)}
    </nav>
  );
}

/** On a phone the main views sit at the bottom, in reach of a thumb. */
export function PhoneBar({ items }: { items: RailItem[] }) {
  return (
    <nav className="phone-bar" aria-label="Views">
      {items.map((i) => (
        <button key={i.id} className={i.on ? 'on' : ''} onClick={i.onClick} aria-pressed={i.on} data-rail={i.id}>
          <span className="phone-icon">
            <Icon name={i.icon} size={20} />
            {!!i.count && <span className="count">{i.count}</span>}
          </span>
          {i.label}
        </button>
      ))}
    </nav>
  );
}
