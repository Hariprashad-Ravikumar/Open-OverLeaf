import { useEffect, useState } from 'react';
import { get } from '../api';
import { Icon, Modal, Spinner } from '../components/ui';
import type { Finding, SubmissionReport } from '../../../shared/submit';

interface Props {
  projectId: string;
  onOpen: (file: string, line: number) => void;
  onClose: () => void;
}

/** Looks the paper over before it goes to arXiv or a journal, and packs its source. */
export function SubmitDialog({ projectId, onOpen, onClose }: Props) {
  const [report, setReport] = useState<SubmissionReport | null>(null);
  const [error, setError] = useState('');
  const [comments, setComments] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    get<SubmissionReport>(`/api/projects/${projectId}/submission`).then(setReport, (e) => setError((e as Error).message));
  }, [projectId]);
  const problems = report ? report.arxiv.filter((f) => f.level === 'problem').length : 0;
  const advice = report ? [...report.arxiv, ...report.access].filter((f) => f.level === 'advice').length : 0;
  const query = [comments && 'comments=1', all && 'all=1'].filter(Boolean).join('&');
  return (
    <Modal
      title="Check before you submit"
      onClose={onClose}
      wide
      className="submit"
      footer={
        report && (
          <>
            <div className="submit-options">
              <label className="check">
                <input type="checkbox" checked={!comments} onChange={(e) => setComments(!e.target.checked)} /> Take out the comments
              </label>
              {report.unused.length > 0 && (
                <label className="check" title={report.unused.join('\n')}>
                  <input type="checkbox" checked={!all} onChange={(e) => setAll(!e.target.checked)} /> Leave out {report.unused.length} file
                  {report.unused.length === 1 ? '' : 's'} the paper does not use
                </label>
              )}
            </div>
            <span className="spacer" />
            {report.status !== 'error' && (
              <a className="button primary" href={`/api/projects/${projectId}/submission.zip${query && `?${query}`}`}>
                <Icon name="download" size={15} /> Download the package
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
      {report && (
        <>
          <p className="muted">
            {problems
              ? `${problems} thing${problems === 1 ? '' : 's'} to fix before arXiv will take it.`
              : `Nothing here should stop arXiv.${advice ? ` ${advice} thing${advice === 1 ? ' is' : 's are'} worth a look.` : ''}`}
          </p>
          <Findings title="arXiv and journals" list={report.arxiv} onOpen={onOpen} />
          <Findings title="Readers who use a screen reader" list={report.access} onOpen={onOpen} />
        </>
      )}
    </Modal>
  );
}

/** Sets the LaTeX inside a sentence as code. */
const withCode = (text: string) =>
  text.split(/(\\[A-Za-z]+(?:\[[^\]]*\])?(?:\{(?:[^{}]|\{[^}]*\})*\})*)/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

const ICON = { problem: 'alert', advice: 'info', ok: 'check' };

function Findings({ title, list, onOpen }: { title: string; list: Finding[]; onOpen: (file: string, line: number) => void }) {
  return (
    <section className="findings">
      <h3>{title}</h3>
      {list.map((f) => (
        <div key={f.title} className={`finding ${f.level}`}>
          <Icon name={ICON[f.level]} size={17} title={{ problem: 'Fix this', advice: 'Worth a look', ok: 'Fine' }[f.level]} />
          <div>
            <b>{f.title}</b>
            {f.level !== 'ok' && <p>{withCode(f.detail)}</p>}
            {f.names && (
              <p>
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
      ))}
    </section>
  );
}
