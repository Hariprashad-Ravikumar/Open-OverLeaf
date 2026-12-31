import { useRef, type ReactNode } from 'react';
import { Icon, keys } from '../../components/ui';
import { dragger, usePersisted } from '../hooks';
import { Divider } from './Divider';

/** What can stand in the column in place of the contents and the files. */
export type Panel = 'search' | 'notes' | 'chat' | 'refs' | 'writing';

export interface Tool {
  id: string;
  icon: string;
  label: string;
  count?: number;
  /** What the count counts, for a screen reader. */
  counts?: string;
  busy?: boolean;
  onClick: () => void;
}

interface Props {
  contents: ReactNode;
  /** Gets whether it is folded, and a way to fold it. */
  files: ((folded: boolean, fold: () => void) => ReactNode) | null;
  tools: Tool[];
}

/** The contents of the paper with its files below them, and a line of tools at the bottom. */
export function LeftColumn({ contents, files, tools }: Props) {
  const [share, setShare] = usePersisted('ool.contentsShare', 0.55);
  const [folds, setFolds] = usePersisted('ool.folds', { contents: false, files: false });
  const box = useRef<HTMLDivElement>(null);
  const clamp = (n: number) => Math.max(0.15, Math.min(0.85, n));
  const both = !folds.contents && !folds.files && !!files;
  return (
    <>
      <div className="column-lists" ref={box}>
        <section
          className={`contents-box ${folds.contents ? 'folded' : ''}`}
          aria-label="Contents of the paper"
          style={both ? { flex: `0 1 ${share * 100}%` } : undefined}
        >
          <div className="panel-head">
            <h2>
              <button className="fold" aria-expanded={!folds.contents} onClick={() => setFolds((f) => ({ ...f, contents: !f.contents }))}>
                Contents
              </button>
            </h2>
          </div>
          {!folds.contents && <div className="contents-body">{contents}</div>}
        </section>
        {both && (
          <Divider
            flat
            label="Height of the contents"
            value={{ now: share * 100, min: 15, max: 85, text: `${Math.round(share * 100)} percent` }}
            onDrag={(e) => {
              const r = box.current!.getBoundingClientRect();
              dragger((_x, y) => setShare(clamp((y - r.top) / r.height)))(e);
            }}
            onStep={(n) => setShare((s) => clamp(s + n * 0.05))}
            onReset={() => setShare(0.55)}
          />
        )}
        {files?.(folds.files, () => setFolds((f) => ({ ...f, files: !f.files })))}
      </div>
      {tools.length > 0 && (
        <nav className="column-tools" aria-label="Project tools">
          {tools.map((t) => (
            <button
              key={t.id}
              className="ghost small"
              onClick={t.onClick}
              data-rail={t.id}
              title={t.id === 'settings' ? `Settings and keyboard shortcuts (${keys('Mod+K')} finds them too)` : undefined}
            >
              <Icon name={t.icon} size={15} className={t.busy ? 'turning' : ''} />
              {t.label}
              {!!t.count && (
                <span className="tool-count">
                  {t.count > 99 ? '99+' : t.count}
                  <span className="visually-hidden"> {t.counts}</span>
                </span>
              )}
            </button>
          ))}
        </nav>
      )}
    </>
  );
}
