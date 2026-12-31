import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { typedText } from '../../../../shared/typed';
import { ApiError, get, post } from '../../api';
import { Icon, keys, Spinner, toast } from '../../components/ui';
import { useKept } from '../notes/kept';

/** The source of a paragraph, as GET /paragraph gives it. What else it holds goes back with the change, so that it lands in the same one. */
interface Paragraph {
  file: string;
  line: number;
  from: number;
  to: number;
  text: string;
  /** What it is known by when it is saved, so that it lands in no other paragraph. */
  version: string;
  anchor: string;
  /** Where the words that were picked stand in it. */
  words?: { from: number; to: number };
  /** Some of the words that were picked stand somewhere else. */
  part?: boolean;
}

interface Props {
  projectId: string;
  /** What to ask for: a place on a page, with the words that were selected. */
  at: { page: number; x: number; y: number; quote?: string; before?: string; after?: string };
  /** The change waits for a decision. */
  suggest: boolean;
  /** Who decides about it. */
  decides?: string;
  /** For people who write in the source as well. */
  onOpen?: (file: string, line: number) => void;
  onSaved: () => void;
  onClose: () => void;
}

interface Typed {
  /** The place it was typed for, and the paragraph as it was then. */
  at: string;
  of: string;
  text: string;
  whole: boolean;
  /** Its writer says that it is LaTeX. Otherwise every sign in it shows on the page as it is. */
  latex?: boolean;
}

/** Whether a passage has anything in it that only LaTeX understands. */
export const hasSigns = (s: string) => /[\\{}$~&#^_%]/.test(s);

/** The words that were picked on the page, or their whole paragraph, to change them without leaving the page. */
export function SourceBox({ projectId, at, suggest, decides, onOpen, onSaved, onClose }: Props) {
  const [par, setPar] = useState<Paragraph | null>(null);
  /** The new words for the part that is shown. What someone typed is still there after a reload. */
  const [kept, setTyped] = useKept<Typed | null>(`source.${projectId}`, null, (v) => !v);
  const here = [at.page, at.x, at.y, at.quote].join();
  const typed = kept?.at === here ? kept : null;
  const [whole, setWhole] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const base = `/api/projects/${projectId}/paragraph`;
  const load = () => {
    setError('');
    const said = Object.fromEntries((['quote', 'before', 'after'] as const).flatMap((k) => (at[k] ? [[k, at[k]!]] : [])));
    get<Paragraph>(`${base}?${new URLSearchParams({ page: String(at.page), x: String(at.x), y: String(at.y), ...said })}`).then(
      (p) => {
        // The older way to find the words, for a server that doesn't say where they are.
        const i = p.words ? -1 : at.quote ? p.text.indexOf(at.quote) : -1;
        const words = p.words ?? (i >= 0 ? { from: i, to: i + at.quote!.length } : undefined);
        setPar({ ...p, words });
        setWhole(!words || !!typed?.whole);
        if (!typed || typed.of === p.text) return;
        setTyped({ ...typed, of: p.text });
        if (typed.whole) setError('Someone changed this paragraph since you wrote this. Compare the two before you save.');
      },
      (e) =>
        setError(
          e instanceof ApiError && e.status === 404
            ? `The source of this place could not be found. ${onOpen ? 'Open Write and look for the words there.' : 'Leave a comment instead.'}`
            : (e as Error).message,
        ),
    );
  };
  useEffect(load, [at.page, at.x, at.y]);

  const words = par?.words;
  const part = par ? (whole || !words ? { from: 0, to: par.text.length } : words) : { from: 0, to: 0 };
  const old = par?.text.slice(part.from, part.to) ?? '';
  const text = typed?.text ?? old;
  const changed = !!par && text !== old;
  useLayoutEffect(() => {
    const el = field.current;
    if (!par || !el) return;
    el.focus({ preventScroll: true });
    // Only the words: ready to type over. The paragraph: the same words are picked in it.
    if (!whole) el.select();
    else if (words && !changed) el.setSelectionRange(words.from, words.to);
    else el.setSelectionRange(0, 0);
  }, [par, whole]);
  // It grows with the text.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 420)}px`;
  }, [text, par, whole]);

  /** The whole paragraph with the new words in it, and how it goes into the source. */
  const next = par ? par.text.slice(0, part.from) + text + par.text.slice(part.to) : '';
  const made = useMemo(() => (par && changed ? typedText(par.text, next) : null), [par, next, changed]);
  const latex = !!typed?.latex;

  const change = (next: string) => setTyped(par && next !== old ? { at: here, of: par.text, text: next, whole, latex } : null);
  /** What was typed for the words stays when the rest of the paragraph shows. */
  const showAll = () => {
    if (!par) return;
    setWhole(true);
    setTyped(next === par.text ? null : { at: here, of: par.text, text: next, whole: true, latex });
  };
  const close = () => {
    setTyped(null);
    onClose();
  };
  const save = async () => {
    if (!par || !changed || busy) return;
    if (!latex && made?.broken) return setError(made.broken);
    setBusy(true);
    try {
      const { words: _words, part: _part, ...place } = par;
      await post(base, { ...place, old: par.text, text: next, suggest, latex });
      toast(!suggest ? 'Saved' : decides ? `${decides} decides about your suggestion` : 'Suggested. It waits until someone accepts it.', 'success');
      setTyped(null);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const name = suggest ? 'Suggest a change' : whole ? 'Edit this paragraph' : 'Edit these words';
  return (
    <section
      className="note-card suggestion active source-box"
      aria-label={name}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          // Escape doesn't throw work away.
          if (!changed) close();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.stopPropagation();
          void save();
        }
      }}
    >
      <div className="note-head">
        <b>{name}</b>
        {par && onOpen && (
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
        <>
          <label className="source-label">
            {whole ? 'The paragraph' : 'Replace these words with'}
            <textarea ref={field} className="source-field" spellCheck value={text} onChange={(e) => change(e.target.value)} />
          </label>
          {par.part && <p className="muted small">You chose words from more than one passage. These are the ones in the first.</p>}
          {!!(made?.signs.length || latex) && (
            <div className="source-signs small">
              {!latex && (
                <p>
                  The page will show {made!.signs.length === 1 ? 'the sign' : 'the signs'} <code>{made!.signs.join(' ')}</code> as you typed{' '}
                  {made!.signs.length === 1 ? 'it' : 'them'}.
                </p>
              )}
              <label className="check">
                <input type="checkbox" checked={latex} onChange={(e) => typed && setTyped({ ...typed, latex: e.target.checked })} /> What I typed is LaTeX
              </label>
            </div>
          )}
          {hasSigns(old) && (
            <p className="muted small">
              Signs like <code>{/\\[A-Za-z]+(\{[^{}]*\})?/.exec(old)?.[0].slice(0, 24) ?? (old.match(/[$~&#^_%{}]/)?.[0] || '~')}</code> belong to LaTeX. Leave
              them as they are.
            </p>
          )}
        </>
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
        {par && !whole && (
          <button className="small ghost" onClick={showAll}>
            Show the paragraph
          </button>
        )}
        <button className="small ghost" onClick={close}>
          Cancel
        </button>
      </div>
    </section>
  );
}
