import { Icon } from '../../components/ui';

export interface PhoneItem {
  id: string;
  icon: string;
  label: string;
  count?: number;
  on?: boolean;
  onClick: () => void;
}

/** On a phone the views sit at the bottom, in reach of a thumb. */
export function PhoneBar({ items }: { items: PhoneItem[] }) {
  return (
    <nav className="phone-bar" aria-label="Views">
      {items.map((i) => (
        <button key={i.id} className={i.on ? 'on' : ''} onClick={i.onClick} aria-pressed={i.on} data-rail={i.id}>
          <span className="phone-icon">
            <Icon name={i.icon} size={20} />
            {!!i.count && (
              <span className="count" aria-hidden>
                {i.count > 99 ? '99+' : i.count}
              </span>
            )}
          </span>
          {i.label}
          {!!i.count && <span className="visually-hidden">, {i.count}</span>}
        </button>
      ))}
    </nav>
  );
}
