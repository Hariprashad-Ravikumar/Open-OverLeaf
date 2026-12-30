import type { ReactNode } from 'react';
import { Icon } from '../components/ui';

/** The top of something that stands in the left column in place of the contents, with the way back. */
export function PanelHead({ title, onBack, children }: { title: string; onBack: () => void; children?: ReactNode }) {
  return (
    <div className="panel-head">
      <button className="icon-btn back" onClick={onBack} title="Back to the contents (Escape)" aria-label="Back to the contents" data-rail="files">
        <Icon name="chevronLeft" />
      </button>
      <h2 tabIndex={-1}>{title}</h2>
      {children && <div className="panel-actions">{children}</div>}
    </div>
  );
}
