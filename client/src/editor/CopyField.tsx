import { copyText, Icon } from '../components/ui';

/** Something to take to another place: an address, a command, a token. */
export function CopyField({ label, value, action = 'Copy' }: { label: string; value: string; action?: string }) {
  return (
    <div className="copy-field">
      <input readOnly className="mono" value={value} onFocus={(e) => e.target.select()} aria-label={label} />
      <button aria-label={`${action}: ${label}`} onClick={() => copyText(value)}>
        <Icon name="copy" size={15} /> {action}
      </button>
    </div>
  );
}
