import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useKeptFocus } from '../../components/focus';
import { stack } from './stack';

interface Item {
  id: string;
  want: number;
}

/** Notes at the height of their words, moved down where they would lie on each other. */
export function Stack<T extends Item>({
  items,
  active,
  gap = 6,
  label,
  children,
}: {
  items: T[];
  active: string | null;
  gap?: number;
  label: string;
  children: (item: T) => ReactNode;
}) {
  const list = useRef<HTMLOListElement>(null);
  useKeptFocus(list, () => null, 'li');
  const [heights, setHeights] = useState<Record<string, number>>({});
  const measure = useRef(() => {});
  measure.current = () => {
    const next: Record<string, number> = {};
    for (const li of list.current?.children ?? []) next[(li as HTMLElement).dataset.id!] = (li as HTMLElement).offsetHeight;
    setHeights((was) => (Object.keys(next).length === Object.keys(was).length && Object.entries(next).every(([k, h]) => was[k] === h) ? was : next));
  };
  useLayoutEffect(() => measure.current());
  // A reply box that opens, or a font that comes late, changes a note without this list hearing of it.
  useLayoutEffect(() => {
    const watch = new ResizeObserver(() => measure.current());
    for (const li of list.current?.children ?? []) watch.observe(li);
    return () => watch.disconnect();
  }, [items.map((i) => i.id).join()]);
  const tops = stack(
    items.map((i) => ({ id: i.id, want: i.want, height: heights[i.id] ?? 28 })),
    active,
    gap,
  );
  const end = Math.max(0, ...items.map((i) => tops.get(i.id)! + (heights[i.id] ?? 28)));
  return (
    <ol className="note-stack" ref={list} aria-label={label} style={{ height: end }}>
      {items.map((i) => (
        <li key={i.id} data-id={i.id} style={{ top: tops.get(i.id) }}>
          {children(i)}
        </li>
      ))}
    </ol>
  );
}
