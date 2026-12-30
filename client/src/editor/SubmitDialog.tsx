import { useEffect, useState } from 'react';
import { get } from '../api';
import { Icon, Modal, Spinner } from '../components/ui';
import { checkLimits } from '../../../shared/limits';
import type { FullReport } from '../../../shared/report';
import type { Finding } from '../../../shared/submit';
import { usePersisted } from './hooks';
import { Switch } from './SettingsDialog';

interface Props {
  projectId: string;
  onOpen: (file: string, line: number) => void;
  onClose: () => void;
}

/** What one journal asks for. The numbers are what was typed. */
interface Journal {
  blind: boolean;
  pages: string;
  countRefs: boolean;
  abstract: string;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const limit = (text: string) => (/^\d{1,5}$/.test(text.trim()) && Number(text) > 0 ? Number(text) : undefined);

/** What is wrong and what only needs a look, in one or two sentences. */
function summary(all: Finding[]): string {
  const open = (level: Finding['level']) => all.filter((f) => f.level === level && !f.handled).length;
  const [problems, advice] = [open('problem'), open('advice')];
  if (problems) return `${count(problems, 'thing')} to fix before you send it${advice ? `, and ${advice} worth a look` : ''}.`;
  return `Nothing here should stop it.${advice ? ` ${count(advice, 'thing is', 'things are')} worth a look.` : ''}`;
}

/** Looks the paper over before it goes to arXiv or a journal, and packs its source. */
export function SubmitDialog({ projectId, onOpen, onClose }: Props) {
  const [report, setReport] = useState<FullReport | null>(null);
  const [error, setError] = useState('');
  const [comments, setComments] = useState(false);
  const [all, setAll] = useState(false);
  const [journal, setJournal] = usePersisted<Journal>(`ool.submit.${projectId}`, { blind: false, pages: '', countRefs: true, abstract: '' });
  const set = (change: Partial<Journal>) => setJournal((j) => ({ ...j, ...change }));
  useEffect(() => {
    get<FullReport>(`/api/projects/${projectId}/submission`).then(setReport, (e) => setError((e as Error).message));
  }, [projectId]);
  const { blind } = journal;
  const limits = report ? checkLimits(report.measures, { pages: limit(journal.pages), countRefs: journal.countRefs, abstract: limit(journal.abstract) }) : [];
  const query = blind ? 'blind=1' : [comments && 'comments=1', all && 'all=1'].filter(Boolean).join('&');
  const m = report?.measures;
  return (
    <Modal
      title="Check before you submit"
      onClose={onClose}
      wide
      className="submit"
      footer={
        report && (
          <>
            {blind ? (
              <p className="submit-options muted small">The anonymous package has no comments and no files that the paper does not use.</p>
            ) : (
              <div className="submit-options">
                <label className="check">
                  <input type="checkbox" checked={!comments} onChange={(e) => setComments(!e.target.checked)} /> Take out the comments
                </label>
                {report.unused.length > 0 && (
                  <label className="check" title={report.unused.join('\n')}>
                    <input type="checkbox" checked={!all} onChange={(e) => setAll(!e.target.checked)} /> Leave out {count(report.unused.length, 'file')} the
                    paper does not use
                  </label>
                )}
              </div>
            )}
            <span className="spacer" />
            {report.status !== 'error' && (
              <a className="button primary" href={`/api/projects/${projectId}/submission.zip${query && `?${query}`}`}>
                <Icon name="download" size={15} /> Download the {blind && 'anonymous '}package
              </a>
            )}
          </>
        )
      }
    >
      {error && (
        <div className="banner error inline">
          <Icon name="alert" /> {error}
        </div>
      )}
      {!report && !error && (
        <div className="empty">
          <Spinner size={22} />
          <b>Building the paper in an empty folder</b>
          <p>This is what arXiv and most journals do with your source.</p>
        </div>
      )}
      {report && m && (
        <>
          <p className="muted">{summary([...limits, ...(blind ? report.blind.findings : []), ...report.arxiv, ...report.layout, ...report.access])}</p>
          <section className="journal" aria-label="What the journal asks for">
            <div className="journal-row">
              <span>Reviewers must not know who we are</span>
              <Switch on={blind} label="Reviewers must not know who we are" onChange={(on) => set({ blind: on })} />
            </div>
            <div className="journal-row">
              <label>
                Pages at most
                <input inputMode="numeric" value={journal.pages} placeholder="Any" onChange={(e) => set({ pages: e.target.value })} />
              </label>
              <label className="check">
                <input type="checkbox" checked={journal.countRefs} onChange={(e) => set({ countRefs: e.target.checked })} /> References count
              </label>
              <label>
                Words in the abstract
                <input inputMode="numeric" value={journal.abstract} placeholder="Any" onChange={(e) => set({ abstract: e.target.value })} />
              </label>
            </div>
            <p className="muted small journal-has">
              {[
                m.pages && `The paper has ${count(m.pages, 'page')}`,
                m.refs && `the references start on page ${m.refs.page}`,
                m.abstract !== null && `the abstract has ${count(m.abstract, 'word')}`,
              ]
                .filter(Boolean)
                .join(', ')}
            </p>
          </section>
          {limits.length > 0 && <Findings title="Limits" list={limits} onOpen={onOpen} />}
          {blind && <Blind report={report} onOpen={onOpen} />}
          <Findings title="arXiv and journals" list={report.arxiv} onOpen={onOpen} />
          {report.layout.length > 0 && <Findings title="How the pages look" list={report.layout} onOpen={onOpen} />}
          <Findings title="Readers who use a screen reader" list={report.access} onOpen={onOpen} />
        </>
      )}
    </Modal>
  );
}

function Blind({ report, onOpen }: { report: FullReport; onOpen: Props['onOpen'] }) {
  const { findings, changes } = report.blind;
  const yours = findings.filter((f) => !f.handled);
  const handled = findings.filter((f) => f.handled);
  return (
    <>
      {yours.length > 0 && (
        <Findings title={yours.some((f) => f.level !== 'ok') ? 'What still says who you are' : 'Who wrote it'} list={yours} onOpen={onOpen} />
      )}
      {handled.length > 0 && <Findings title="Taken out of the anonymous package" list={handled} onOpen={onOpen} />}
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
          <Icon name="info" size={15} />
          <span>
            This looks in the usual places and cannot promise that nothing is left. Read the anonymous PDF once as a reviewer would, and check the pictures
            yourself.
          </span>
        </p>
      </div>
    </>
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

function Findings({ title, list, onOpen }: { title: string; list: Finding[]; onOpen: (file: string, line: number) => void }) {
  return (
    <section className="findings">
      <h3>{title}</h3>
      {list.map((f) => {
        const look = f.handled ? 'ok' : f.level;
        return (
          <div key={f.title} className={`finding ${look}`}>
            <Icon name={LOOK[look].icon} size={17} title={f.handled ? 'Taken care of' : LOOK[look].says} />
            <div>
              <b>{f.title}</b>
              {f.level !== 'ok' && f.detail && <p>{withCode(f.detail)}</p>}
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
          </div>
        );
      })}
    </section>
  );
}
