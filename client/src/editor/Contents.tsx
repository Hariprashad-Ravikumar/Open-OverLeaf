import { useEffect, useRef, useState } from 'react';
import { titleParts, type OutlineEntry } from './outline';

type Draw = typeof import('./render').math;
let draw: Draw | null = null;

/** A title with its formulas drawn. The code that draws them comes when a title has one. */
export function MathTitle({ title }: { title: string }) {
  const parts = titleParts(title);
  const [, ready] = useState(!!draw);
  const needs = parts.some((p) => p.math);
  useEffect(() => {
    if (!needs || draw) return;
    let off = false;
    void import('./render').then((m) => {
      draw = m.math;
      if (!off) ready(true);
    });
    return () => {
      off = true;
    };
  }, [needs]);
  return <>{parts.map((p, i) => (p.math ? <Formula key={i} tex={p.text} /> : p.text.replace(/\\([%&_#$])/g, '$1')))}</>;
}
function Formula({ tex }: { tex: string }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (draw) box.current?.replaceChildren(draw(tex, false, {}));
  });
  return <span ref={box}>{tex}</span>;
}

const KIND = { section: '', figure: 'Figure', table: 'Table', todo: 'To do' };

interface Props {
  outline: OutlineEntry[];
  /** The heading this person is under, as an index. */
  here: number;
  onOpen: (o: OutlineEntry) => void;
  empty: string;
}

/** The paper's contents as LaTeX would set them. */
export function Contents({ outline, here, onOpen, empty }: Props) {
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [here]);
  if (!outline.length) return <p className="contents-none">{empty}</p>;
  const top = Math.min(...outline.filter((o) => o.kind === 'section').map((o) => o.level), 6);
  let level = top;
  return (
    <nav className="contents" aria-label="Contents" ref={list}>
      {outline.map((o, i) => {
        if (o.kind === 'section') level = o.level;
        // A figure stands under its section.
        const depth = Math.max(0, Math.min(3, (o.kind === 'section' ? o.level : level + 1) - top));
        const name = o.kind === 'section' ? '' : `${KIND[o.kind]}${o.number ? ` ${o.number}` : ''}: `;
        return (
          <button
            key={`${o.file}:${o.line}:${o.kind}:${i}`}
            className={`toc-line ${o.kind} depth${depth} ${i === here ? 'here' : ''}`}
            aria-current={i === here ? 'location' : undefined}
            title={`${o.file}, line ${o.line}`}
            onClick={() => onOpen(o)}
          >
            {o.kind === 'section' && <span className="toc-number">{o.number ?? ''}</span>}
            <span className="toc-title">
              {name}
              <MathTitle title={o.title} />
            </span>
            {o.page !== null && (
              <>
                <span className="toc-leader" aria-hidden />
                <span className="toc-page">
                  <span className="visually-hidden">page </span>
                  {o.folio ?? o.page}
                </span>
              </>
            )}
          </button>
        );
      })}
    </nav>
  );
}
