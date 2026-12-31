import { useMemo, useState } from 'react';
import { post } from '../../api';
import { Icon, Spinner, toast } from '../../components/ui';
import { parseBib, searchCitations, tidy } from '../../../../shared/bibtex';
import type { Added } from '../../../../shared/references';
import { AddTo, copyItem, count, Empty, PaperRow, saveToLibrary, sayAdded, useRefs } from './shared';

/** The entries of this project: search them, cite them, paste new ones. */
export function InPaper({ onFind }: { onFind?: () => void }) {
  const { projectId, role, symbols, onCite, onOpen } = useRefs();
  const [query, setQuery] = useState('');
  const [pasting, setPasting] = useState(false);
  const cites = symbols?.cites;
  const hits = useMemo(() => searchCitations(cites ?? [], query, 80), [cites, query]);
  const canAdd = role !== 'viewer';
  return (
    <>
      <div className="search">
        <Icon name="search" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Author, title, year or journal"
          aria-label="Search the references in this paper"
        />
      </div>
      {canAdd && (
        <div className="refs-bar">
          <span className="muted small" role="status">
            {cites ? `${query && hits.length < cites.length ? `${hits.length} of ` : ''}${count(cites.length, 'entry', 'entries')}` : ''}
          </span>
          <span className="spacer" />
          <button className="small" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>
            <Icon name="plus" size={14} /> Paste BibTeX
          </button>
        </div>
      )}
      {pasting && <Paste onDone={() => setPasting(false)} />}
      {!cites && (
        <p className="muted refs-wait" role="status">
          <Spinner /> Reading the .bib files
        </p>
      )}
      {cites && cites.length > 0 && hits.length === 0 && <Empty icon="search" title="No reference matches that" />}
      {cites?.length === 0 && !pasting && (
        <Empty icon="book" title="No references yet">
          <p>{canAdd ? 'Paste BibTeX here, or take entries from your library.' : 'This project has no .bib entries.'}</p>
          {canAdd && onFind && <button onClick={onFind}>Find papers</button>}
        </Empty>
      )}
      <ul className="refs-list" aria-label="References in this paper">
        {hits.map((c) => (
          <PaperRow
            key={`${c.file}:${c.line}`}
            title={c.title || c.key}
            about={[c.authors, c.venue, c.year].filter(Boolean).join(' · ')}
            code={c.key}
            hint="Cite this at the cursor"
            onPress={canAdd ? () => onCite(c.key) : undefined}
            menu={[
              ...(onOpen ? [{ icon: 'edit', label: `Go to line ${c.line} of ${c.file}`, run: () => onOpen(c.file, c.line) }] : []),
              { icon: 'book', label: 'Save to your library', run: () => void saveToLibrary({ project: projectId, file: c.file, key: c.key }) },
              copyItem('Copy the key', c.key),
            ]}
          />
        ))}
      </ul>
    </>
  );
}

function Paste({ onDone }: { onDone: () => void }) {
  const { projectId, file, suggesting, reload } = useRefs();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const found = useMemo(() => parseBib(text), [text]);
  const add = async () => {
    setBusy(true);
    setRefused('');
    const answers: (Added & { loaded: boolean; suggested: boolean })[] = [];
    try {
      for (const e of found) answers.push(await post(`/api/projects/${projectId}/refs/add`, { file, bibtex: tidy(e, e.key), suggest: suggesting }));
      if (answers.length === 1) sayAdded(answers[0]);
      else {
        const fresh = answers.filter((a) => !a.existing).length;
        const had = answers.length - fresh;
        toast(`Added ${count(fresh, 'entry', 'entries')} to ${file}${had ? `. ${had} ${had === 1 ? 'was' : 'were'} there already.` : ''}`, 'success');
      }
      onDone();
    } catch (e) {
      setRefused((e as Error).message);
    } finally {
      setBusy(false);
      if (answers.length) reload();
    }
  };
  return (
    <form
      className="refs-form"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <label>
        BibTeX
        <textarea autoFocus rows={6} className="mono" value={text} onChange={(e) => setText(e.target.value)} placeholder="@article{...}" spellCheck={false} />
      </label>
      <AddTo />
      {refused && (
        <p className="danger-text small" role="alert">
          {refused}
        </p>
      )}
      <div className="row end">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button className="primary" disabled={!found.length || busy}>
          {busy ? <Spinner /> : found.length > 1 ? `Add ${found.length} entries` : 'Add to references'}
        </button>
      </div>
      {text.trim() && !found.length && <p className="danger-text small">There is no entry in that yet. One starts with @article{'{'} or something like it.</p>}
    </form>
  );
}
