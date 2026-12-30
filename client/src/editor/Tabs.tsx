import { useEffect, useRef, useState } from 'react';
import { useKeptFocus } from '../components/focus';
import { Icon } from '../components/ui';
import { fileIcon } from './FileTree';

interface Props {
  tabs: string[];
  current: string | null;
  /** Lines with errors, by file. */
  errors: Map<string, number>;
  onOpen: (path: string) => void;
  onClose: (path: string) => void;
  onMove: (from: string, to: string) => void;
}

/** The part of the screen that a tab shows. */
export const TAB_PANEL = 'open-file';

/** The open files. Names that repeat show their folder too. The arrow keys go along them, and Enter opens the one they are on. */
export function Tabs({ tabs, current, errors, onOpen, onClose, onMove }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  /** The tab that the arrow keys are on, while it is another one than the open file. */
  const [on, setOn] = useState<string | null>(null);
  const reach = on && tabs.includes(on) ? on : current;
  useEffect(() => {
    setOn(null);
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  useKeptFocus(strip, () => null, '[role=tab]');
  const name = (p: string) => p.split('/').pop()!;
  const twice = (p: string) => tabs.filter((t) => name(t) === name(p)).length > 1;
  const onKeyDown = (e: React.KeyboardEvent) => {
    const all = [...strip.current!.querySelectorAll<HTMLElement>('[role=tab]')];
    const at = all.indexOf(e.target as HTMLElement);
    if (at < 0) return;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      const i = (to + all.length) % all.length;
      setOn(tabs[i]);
      all[i].focus();
    } else if (e.key === 'Delete') {
      e.preventDefault();
      onClose(tabs[at]);
    }
  };
  return (
    <div
      className="tabs"
      role="tablist"
      aria-label="Open files"
      ref={strip}
      onWheel={(e) => {
        if (strip.current && !e.deltaX) strip.current.scrollLeft += e.deltaY;
      }}
      onKeyDown={onKeyDown}
    >
      {tabs.map((p) => {
        const bad = errors.get(p);
        return (
          <div
            key={p}
            role="presentation"
            className={`tab ${p === current ? 'active' : ''}`}
            draggable
            onDragStart={(e) => e.dataTransfer.setData('application/x-ool-tab', p)}
            onDragOver={(e) => e.dataTransfer.types.includes('application/x-ool-tab') && e.preventDefault()}
            onDrop={(e) => {
              const from = e.dataTransfer.getData('application/x-ool-tab');
              if (from && from !== p) onMove(from, p);
            }}
            onAuxClick={(e) => e.button === 1 && onClose(p)}
          >
            <button
              role="tab"
              aria-selected={p === current}
              aria-controls={p === current ? TAB_PANEL : undefined}
              aria-keyshortcuts="Delete"
              tabIndex={p === reach ? 0 : -1}
              className="tab-name"
              title={p}
              onClick={() => onOpen(p)}
            >
              <Icon name={fileIcon(p)} size={14} />
              <span>{name(p)}</span>
              {twice(p) && p.includes('/') && <span className="tab-folder">{p.slice(0, p.lastIndexOf('/'))}</span>}
              {!!bad && (
                <span className="tab-bad" title={`${bad} error${bad === 1 ? '' : 's'}`}>
                  {bad}
                  <span className="visually-hidden"> {bad === 1 ? 'error' : 'errors'}</span>
                </span>
              )}
            </button>
            {/* With the keyboard, Delete closes the tab. */}
            <button className="tab-close" onClick={() => onClose(p)} aria-label={`Close ${name(p)}`} title="Close" tabIndex={-1}>
              <Icon name="close" size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
