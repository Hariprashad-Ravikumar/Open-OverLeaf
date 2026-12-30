import { useEffect, useRef } from 'react';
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

/** The open files. Names that repeat show their folder too. */
export function Tabs({ tabs, current, errors, onOpen, onClose, onMove }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  const name = (p: string) => p.split('/').pop()!;
  const twice = (p: string) => tabs.filter((t) => name(t) === name(p)).length > 1;
  return (
    <div
      className="tabs"
      role="tablist"
      aria-label="Open files"
      ref={strip}
      onWheel={(e) => {
        if (strip.current && !e.deltaX) strip.current.scrollLeft += e.deltaY;
      }}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!step || !current) return;
        const next = tabs[(tabs.indexOf(current) + step + tabs.length) % tabs.length];
        onOpen(next);
        requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
      }}
    >
      {tabs.map((p) => {
        const bad = errors.get(p);
        return (
          <div
            key={p}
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
            <button role="tab" aria-selected={p === current} tabIndex={p === current ? 0 : -1} className="tab-name" title={p} onClick={() => onOpen(p)}>
              <Icon name={fileIcon(p)} size={14} />
              <span>{name(p)}</span>
              {twice(p) && p.includes('/') && <span className="tab-folder">{p.slice(0, p.lastIndexOf('/'))}</span>}
              {!!bad && <span className="tab-bad" title={`${bad} error${bad === 1 ? '' : 's'}`} />}
            </button>
            <button className="tab-close" onClick={() => onClose(p)} aria-label={`Close ${name(p)}`} title="Close" tabIndex={-1}>
              <Icon name="close" size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
