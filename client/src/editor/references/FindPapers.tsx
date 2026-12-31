import { useState } from 'react';
import { get, post } from '../../api';
import { Icon, Spinner, toastError } from '../../components/ui';
import { isPaperId } from '../../../../shared/references';
import { AddTo, count, Empty, Failed, PaperRow, saveToLibrary, useAdd, useRefs } from './shared';

interface Paper {
  id: string;
  title: string;
  authors: string;
  year: string;
  venue: string;
  retracted: boolean;
}
interface Found {
  key: string;
  bibtex: string;
  title: string;
  authors: string;
  year: string;
}

/** Searches Crossref and arXiv, and adds what someone picks. A DOI or an arXiv number goes straight to the paper. */
export function FindPapers() {
  const { projectId, role } = useRefs();
  const [source, setSource] = useState<'crossref' | 'arxiv'>('crossref');
  const [words, setWords] = useState('');
  const [author, setAuthor] = useState('');
  const [list, setList] = useState<Paper[] | null>(null);
  const [one, setOne] = useState<Found | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState('');
  const { add, busy } = useAdd();
  const canAdd = role !== 'viewer';

  const search = async (from = source) => {
    if (!words.trim() && !author.trim()) return;
    setSearching(true);
    setError('');
    setList(null);
    setOne(null);
    try {
      if (isPaperId(words)) setOne(await post<Found>(`/api/projects/${projectId}/refs/lookup`, { id: words }));
      else setList(await get<Paper[]>(`/api/papers?source=${from}&q=${encodeURIComponent(words)}&author=${encodeURIComponent(author)}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSearching(false);
    }
  };
  /** The full entry comes from the publisher once someone wants the paper. */
  const take = async (p: Paper, then: (bibtex: string) => Promise<unknown>) => {
    setPicked(p.id);
    try {
      await then((await post<Found>(`/api/projects/${projectId}/refs/lookup`, { id: p.id })).bibtex);
    } catch (e) {
      toastError(e);
    } finally {
      setPicked('');
    }
  };
  const choose = (s: 'crossref' | 'arxiv') => {
    setSource(s);
    if (list || error) void search(s);
  };

  return (
    <>
      <form
        className="refs-form plain"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <div className="search">
          <Icon name="search" />
          <input
            value={words}
            onChange={(e) => setWords(e.target.value)}
            placeholder="Words from the title, a DOI or an arXiv number"
            aria-label="Words from the title, a DOI or an arXiv number"
          />
        </div>
        <div className="refs-find">
          <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Author" aria-label="Author" />
          <div className="seg small" role="group" aria-label="Where to search">
            {(['crossref', 'arxiv'] as const).map((s) => (
              <button key={s} type="button" className={source === s ? 'active' : ''} aria-pressed={source === s} onClick={() => choose(s)}>
                {s === 'crossref' ? 'Crossref' : 'arXiv'}
              </button>
            ))}
          </div>
          <button className="primary" disabled={searching || (!words.trim() && !author.trim())}>
            {searching ? <Spinner /> : 'Search'}
          </button>
        </div>
      </form>
      {canAdd && (one || !!list?.length) && <AddTo />}
      {error && <Failed message={error} onRetry={() => void search()} />}
      {searching && (
        <p className="muted refs-wait" role="status">
          <Spinner /> {source === 'arxiv' && !isPaperId(words) ? 'Asking arXiv. It allows one search every 3 seconds.' : 'Searching'}
        </p>
      )}
      {!list && !one && !searching && !error && (
        <Empty icon="search" title="Search for a paper and add it">
          <p>This server asks Crossref, arXiv and doi.org. Only what you type here is sent.</p>
        </Empty>
      )}
      {list?.length === 0 && (
        <Empty icon="search" title={`${source === 'arxiv' ? 'arXiv' : 'Crossref'} found nothing`}>
          <p>Try fewer words, or search {source === 'arxiv' ? 'Crossref' : 'arXiv'}.</p>
        </Empty>
      )}
      {/* What came back, for someone who does not see the list appear. */}
      <p className="visually-hidden" role="status">
        {!searching && (one ? `Found ${one.title}` : list?.length ? `${count(list.length, 'paper')} found` : '')}
      </p>
      {one && (
        <div className="refs-one">
          <b>{one.title}</b>
          <div className="muted small">
            {one.authors} {one.year}
          </div>
          <pre className="refs-code">{one.bibtex}</pre>
          <Actions
            of={one.title}
            canAdd={canAdd}
            busy={busy}
            onAdd={(cite) => void add({ bibtex: one.bibtex }, cite)}
            onSave={() => void saveToLibrary({ bibtex: one.bibtex })}
          />
        </div>
      )}
      <ul className="refs-list" aria-label="Papers found">
        {list?.map((p) => (
          <PaperRow
            key={p.id}
            title={p.title}
            about={[p.authors, p.venue, p.year].filter(Boolean).join(' · ')}
            tag={p.retracted && <span className="tag refs-gone">Retracted</span>}
          >
            <Actions
              of={p.title}
              canAdd={canAdd}
              busy={picked === p.id || busy}
              onAdd={(cite) => void take(p, (bibtex) => add({ bibtex }, cite))}
              onSave={() => void take(p, (bibtex) => saveToLibrary({ bibtex }))}
            />
          </PaperRow>
        ))}
      </ul>
    </>
  );
}

/** `of` is the title of the paper, since every row has the same buttons. */
function Actions({ of, canAdd, busy, onAdd, onSave }: { of: string; canAdd: boolean; busy: boolean; onAdd: (cite: boolean) => void; onSave: () => void }) {
  return (
    <div className="refs-actions">
      {canAdd && (
        <>
          <button className="small" disabled={busy} onClick={() => onAdd(true)} aria-label={`Add and cite ${of}`}>
            Add and cite
          </button>
          <button className="small" disabled={busy} onClick={() => onAdd(false)} aria-label={`Add to references: ${of}`}>
            Add to references
          </button>
          <button className="small" disabled={busy} onClick={onSave} aria-label={`Save to your library: ${of}`}>
            Save to your library
          </button>
        </>
      )}
      {busy && <Spinner />}
    </div>
  );
}
