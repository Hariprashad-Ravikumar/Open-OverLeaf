import { useEffect, useRef, useState, type RefObject } from 'react';
import { api, del, get, post, timeAgo } from '../../api';
import { useKeptFocus } from '../../components/focus';
import { Icon, Spinner, toast, toastError, unlessBusy } from '../../components/ui';
import { MOST_AT_ONCE, type JudgeState } from '../../../../shared/claims/judge';
import type { CitedState, ClaimRow, Spot } from '../../../../shared/claims/report';
import { usePersisted } from '../hooks';
import { around, count, headline, inOrder, placeOf, SAYS, signOf, sortRows, stateOf, type FetchState, type Report } from './words';

type Open = (file: string, line?: number) => void;
interface Props {
  projectId: string;
  readOnly: boolean;
  onOpen: Open;
}

/** The last report of each project, for someone who fixed a number and comes back. */
const reports = new Map<string, { report: Report; at: number }>();

/** Compares the numbers of a paper with each other and with the papers it cites. */
export function Claims({ projectId, readOnly, onOpen }: Props) {
  const base = `/api/projects/${projectId}/claims`;
  const [found, setFound] = useState(reports.get(projectId) ?? null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [seen, setSeen] = usePersisted<string[]>(`ool.claims.${projectId}`, []);
  const alive = useRef(true);
  const page = useRef<HTMLDivElement>(null);
  useKeptFocus(page, () => page.current?.querySelector<HTMLElement>('h1') ?? null, '.claim, .cited-row');

  const check = async () => {
    setBusy(true);
    try {
      const next = { report: await get<Report>(base), at: Date.now() };
      reports.set(projectId, next);
      if (alive.current) (setFound(next), setError(''));
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void check();
    return () => void (alive.current = false);
  }, [projectId]);

  if (!found)
    return (
      <div className="submit-sheet">
        {busy ? (
          <div className="empty" role="status">
            <Spinner size={22} />
            <b>Comparing the numbers</b>
          </div>
        ) : (
          <div className="empty" role="alert">
            <Icon name="alert" size={28} />
            <b>The numbers could not be compared</b>
            <p>{error}</p>
            <button onClick={check}>Try again</button>
          </div>
        )}
      </div>
    );
  const { report } = found;
  const sorted = sortRows(report, seen);
  const says = headline(report, sorted);
  const leave = (r: ClaimRow) => setSeen((s) => [...s.filter((x) => x !== signOf(r)), signOf(r)].slice(-500));
  const list = (title: string, rows: ClaimRow[], about = '') =>
    rows.length > 0 && (
      <section className="findings">
        <h2>{title}</h2>
        {about && <p className="muted">{about}</p>}
        {rows.map((r) => (
          <Finding key={signOf(r)} row={r} onOpen={onOpen} action={{ label: 'Leave it as it is', run: () => leave(r) }} />
        ))}
      </section>
    );
  return (
    <div className="submit-sheet">
      <div className="submit-page claims" ref={page}>
        <header className="submit-head">
          <div>
            <h1 tabIndex={-1}>{says.title}</h1>
            {says.text.map((t) => (
              <p className="muted" key={t}>
                {t}
              </p>
            ))}
          </div>
          <div className="submit-again">
            <span className="muted small" role="status">
              {error ? `The check did not finish: ${error}` : busy ? 'Comparing again' : `Compared ${timeAgo(found.at)}`}
              {!error && !busy && <span className="visually-hidden">: {says.title}</span>}
            </span>
            <button className="small" {...unlessBusy(busy, check)}>
              {busy && <Spinner size={12} />} Compare again
            </button>
          </div>
        </header>

        {list('These differ', sorted.differs)}
        {list('Worth a look', sorted.look)}
        {list(
          'Maybe the same',
          sorted.alike,
          'As far as they can be read here, both places say the same. One of them is written in a way that is not read for sure, so look at the unit, the sign and the power of ten.',
        )}
        {sorted.left.length > 0 && (
          <details className="findings fine">
            <summary>
              <Icon name="check" size={16} /> {count(sorted.left.length, 'finding')} left as {sorted.left.length === 1 ? 'it is' : 'they are'}
            </summary>
            {sorted.left.map((r) => (
              <Finding
                key={signOf(r)}
                row={r}
                onOpen={onOpen}
                action={{ label: 'Bring it back', run: () => setSeen((s) => s.filter((x) => x !== signOf(r))) }}
              />
            ))}
          </details>
        )}

        <CitedPapers base={base} report={report} readOnly={readOnly} onChange={check} />
        {report.model && !readOnly && <AskModel base={base} report={report} model={report.model} onOpen={onOpen} />}

        <footer className="claims-foot">
          <p>This compares numbers. It can't tell whether a claim is right.</p>
          <p className="muted">
            It is only sure about plain ways to write a number, like 1.24(3) eV in a sentence or in a simple table. Everything else is worth a look, and most of
            that is fine. It compares results that have an error or a unit. Others, like an AUC of 0.87 or 1204 pictures, are mostly passed over. It doesn't
            read pictures, and it can miss a right number that is tied to the wrong thing. When two places differ, it can't say which one to trust.
          </p>
        </footer>
      </div>
    </div>
  );
}

function Finding({ row, onOpen, action }: { row: ClaimRow; onOpen: Open; action: { label: string; run: () => void } }) {
  const differs = row.level === 'differs';
  return (
    <div className={`finding claim ${differs ? 'problem' : 'advice'}`}>
      <Icon name={differs ? 'alert' : 'info'} size={17} title={differs ? 'Differs' : 'Worth a look'} />
      <div>
        <b>{raised(row.message)}</b>
        <Quote spot={row.here} onOpen={onOpen} />
        {row.there && <Quote spot={row.there} onOpen={onOpen} />}
        {row.source && (
          <div className="claim-quote">
            <Marked text={row.source.text} number={row.source.number} />
            <footer>
              {row.source.name}
              {row.source.page ? `, page ${row.source.page} of the PDF` : ''}
              {row.source.pdf && '. A PDF can lose what is raised and lowered, so look at the page itself.'}
            </footer>
          </div>
        )}
        <button className="link small" onClick={action.run}>
          {action.label}
        </button>
      </div>
    </div>
  );
}

/** `m/s^2` and `10^{-3}` with their powers raised. */
const raised = (text: string) => text.split(/\^(?:\{([-−]?\d+)\}|(\d)(?![\d\p{L}]))/u).map((part, i) => (i % 3 ? part && <sup key={i}>{part}</sup> : part));

function Marked({ text, number }: { text: string; number: string }) {
  const [before, it, after] = around(text, number);
  return (
    <p>
      {raised(before)}
      {it && <mark>{raised(it)}</mark>}
      {raised(after)}
    </p>
  );
}

function Quote({ spot, onOpen }: { spot: Spot; onOpen: Open }) {
  return (
    <div className="claim-quote">
      <Marked text={spot.text} number={spot.number} />
      <footer>
        {placeOf(spot)},{' '}
        <button className="link small" onClick={() => onOpen(spot.file, spot.line)}>
          {spot.file}, line {spot.line}
        </button>
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------- the papers that are cited
/** "Stop" takes the place of the button that started something, and gives it back. The focus goes along. */
const useButtonBeside = (part: RefObject<HTMLElement | null>) =>
  useKeptFocus(part, () => part.current?.querySelector<HTMLElement>('.cited-get button, .cited-row button'));

const NONE: FetchState = { running: false, done: 0, total: 0, failed: [] };

function CitedPapers({ base, report, readOnly, onChange }: { base: string; report: Report; readOnly: boolean; onChange: () => Promise<void> }) {
  const [state, setState] = useState(report.fetching ?? NONE);
  const [reading, setReading] = useState('');
  const part = useRef<HTMLElement>(null);
  useButtonBeside(part);
  useEffect(() => void (report.fetching && setState(report.fetching)), [report]);
  useEffect(() => {
    if (!state.running) return;
    const t = setTimeout(
      () =>
        get<FetchState>(`${base}/papers`).then(
          (s) => {
            setState(s);
            if (!s.running) void onChange();
          },
          () => setState((s) => ({ ...s })),
        ),
      700,
    );
    return () => clearTimeout(t);
  }, [state]);

  const { papers } = report;
  if (!papers.length) return null;
  const [used, others] = [papers.filter((p) => p.numbers), papers.filter((p) => !p.numbers)];
  const gettable = (list: CitedState[]) => list.filter((p) => p.state === 'can fetch');
  const run = async (list: CitedState[]) => {
    await post<FetchState>(`${base}/papers`, { keys: list.map((p) => p.key) }).then(setState, toastError);
  };
  const stop = () => del<FetchState>(`${base}/papers`).then(setState, toastError);
  const take = async (p: CitedState, file: File) => {
    setReading(p.key);
    try {
      const pages = await (await import('./pdftext')).pdfText(file);
      await api('PUT', `${base}/paper?key=${encodeURIComponent(p.key)}`, { pages });
      toast(`Read ${file.name} for ${p.name}`, 'success');
      await onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setReading('');
    }
  };
  const forget = async (p: CitedState) => {
    await del(`${base}/paper?key=${encodeURIComponent(p.key)}`).catch(toastError);
    await onChange();
  };
  const row = (p: CitedState) => (
    <CitedRow
      key={p.key}
      paper={p}
      readOnly={readOnly}
      reading={reading === p.key}
      failed={state.failed.find((f) => f.key === p.key)?.why}
      onPdf={take}
      onForget={forget}
    />
  );
  const get1 = gettable(used);
  const more = gettable(others);
  return (
    <section className="cited" aria-label="Papers you cite" ref={part}>
      <h2>Papers you cite</h2>
      <p className="muted">
        {used.length
          ? 'The numbers in a sentence with a citation are looked up in the paper that it cites, once the text of that paper is here.'
          : 'No sentence with a citation has a number with an error or a unit in it, so there is nothing to look up.'}
      </p>
      {!readOnly && (state.running || get1.length > 0) && (
        <div className="cited-get">
          {state.running ? (
            <>
              <button onClick={stop}>Stop</button>
              <span role="status">
                <Spinner size={13} /> {state.done} of {state.total} from arXiv
              </span>
            </>
          ) : (
            <button className="primary" onClick={() => run(get1)}>
              <Icon name="download" size={15} /> Get {count(get1.length, 'paper')} from arXiv
            </button>
          )}
          <p className="muted small">This asks arXiv for these papers by their numbers. Your text is not sent.</p>
        </div>
      )}
      {used.length > 0 && <ul>{used.map(row)}</ul>}
      {others.length > 0 && (
        <details className="findings fine cited-others">
          <summary>
            {used.length ? `${count(others.length, 'more paper is', 'more papers are')}` : count(others.length, 'paper is', 'papers are')} cited without a
            number beside it
          </summary>
          {!readOnly && !state.running && more.length > 0 && report.model && (
            <div className="cited-get">
              <button onClick={() => run(more)}>
                <Icon name="download" size={15} /> Get {count(more.length, 'of them', 'of them')} from arXiv
              </button>
            </div>
          )}
          <ul>{others.map(row)}</ul>
        </details>
      )}
    </section>
  );
}

interface CitedRowProps {
  paper: CitedState;
  readOnly: boolean;
  reading: boolean;
  /** Why arXiv didn't give it. */
  failed?: string;
  onPdf: (p: CitedState, file: File) => Promise<void>;
  onForget: (p: CitedState) => Promise<void>;
}
function CitedRow({ paper, readOnly, reading, failed, onPdf, onForget }: CitedRowProps) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const done = paper.state === 'read';
  const take = (file?: File) => {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return toast('Choose a PDF', 'error');
    void onPdf(paper, file);
  };
  return (
    <li
      className={`cited-row ${over ? 'drop' : ''}`}
      onDragOver={(e) => {
        if (readOnly || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (readOnly) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        take(e.dataTransfer.files[0]);
      }}
    >
      <div>
        <b>{paper.name}</b>
        <span>{paper.title}</span>
        {failed && !done && <span className="cited-why">{failed}</span>}
      </div>
      <span className="cited-state">
        {paper.numbers > 0 && <span className="muted">{count(paper.numbers, 'number')}</span>}
        <span>
          <Icon name={done ? 'check' : paper.state === 'can fetch' ? 'download' : 'pdf'} size={14} /> {stateOf(paper)}
        </span>
      </span>
      {!readOnly && (
        <span className="cited-do">
          {done ? (
            <button className="small ghost" onClick={() => onForget(paper)} aria-label={`Forget the text of ${paper.name}`}>
              Forget it
            </button>
          ) : (
            <button className="small" {...unlessBusy(reading, () => input.current?.click())} aria-label={`Choose the PDF of ${paper.name}`}>
              {reading && <Spinner size={12} />} Choose its PDF
            </button>
          )}
          <input
            ref={input}
            type="file"
            accept="application/pdf,.pdf"
            hidden
            aria-label={`PDF of ${paper.name}`}
            onChange={(e) => {
              take(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </span>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- with a model
function AskModel({ base, report, model, onOpen }: { base: string; report: Report; model: { host: string; name: string }; onOpen: Open }) {
  const [state, setState] = useState<JudgeState | null>(null);
  const part = useRef<HTMLElement>(null);
  useButtonBeside(part);
  useEffect(() => void get<JudgeState>(`${base}/model`).then(setState, () => {}), [base]);
  useEffect(() => {
    if (!state?.running) return;
    const t = setTimeout(() => get<JudgeState>(`${base}/model`).then(setState, () => setState((s) => s && { ...s })), 900);
    return () => clearTimeout(t);
  }, [state]);
  const n = report.questions;
  if (!n && !state?.rows.length) return null;
  const once = Math.min(n, MOST_AT_ONCE);
  return (
    <section className="claims-model" aria-label="Ask your model" ref={part}>
      <h2>Sentences without a number</h2>
      <p className="muted">
        {count(n, 'sentence cites', 'sentences cite')} a paper that is here and {n === 1 ? 'has' : 'have'} no number to compare. Your model can look for the
        passage behind {n === 1 ? 'it' : 'them'}.
      </p>
      <div className="cited-get">
        {state?.running ? (
          <>
            <button onClick={() => del<JudgeState>(`${base}/model`).then(setState, toastError)}>Stop</button>
            <span role="status">
              <Spinner size={13} /> {state.done} of {state.total}
            </span>
          </>
        ) : (
          n > 0 && (
            <button onClick={() => post<JudgeState>(`${base}/model`).then(setState, toastError)}>
              <Icon name="wand" size={15} /> {n > once ? `Ask about the first ${once}` : `Ask about ${n === 1 ? 'it' : `all ${n}`}`}
            </button>
          )
        )}
        <p className="muted small">
          The sentence and four passages go to {model.name} at {model.host}. A model can be wrong, so read the passage yourself.
        </p>
      </div>
      {state?.error && (
        <p className="error-text" role="alert">
          {state.error}
        </p>
      )}
      {state && state.rows.length > 0 && (
        <div className="findings">
          {inOrder(state.rows).map((r) => (
            <div key={r.id} className={`finding claim ${r.answer === 'says so' ? 'ok' : 'advice'}`}>
              <Icon name={SAYS[r.answer].icon} size={17} />
              <div>
                <b>{SAYS[r.answer].title}</b>
                <div className="claim-quote">
                  <p>{r.text}</p>
                  <footer>
                    <button className="link small" onClick={() => onOpen(r.file, r.line)}>
                      {r.file}, line {r.line}
                    </button>
                  </footer>
                </div>
                {r.quote && (
                  <div className="claim-quote">
                    <p>{r.quote}</p>
                    <footer>
                      {r.name}
                      {r.page ? `, page ${r.page} of the PDF` : ''}
                    </footer>
                  </div>
                )}
                {!r.quote && <p className="small">{r.name}</p>}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
