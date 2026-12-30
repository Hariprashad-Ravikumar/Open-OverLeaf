import { useId, type ReactNode } from 'react';

/** One subject on a page of settings: what it is about on the left, what to do on the right. */
export function Part({ title, lead, children }: { title: ReactNode; lead?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="part" aria-labelledby={id}>
      <div className="part-head">
        <h2 id={id}>{title}</h2>
        {lead && <p>{lead}</p>}
      </div>
      <div className="part-body">{children}</div>
    </section>
  );
}
