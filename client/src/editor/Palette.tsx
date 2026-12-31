import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, keys } from '../components/ui';
import { fileIcon } from './FileTree';
import type { OutlineEntry } from './outline';

export interface Command {
  id: string;
  label: string;
  icon: string;
  group: string;
  shortcut?: string;
  /** Other words people might type for it. */
  words?: string;
  run: () => void;
}

interface Props {
  commands: Command[];
  files: string[];
  /** Headings of the paper. */
  outline: OutlineEntry[];
  /** Start with commands only. */
  only?: boolean;
  onFile: (path: string) => void;
  onLine: (line: number, file?: string) => void;
  onClose: () => void;
}

interface Hit {
  key: string;
  icon: string;
  label: string;
  note?: string;
  shortcut?: string;
  group: string;
  score: number;
  run: () => void;
}

/** How well `query` fits `text`: whole words first, then letters in order. 0 means no fit. */
export function fit(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  const t = text.toLowerCase();
  if (!q) return 1;
  const at = t.indexOf(q);
  if (at === 0) return 100;
  if (at > 0) return /[\s/._-]/.test(t[at - 1]) ? 80 : 60;
  if (q.split(/\s+/).every((w) => t.includes(w))) return 50;
  let i = 0;
  let gaps = 0;
  let last = -1;
  for (const ch of q.replace(/\s/g, '')) {
    i = t.indexOf(ch, i);
    if (i < 0) return 0;
    if (last >= 0) gaps += i - last - 1;
    last = i++;
  }
  return Math.max(1, 30 - gaps);
}

export function Palette({ commands, files, outline, only, onFile, onLine, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const before = useRef(document.activeElement as HTMLElement | null);

  const hits = useMemo(() => {
    const commandsOnly = only || query.startsWith('>');
    const line = /^:(\d+)$/.exec(query);
    if (line)
      return [{ key: 'line', icon: 'arrowRight', label: `Go to line ${line[1]}`, group: 'Go to', score: 1, run: () => onLine(Number(line[1])) }] as Hit[];
    const q = query.replace(/^>/, '');
    const out: Hit[] = commands.map((c) => ({
      key: c.id,
      icon: c.icon,
      label: c.label,
      shortcut: c.shortcut,
      group: c.group,
      score: Math.max(fit(q, c.label), c.words ? fit(q, c.words) * 0.7 : 0),
      run: c.run,
    }));
    if (!commandsOnly) {
      for (const f of files)
        out.push({
          key: `f:${f}`,
          icon: fileIcon(f),
          label: f.split('/').pop()!,
          note: f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : undefined,
          group: 'Files',
          score: Math.max(fit(q, f.split('/').pop()!), fit(q, f) * 0.8) * 1.05,
          run: () => onFile(f),
        });
      if (q.trim())
        for (const o of outline)
          out.push({
            key: `h:${o.file}:${o.line}:${o.kind}`,
            icon: o.kind === 'figure' ? 'image' : o.kind === 'table' ? 'table' : 'outline',
            label: o.title.replace(/\$/g, ''),
            note: `${o.file}, line ${o.line}`,
            group: 'Headings',
            score: fit(q, o.title) * 0.9,
            run: () => onLine(o.line, o.file),
          });
    }
    const good = out.filter((h) => h.score >= (q.trim() ? 8 : 1));
    // The whole menu of a phone: what is cut off here, nobody would find.
    const most = only ? Infinity : 60;
    if (!q.trim()) return good.sort((a, b) => Number(b.group === 'Files') - Number(a.group === 'Files')).slice(0, most);
    // Groups stay together, the one with the best match first.
    const best = new Map<string, number>();
    for (const h of good) best.set(h.group, Math.max(best.get(h.group) ?? 0, h.score));
    return good.sort((a, b) => best.get(b.group)! - best.get(a.group)! || a.group.localeCompare(b.group) || b.score - a.score).slice(0, most);
  }, [query, commands, files, outline]);

  useEffect(() => setAt(0), [query]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const close = () => {
    onClose();
    before.current?.focus?.();
  };
  const pick = (h?: Hit) => {
    if (!h) return;
    close();
    h.run();
  };

  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // On a phone this is a menu first, and the keyboard would cover half of it.
    (only ? list : field).current?.focus();
    const opener = before.current;
    // The keys that open it close it too.
    return () => void (document.activeElement === document.body && opener?.isConnected && opener.focus());
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const on = e.target as HTMLElement;
    const go = (i: number) => (e.preventDefault(), setAt(Math.max(0, Math.min(i, hits.length - 1))));
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (on === list.current && (e.key === 'Home' || e.key === 'End')) go(e.key === 'Home' ? 0 : hits.length);
    else if ((e.key === 'Enter' || (e.key === ' ' && on === list.current)) && on.tagName !== 'BUTTON') (e.preventDefault(), pick(hits[at]));
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      // Round the field, the button and the list, and never out to the page behind.
      e.preventDefault();
      const stops = [...box.current!.querySelectorAll<HTMLElement>('input, button, [role=listbox]')];
      stops[(stops.indexOf(on) + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
    } else if (on === list.current && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) field.current?.focus();
  };
  const chosen = hits[at] ? `p-${at}` : undefined;

  return createPortal(
    <div className={`modal-backdrop palette-backdrop ${only ? 'menu-like' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Files and commands" ref={box} onKeyDown={onKeyDown}>
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input
            ref={field}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="File, heading or command"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={chosen}
            aria-label="Files and commands"
          />
          {only ? (
            <button className="icon-btn" onClick={close} aria-label="Close">
              <Icon name="close" />
            </button>
          ) : (
            <kbd>Esc</kbd>
          )}
        </div>
        <p role="status" className={hits.length ? 'visually-hidden' : 'palette-none'}>
          {hits.length
            ? query && `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}`
            : 'Nothing matches. Type > for commands only, or :120 to go to line 120.'}
        </p>
        <div className="palette-list" id="palette-list" role="listbox" aria-label="Files and commands" aria-activedescendant={chosen} tabIndex={0} ref={list}>
          {hits.map((h, i) => (
            <div key={h.key} role="presentation">
              {(i === 0 || hits[i - 1].group !== h.group) && <div className="palette-group">{h.group}</div>}
              <div
                id={`p-${i}`}
                role="option"
                aria-selected={i === at}
                className="palette-item"
                onMouseMove={() => i !== at && setAt(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(h)}
              >
                <Icon name={h.icon} size={16} />
                <span className="palette-label">{h.label}</span>
                {h.note && <span className="palette-note">{h.note}</span>}
                {h.shortcut && <kbd>{keys(h.shortcut)}</kbd>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
