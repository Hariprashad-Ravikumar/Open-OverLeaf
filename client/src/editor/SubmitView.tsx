import { useEffect, useState } from 'react';
import { get, timeAgo, type User } from '../api';
import { Icon, Spinner, unlessBusy } from '../components/ui';
import { Reply } from '../reply/Reply';
import type { FullReport } from '../../../shared/report';
import type { Finding } from '../../../shared/submit';
import { Claims } from './claims/Claims';
import { usePersisted } from './hooks';
import { notANumber, ANY_JOURNAL, anonymousPdf, lengths, packText, packUrl, sortReport, verdict, type Journal, type Row } from './submission';

export type SubmitPart = 'check' | 'claims' | 'reply';
type Open = (file: string, line?: number) => void;
type Place = NonNullable<Finding['goTo']>;
type Go = (to: Place) => void;

interface Props {
  projectId: string;
  readOnly: boolean;
  me: Pick<User, 'id' | 'name'>;
  onOpen: Open;
  /** Opens the check of the references, or the list of notes. */
  onGo: (to: Exclude<Place, 'claims'>) => void;
  /** Which part shows first. */
  start?: SubmitPart;
  /** Goes up when someone changes a point of the reply. */
  replyVersion?: number;
}

/** The last stage of a paper: the check before it goes out, and the answers when the reviews are in. */
export function SubmitView({ projectId, readOnly, me, onOpen, onGo, start, replyVersion = 0 }: Props) {
  const [kept, setKept] = usePersisted<SubmitPart>(`ool.submitpart.${projectId}`, 'check');
  const [part, setPart] = useState(start ?? kept);
  useEffect(() => void (start && setPart(start)), [start]);
  const go = (next: SubmitPart) => (setPart(next), setKept(next));
  return (
    <div className="submit-view">
      <div className="submit-parts">
        <div className="seg" role="group" aria-label="Before and after the review">
          <button
            className={part === 'check' ? 'active' : ''}
            aria-pressed={part === 'check'}
            data-region-start={part === 'check' || undefined}
            onClick={() => go('check')}
          >
            <span>
              Check <span className="rest">the paper</span>
            </span>
          </button>
          <button
            className={part === 'claims' ? 'active' : ''}
            aria-pressed={part === 'claims'}
            data-region-start={part === 'claims' || undefined}
            onClick={() => go('claims')}
          >
            Claims
          </button>
          <button
            className={part === 'reply' ? 'active' : ''}
            aria-pressed={part === 'reply'}
            data-region-start={part === 'reply' || undefined}
            onClick={() => go('reply')}
          >
            <span>
              Reply <span className="rest">to reviewers</span>
            </span>
          </button>
        </div>
      </div>
      {part === 'check' ? (
        <CheckPaper projectId={projectId} onOpen={onOpen} onGo={(to) => (to === 'claims' ? go('claims') : onGo(to))} />
      ) : part === 'claims' ? (
        <Claims projectId={projectId} readOnly={readOnly} onOpen={onOpen} />
      ) : (
        <Reply projectId={projectId} version={replyVersion} readOnly={readOnly} me={me} onOpen={onOpen} />
      )}
    </div>
  );
}

/** The last report of each project, so that someone who fixed a thing and comes back has the list while it is made again. */
const reports = new Map<string, { report: FullReport; at: number }>();

/** Looks the paper over before it goes to arXiv or a journal, and packs its source. */
function CheckPaper({ projectId, onOpen, onGo }: { projectId: string; onOpen: Open; onGo: Go }) {
  const [journal, setJournal] = usePersisted<Journal>(`ool.submit.${projectId}`, ANY_JOURNAL);
  const { blind } = journal;
  const [found, setFound] = useState(reports.get(projectId) ?? null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let off = false;
    setBusy(true);
    setError('');
    get<FullReport>(`/api/projects/${projectId}/submission${blind ? '?blind=1' : ''}`)
      .then((report) => {
        const next = { report, at: Date.now() };
        reports.set(projectId, next);
        if (!off) setFound(next);
      })
      .catch((e: Error) => off || setError(e.message))
      .finally(() => off || setBusy(false));
    return () => void (off = true);
  }, [projectId, round, blind]);
  const again = () => setRound(round + 1);

  if (!found)
    return (
      <div className="submit-sheet">
        {busy ? (
          <div className="empty" role="status">
            <Spinner size={22} />
            <b>Building the paper in an empty folder</b>
            <p>This is what arXiv and most journals do with your source. It takes about as long as a first compile.</p>
          </div>
        ) : (
          <div className="empty" role="alert">
            <Icon name="alert" size={28} />
            <b>The paper could not be checked</b>
            <p>{error}</p>
            <button onClick={again}>Check again</button>
          </div>
        )}
      </div>
    );
  return (
    <div className="submit-sheet">
      <div className="submit-page">
        <Report projectId={projectId} report={found.report} busy={busy} journal={journal} setJournal={setJournal} onOpen={onOpen} onGo={onGo}>
          <div className="submit-again">
            <span className="muted small" role="status">
              {error ? `The check did not finish: ${error}` : busy ? 'Checking again' : `Checked ${timeAgo(found.at)}`}
              {!error && !busy && <span className="visually-hidden">: {verdict(sortReport(found.report, journal)).title}</span>}
            </span>
            <button className="small" {...unlessBusy(busy, again)}>
              {busy && <Spinner size={12} />} Check again
            </button>
          </div>
        </Report>
      </div>
    </div>
  );
}

const bad = (text: string) => (notANumber(text) ? { 'aria-invalid': true, 'aria-describedby': 'journal-bad' } : {});

interface ReportProps {
  projectId: string;
  report: FullReport;
  /** A newer report is on its way. */
  busy: boolean;
  journal: Journal;
  setJournal: (change: (j: Journal) => Journal) => void;
  onOpen: Open;
  onGo: Go;
  children: React.ReactNode;
}

function Report({ projectId, report, busy, journal, setJournal, onOpen, onGo, children }: ReportProps) {
  const [comments, setComments] = useState(false);
  const [all, setAll] = useState(false);
  const set = (change: Partial<Journal>) => setJournal((j) => ({ ...j, ...change }));
  const { blind } = journal;
  const sorted = sortReport(report, journal);
  const says = verdict(sorted);
  const pack = { blind, comments, all };
  const copy = blind ? report.anonymous : undefined;
  const measures = copy?.pdf ? copy.measures : report.measures;
  return (
    <>
      <header className="submit-head">
        <div>
          <h1>{says.title}</h1>
          <p className="muted">{says.text}</p>
        </div>
        {children}
      </header>

      <section className="journal" aria-label="What the journal asks for">
        <label className="check">
          <input type="checkbox" checked={blind} onChange={(e) => set({ blind: e.target.checked })} /> Hide who wrote it
        </label>
        <label>
          Pages at most
          <input inputMode="numeric" value={journal.pages} placeholder="Any" {...bad(journal.pages)} onChange={(e) => set({ pages: e.target.value })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={journal.countRefs} onChange={(e) => set({ countRefs: e.target.checked })} /> Count the references as pages
        </label>
        <label>
          Words in the abstract
          <input
            inputMode="numeric"
            value={journal.abstract}
            placeholder="Any"
            {...bad(journal.abstract)}
            onChange={(e) => set({ abstract: e.target.value })}
          />
        </label>
        {(notANumber(journal.pages) || notANumber(journal.abstract)) && (
          <p className="small journal-bad" id="journal-bad" role="alert">
            Type a whole number, such as 8. Until then this limit is not checked.
          </p>
        )}
        <p className="muted small journal-has">{lengths(measures, measures !== report.measures)}</p>
      </section>

      {sorted.fix.length > 0 && <Findings title="To fix" list={sorted.fix} onOpen={onOpen} onGo={onGo} />}
      {sorted.look.length > 0 && <Findings title="Worth a look" list={sorted.look} onOpen={onOpen} onGo={onGo} />}
      {sorted.handled.length > 0 && <Findings title="Taken out of the anonymous package" list={sorted.handled} onOpen={onOpen} />}
      {blind && <BlindNote changes={report.blind.changes} />}
      {sorted.fine.length > 0 && (
        <details className="findings fine">
          <summary>
            <Icon name="check" size={16} /> {sorted.fine.length} {sorted.fine.length === 1 ? 'thing is' : 'things are'} fine
          </summary>
          {sorted.fine.map((f) => (
            <FindingRow key={f.area + f.title} f={f} onOpen={onOpen} />
          ))}
        </details>
      )}

      <section className="submit-pack" aria-label="The package">
        <h2>The package</h2>
        {report.status === 'error' ? (
          <p className="muted">It is made once the paper compiles without an error.</p>
        ) : (
          <>
            <p>{packText(report, pack)}</p>
            {!blind && (
              <div className="submit-options">
                <label className="check">
                  <input type="checkbox" checked={!comments} onChange={(e) => setComments(!e.target.checked)} /> Take out the LaTeX comments
                </label>
                {report.unused.length > 0 && (
                  <label className="check" title={report.unused.join('\n')}>
                    <input type="checkbox" checked={!all} onChange={(e) => setAll(!e.target.checked)} /> Leave out{' '}
                    {report.unused.length === 1 ? 'the file' : `the ${report.unused.length} files`} the paper does not use
                  </label>
                )}
              </div>
            )}
            <div className="submit-get">
              {blind &&
                (copy?.pdf ? (
                  <a className="button primary" href={anonymousPdf(projectId)}>
                    <Icon name="pdf" size={15} /> Download the anonymous PDF
                  </a>
                ) : (
                  <button className="primary" disabled>
                    {busy ? <Spinner size={13} /> : <Icon name="pdf" size={15} />} {busy ? 'Making the anonymous PDF' : 'There is no anonymous PDF'}
                  </button>
                ))}
              <a className={`button ${blind ? '' : 'primary'}`} href={packUrl(projectId, pack)}>
                <Icon name="download" size={15} /> Download the {blind ? 'anonymous source' : 'package'}
              </a>
              {copy?.pdf && (
                <a href={anonymousPdf(projectId, true)} target="_blank" rel="noreferrer">
                  Read the anonymous PDF in a new tab
                </a>
              )}
            </div>
          </>
        )}
      </section>
    </>
  );
}

function BlindNote({ changes }: { changes: string[] }) {
  return (
    <div className="blind-note">
      {changes.length > 0 && (
        <details>
          <summary>What the anonymous package changes ({changes.length})</summary>
          <ul>
            {changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </details>
      )}
      <p>
        This looks in the usual places and cannot promise that nothing is left. Read the anonymous PDF once as a reviewer would, and check the pictures
        yourself.
      </p>
    </div>
  );
}

/** Sets the LaTeX inside a sentence as code. */
const withCode = (text: string) =>
  text.split(/(\\[A-Za-z]+(?:\[[^\]]*\])?(?:\{(?:[^{}]|\{[^}]*\})*\})*)/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

const LOOK = {
  problem: { icon: 'alert', says: 'Fix this' },
  advice: { icon: 'info', says: 'Worth a look' },
  ok: { icon: 'check', says: 'Fine' },
};

function Findings({ title, list, onOpen, onGo }: { title: string; list: Row[]; onOpen: Open; onGo?: Go }) {
  return (
    <section className="findings">
      <h2>{title}</h2>
      {list.map((f) => (
        <FindingRow key={f.area + f.title} f={f} onOpen={onOpen} onGo={onGo} />
      ))}
    </section>
  );
}

const GO: Record<Place, string> = { references: 'Open the check of the references', notes: 'Open the notes', claims: 'See both places in Claims' };

function FindingRow({ f, onOpen, onGo }: { f: Row; onOpen: Open; onGo?: Go }) {
  const look = f.handled ? 'ok' : f.level;
  return (
    <div className={`finding ${look}`}>
      <Icon name={LOOK[look].icon} size={17} title={f.handled ? 'Taken care of' : LOOK[look].says} />
      <div>
        <b>{f.title}</b>
        {f.level !== 'ok' && f.detail && <p>{withCode(f.detail)}</p>}
        {f.goTo && onGo && (
          <button className="link small" onClick={() => onGo(f.goTo!)}>
            {GO[f.goTo]}
          </button>
        )}
        {f.names && (
          <p className="finding-names">
            {f.names.map((n) => (
              <code key={n}>{n}</code>
            ))}
          </p>
        )}
        {!!f.places?.length && (
          <div className="places">
            {f.places.slice(0, 6).map((p, i) => (
              <button key={i} className="link small" onClick={() => onOpen(p.file, p.line)}>
                {p.file}, line {p.line}
              </button>
            ))}
            {f.places.length > 6 && <span className="muted small">and {f.places.length - 6} more</span>}
          </div>
        )}
      </div>
      <span className="finding-area">{f.area}</span>
    </div>
  );
}
