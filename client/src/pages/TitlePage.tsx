import type { FormEvent, ReactNode } from 'react';
import { Icon, Logo } from '../components/ui';

/** A single sheet on the desk, set like the title page of a paper. For signing in, and for people a link brings here. */
export function TitlePage({
  title,
  lead,
  error,
  onSubmit,
  children,
}: {
  title: string;
  lead?: ReactNode;
  error?: string | null;
  onSubmit?: () => void;
  children: ReactNode;
}) {
  const inner = (
    <>
      <h1>{title}</h1>
      {lead && <p className="auth-lead">{lead}</p>}
      {error && (
        <p className="auth-error" role="alert">
          <Icon name="alert" /> <span>{error}</span>
        </p>
      )}
      {children}
    </>
  );
  return (
    <main className="auth-page">
      <div className="auth-brand">
        <Logo size={26} />
        <span>Open-OverLeaf</span>
      </div>
      {onSubmit ? (
        <form className="auth-card" onSubmit={(e: FormEvent) => (e.preventDefault(), onSubmit())}>
          {inner}
        </form>
      ) : (
        <div className="auth-card">{inner}</div>
      )}
      <p className="auth-foot">An open-source LaTeX editor. Not affiliated with or endorsed by Overleaf.</p>
    </main>
  );
}
