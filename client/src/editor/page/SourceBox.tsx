import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, get, post } from '../../api';
import { Icon, keys, Spinner, toast } from '../../components/ui';

/** The source of a paragraph, as GET /paragraph gives it. */
interface Paragraph {
  file: string;
  line: number;
  from: number;
  to: number;
  text: string;
  /** What it is known by when it is saved, so that it lands in no other paragraph. */
  version: string;
  anchor: string;
}

interface Props {
  projectId: string;
  /** What to ask for: a place on a page, with the words that were selected. */
  at: { page: number; x: number; y: number; quote?: string };
  /** The change waits for a decision. */
  suggest: boolean;
  onOpen: (file: string, line: number) => void;
  onSaved: () => void;
  onClose: () => void;
}

/** The LaTeX of one paragraph beside its page, to change it without leaving the page. */
export function SourceBox({ projectId, at, suggest, onOpen, onSaved, onClose }: Props) {
  const [par, setPar] = useState<Paragraph | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const base = `/api/projects/${projectId}/paragraph`;
  const load = () => {
    setError('');
    const q = new URLSearchParams({ page: String(at.page), x: String(at.x), y: String(at.y), ...(at.quote ? { quote: at.quote } : {}) });
    get<Paragraph>(`${base}?${q}`).then(
      (p) => (setPar(p), setText(p.text)),
      (e) =>
        setError(
          e instanceof ApiError && e.status === 404
            ? 'The source of this place could not be found. Open Write and look for the words there.'
            : (e as Error).message,
        ),
    );
  };
  useEffect(load, [at.page, at.x, at.y]);
  useEffect(() => {
    const el = field.current;
    if (!par || !el) return;
    el.focus({ preventScroll: true });
    const i = at.quote ? par.text.indexOf(at.quote) : -1;
    if (i >= 0) el.setSelectionRange(i, i + at.quote!.length);
    else el.setSelectionRange(0, 0);
  }, [par]);
  // It grows with the text.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 420)}px`;
  }, [text, par]);

  const changed = !!par && text !== par.text;
  const save = async () => {
    if (!par || !changed || busy) return;
    setBusy(true);
    try {
      const { file, from, to, version, anchor } = par;
      await post(base, { file, from, to, version, anchor, old: par.text, text, suggest });
      toast(suggest ? 'Your suggestion waits for a decision' : 'Saved', 'success');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <section
      className="note-card suggestion active source-box"
      aria-label={suggest ? 'Suggest a change' : 'Edit this paragraph'}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          // Escape doesn't throw work away.
          if (!changed) onClose();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.stopPropagation();
          void save();
        }
      }}
    >
      <div className="note-head">
        <b>{suggest ? 'Suggest a change' : 'Edit this paragraph'}</b>
        {par && (
          <button className="link small" onClick={() => onOpen(par.file, par.line)}>
            Open in Write
          </button>
        )}
      </div>
      {error && (
        <p className="note-error" role="alert">
          <Icon name="alert" size={14} /> {error}
        </p>
      )}
      {par ? (
        <textarea
          ref={field}
          className="source-field"
          spellCheck
          aria-label={`Source of the paragraph, ${par.file}, line ${par.line}`}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      ) : (
        !error && (
          <p className="muted small">
            <Spinner size={12} /> Looking up the source
          </p>
        )
      )}
      <div className="note-actions">
        {par && (
          <button className="small" disabled={!changed || busy} onClick={() => void save()} title={keys('Mod+Enter')}>
            {suggest ? 'Suggest it' : 'Save'}
          </button>
        )}
        <button className="small ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </section>
  );
}
