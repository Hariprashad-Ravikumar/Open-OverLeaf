import { useEffect, useState } from 'react';
import { del, get } from '../../api';
import { Icon, Spinner, toast, toastError } from '../../components/ui';
import { isPaperId, type LibraryEntry } from '../../../../shared/references';
import { AddTo, copyItem, count, Empty, Failed, PaperRow, saveToLibrary, useAdd, useRefs } from './shared';

type Entry = Omit<LibraryEntry, 'hay'>;

/** Entries a person keeps once and uses in any project. */
export function YourLibrary() {
  const { role } = useRefs();
  const [query, setQuery] = useState('');
  const [answer, setAnswer] = useState<{ total: number; entries: Entry[] } | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [round, setRound] = useState(0);
  const { add, busy } = useAdd();
  const canAdd = role !== 'viewer';
  const again = () => setRound((n) => n + 1);

  useEffect(() => {
    const stop = new AbortController();
    const t = setTimeout(
      () =>
        get<{ total: number; entries: Entry[] }>(`/api/library?q=${encodeURIComponent(query)}`, stop.signal).then(
          (a) => (setAnswer(a), setError('')),
          (e) => !stop.signal.aborted && setError((e as Error).message),
        ),
      query ? 140 : 0,
    );
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [query, round]);

  const remove = async (e: Entry) => {
    try {
      const { bibtex } = await del<{ bibtex: string }>(`/api/library/${e.id}`);
      again();
      toast(`Removed ${e.key} from your library`, 'info', 8000, { label: 'Undo', run: () => void saveToLibrary({ bibtex }).then(again) });
    } catch (err) {
      toastError(err);
    }
  };

  const total = answer?.total ?? 0;
  return (
    <>
      <div className="search">
        <Icon name="search" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Author, title, year or journal" aria-label="Search your library" />
      </div>
      <div className="refs-bar">
        <span className="muted small" role="status">
          {answer ? `${query && answer.entries.length < total ? `${answer.entries.length} of ` : ''}${count(total, 'entry', 'entries')}` : ''}
        </span>
        <span className="spacer" />
        {total > 0 && (
          <a className="small" href="/api/library.bib" download="library.bib">
            Download .bib
          </a>
        )}
        <button className="small" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          <Icon name="plus" size={14} /> Add entries
        </button>
      </div>
      {adding && <AddEntries onDone={(changed) => (setAdding(false), changed && again())} />}
      {error && <Failed message={error} onRetry={again} />}
      {!answer && !error && (
        <p className="muted refs-wait" role="status">
          <Spinner /> Opening your library
        </p>
      )}
      {answer && total === 0 && !adding && (
        <Empty icon="book" title="Your library is empty">
          <p>Save an entry here once and use it in all your projects. Only you see it.</p>
        </Empty>
      )}
      {total > 0 && answer!.entries.length === 0 && <Empty icon="search" title="Nothing in your library matches that" />}
      {canAdd && total > 0 && <AddTo />}
      <ul className="refs-list" aria-label="Your library" aria-busy={busy}>
        {answer?.entries.map((e) => (
          <PaperRow
            key={e.id}
            title={e.title || e.key}
            about={[e.authors, e.venue, e.year].filter(Boolean).join(' · ')}
            code={e.key}
            hint="Add this to the paper and cite it at the cursor"
            onPress={canAdd ? () => !busy && void add({ library: e.id }, true) : undefined}
            menu={[
              ...(canAdd
                ? [
                    { icon: 'comment', label: 'Add and cite', run: () => void add({ library: e.id }, true) },
                    { icon: 'plus', label: 'Add to references', run: () => void add({ library: e.id }, false) },
                  ]
                : []),
              copyItem('Copy as BibTeX', e.bibtex),
              { icon: 'trash', label: 'Remove from your library', danger: true, run: () => void remove(e) },
            ]}
          />
        ))}
      </ul>
      {!query && total > (answer?.entries.length ?? 0) && <p className="muted small">These are the newest. Search to see the others.</p>}
    </>
  );
}

function AddEntries({ onDone }: { onDone: (changed: boolean) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (bibtex: string) => {
    setBusy(true);
    const id = bibtex.trim();
    const saved = await saveToLibrary(!__BROWSER_EDITION__ && isPaperId(id) ? { id } : { bibtex });
    setBusy(false);
    if (saved) onDone(true);
  };
  return (
    <form
      className="refs-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save(text);
      }}
    >
      <label>
        {__BROWSER_EDITION__ ? 'BibTeX' : 'BibTeX, a DOI or an arXiv number'}
        <textarea
          autoFocus
          rows={5}
          className="mono"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={__BROWSER_EDITION__ ? '@article{...}' : '10.1103/PhysRevD.96.094508'}
          spellCheck={false}
        />
      </label>
      <div className="row wrap">
        <label className="button-like">
          <input
            type="file"
            accept=".bib,.bibtex,text/plain"
            className="visually-hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              if (file.size > 4_500_000) return toast('That file is larger than 4.5 MB. Split it into smaller ones.', 'error');
              void file.text().then(save, toastError);
            }}
          />
          <Icon name="upload" size={14} /> Choose a .bib file
        </label>
        <span className="spacer" />
        <button type="button" onClick={() => onDone(false)}>
          Cancel
        </button>
        <button className="primary" disabled={!text.trim() || busy}>
          {busy ? <Spinner /> : 'Save to your library'}
        </button>
      </div>
    </form>
  );
}
