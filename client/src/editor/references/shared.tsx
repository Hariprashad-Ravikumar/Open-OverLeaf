import { createContext, useContext, useState, type ReactNode } from 'react';
import { post, type Role, type Symbols } from '../../api';
import { copyText, Icon, Menu, toast, toastError } from '../../components/ui';
import type { Added, BibFile } from '../../../../shared/references';

/** What every tab needs to know about the project and the person. */
export interface RefsProject {
  projectId: string;
  role: Role;
  /** The person's changes become suggestions. */
  suggesting: boolean;
  symbols: Symbols | null;
  files: BibFile[];
  /** Where new entries go. */
  file: string;
  setFile: (file: string) => void;
  /** Loads the entries again after a change. */
  reload: () => void;
  /** Goes up when something in the project changed. */
  version: number;
  onCite: (key: string) => void;
  onOpen?: (file: string, line: number) => void;
}
export const RefsContext = createContext<RefsProject>(null!);
export const useRefs = () => useContext(RefsContext);

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type AddAnswer = Added & { loaded: boolean; suggested: boolean };
/** Says that a paper went in, and what is left to do so that the paper finds it. */
export function sayAdded(r: AddAnswer) {
  if (r.existing) return toast(`${r.file} already has this paper as ${r.key}`);
  const done = r.suggested ? `Suggested ${r.key} for ${r.file}` : `Added ${r.key} to ${r.file}`;
  if (r.loaded) return toast(done, 'success');
  toast(`${done}. The paper does not load that file yet. Add \\bibliography{${r.file.replace(/\.bib$/i, '')}} before \\end{document}.`, 'info', 12_000);
}

/** Adds an entry to the project, from BibTeX or from the library, and cites it if asked to. */
export function useAdd() {
  const { projectId, file, suggesting, reload, onCite } = useRefs();
  const [busy, setBusy] = useState(false);
  const add = async (what: { bibtex: string } | { library: string }, cite: boolean) => {
    setBusy(true);
    try {
      const r = await post<AddAnswer>(`/api/projects/${projectId}/refs/add`, { ...what, file, suggest: suggesting });
      sayAdded(r);
      reload();
      if (cite) onCite(r.key);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { add, busy };
}

/** Keeps an entry for other projects. */
export async function saveToLibrary(what: { bibtex: string } | { id: string } | { project: string; file: string; key: string }) {
  try {
    const r = await post<{ added: number; existing: number }>('/api/library', what);
    if (r.added) toast(r.added === 1 ? 'Saved to your library' : `Saved ${r.added} entries to your library`, 'success');
    else toast(r.existing === 1 ? 'Your library has this paper already' : 'Your library has all of these already');
    return r.added > 0;
  } catch (e) {
    toastError(e);
    return false;
  }
}

/** Picks the .bib file for new entries. With one to choose from it only names it. */
export function AddTo() {
  const { files, file, setFile } = useRefs();
  const open = [...new Set([...files.filter((f) => !f.linked).map((f) => f.path), file])];
  if (open.length < 2)
    return (
      <p className="muted small refs-to">
        New entries go to <code>{file}</code>
      </p>
    );
  return (
    <label className="inline small refs-to">
      Add to
      <select value={file} onChange={(e) => setFile(e.target.value)}>
        {open.map((f) => (
          <option key={f}>{f}</option>
        ))}
      </select>
    </label>
  );
}

/** One paper in a list. Pressing it does the main thing; the rest is in a menu. */
export function PaperRow({
  title,
  about,
  code,
  tag,
  hint,
  onPress,
  menu,
  children,
}: {
  title: string;
  about: string;
  code?: string;
  tag?: ReactNode;
  /** What pressing it does. */
  hint?: string;
  onPress?: () => void;
  menu?: { icon: string; label: string; danger?: boolean; run: () => void }[];
  children?: ReactNode;
}) {
  const body = (
    <>
      <b>
        {title} {tag}
      </b>
      <span className="muted small">
        {about} {code && <code>{code}</code>}
      </span>
    </>
  );
  return (
    <li className="refs-row">
      <div className="refs-line">
        {onPress ? (
          <button className="refs-main" onClick={onPress} title={hint}>
            {body}
          </button>
        ) : (
          <div className="refs-main">{body}</div>
        )}
        {menu && menu.length > 0 && (
          <Menu
            align="right"
            trigger={(open, isOpen) => (
              <button className="icon-btn" onClick={open} aria-haspopup="menu" aria-expanded={isOpen} aria-label={`More for ${title}`} title="More">
                <Icon name="more" />
              </button>
            )}
          >
            {(close) =>
              menu.map((m) => (
                <button key={m.label} role="menuitem" className={m.danger ? 'danger' : ''} onClick={() => (close(), m.run())}>
                  <Icon name={m.icon} /> {m.label}
                </button>
              ))
            }
          </Menu>
        )}
      </div>
      {children}
    </li>
  );
}

export const copyItem = (label: string, text: string) => ({ icon: 'copy', label, run: () => copyText(text) });

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty small-empty">
      <Icon name={icon} size={22} />
      <b>{title}</b>
      {children}
    </div>
  );
}

export function Failed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="banner error inline" role="alert">
      <Icon name="alert" /> <span>{message}</span>
      <button className="small" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
