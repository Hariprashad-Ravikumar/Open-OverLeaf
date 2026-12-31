import { useEffect, useRef, useState } from 'react';
import { del, get, post, timeAgo } from '../../api';
import { askFirst, copyText, Icon, Spinner, toast, toastError } from '../../components/ui';
import { grouped, KINDS, reportText, type LookupProgress, type RefFinding, type RefReport } from '../../../../shared/refcheck';
import { count, Empty, Failed, useRefs } from './shared';

type Report = RefReport & { online: LookupProgress | null };

const ICON = { problem: 'alert', advice: 'info', hint: 'info' };
const SAYS = { problem: 'Fix this', advice: 'Worth a look', hint: 'A hint' };
/** Findings of one kind that one press can settle together. */
const TOGETHER: { is: (f: RefFinding) => boolean; label: (n: number) => string; ask?: string }[] = [
  { is: (f) => f.kind === 'unused', label: (n) => `Remove all ${n}`, ask: 'Remove' },
  { is: (f) => f.kind === 'capitals', label: () => 'Add braces to all of them' },
  { is: (f) => f.kind === 'record' && f.id.includes('|doi-'), label: (n) => `Add ${n} DOIs` },
];

/** Looks the bibliography over before a reviewer does. */
export function Check() {
  const { projectId, role, suggesting, version, reload } = useRefs();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [online, setOnline] = useState<LookupProgress | null>(null);
  const [busy, setBusy] = useState('');
  const [checking, setChecking] = useState(false);
  const alive = useRef(true);
  const sum = useRef<HTMLDivElement>(null);
  const base = `/api/projects/${projectId}/refs`;
  const canFix = role !== 'viewer';

  const check = async () => {
    setChecking(true);
    try {
      const r = await get<Report>(`${base}/check`);
      if (!alive.current) return;
      setReport(r);
      setOnline(r.online);
      setError('');
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setChecking(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => void check(), [projectId, version]);

  // The look-up goes on at the server, also when this is closed.
  useEffect(() => {
    if (!online?.running) return;
    const t = setTimeout(
      () =>
        get<LookupProgress>(`${base}/online`).then(
          (o) => {
            if (!alive.current) return;
            // Every now and then the findings so far, and all of them at the end.
            setOnline({ ...o });
            if (!o.running || Math.floor(o.done / 10) !== Math.floor(online.done / 10)) void check();
          },
          () => alive.current && setOnline({ ...online }),
        ),
      700,
    );
    return () => clearTimeout(t);
  }, [online]);

  const lookUp = async (stop: boolean) => {
    setBusy('online');
    try {
      const o = await (stop ? del<LookupProgress>(`${base}/online`) : post<LookupProgress>(`${base}/online`));
      setOnline(o);
      if (!o.running) await check();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };

  const fix = async (list: RefFinding[], ask?: string) => {
    const after = document.activeElement?.closest('.refs-finding')?.nextElementSibling?.querySelector('code')?.textContent;
    if (
      ask &&
      !(await askFirst({
        title: `${ask} ${count(list.length, 'entry', 'entries')} that nothing cites?`,
        body: suggesting ? 'Each one becomes a suggestion that an editor can accept or reject.' : 'The version before this is kept in History.',
        action: ask,
        danger: true,
      }))
    )
      return;
    setBusy(list.length > 1 ? `all-${list[0].kind}` : list[0].id);
    try {
      const r = await post<{ fixed: number; files: string[]; suggested: boolean }>(`${base}/fix`, { ids: list.map((f) => f.id), suggest: suggesting });
      toast(r.suggested ? `Suggested in ${r.files.join(', ')}` : `Changed ${r.files.join(', ')}. The version before this is in History.`, 'success');
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      await check();
      setBusy('');
      // The button that was pressed is gone, so the focus goes to the finding that was below it, or to the top.
      setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        const next = [...document.querySelectorAll<HTMLElement>('.refs-finding')].find((f) => after && f.querySelector('code')?.textContent === after);
        (next?.querySelector<HTMLElement>('button') ?? sum.current)?.focus();
      }, 0);
    }
  };

  if (error && !report) return <Failed message={error} onRetry={() => void check()} />;
  if (!report)
    return (
      <p className="muted refs-wait" role="status">
        <Spinner /> Checking the references
      </p>
    );
  if (!report.files.length && !report.findings.length)
    return (
      <Empty icon="shield" title="Nothing to check yet">
        <p>This project has no .bib file. Add a reference first.</p>
      </Empty>
    );
  const problems = report.findings.filter((f) => f.level === 'problem').length;
  const looks = report.findings.filter((f) => f.level === 'advice').length;
  return (
    <>
      <div className="refs-sum" ref={sum} tabIndex={-1}>
        <div role="status">
          <b>{problems ? `${count(problems, 'thing')} to fix` : 'No problems found'}</b>
          <span className="muted small">
            {count(report.entries, 'entry', 'entries')}, {report.cited} cited{looks ? `, ${looks} worth a look` : ''}
          </span>
        </div>
        <span className="spacer" />
        <button className="icon-btn" onClick={() => copyText(reportText(report))} aria-label="Copy as text" title="Copy as text">
          <Icon name="copy" />
        </button>
        <button className="icon-btn" onClick={() => void check()} disabled={checking} aria-label="Check again" title="Check again">
          {checking ? <Spinner /> : <Icon name="sync" />}
        </button>
      </div>
      {!__BROWSER_EDITION__ && canFix && report.entries > 0 && <Online online={online} busy={busy === 'online'} onPress={lookUp} />}
      {report.skipped.length > 0 && (
        <p className="muted small">
          The paper does not load {report.skipped.join(' or ')}, so {report.skipped.length === 1 ? 'that file is' : 'those files are'} left out here.
        </p>
      )}
      {error && <Failed message={error} onRetry={() => void check()} />}
      {grouped(report.findings).map(([kind, list]) => {
        const many = TOGETHER.map((t) => ({ ...t, list: list.filter((f) => f.fix && t.is(f)) })).find((t) => t.list.length > 1);
        return (
          <details key={kind} className="refs-group" open={kind !== 'capitals' && kind !== 'unused'}>
            <summary>
              <h3>{KINDS[kind]}</h3>
              <span className="count quiet">{list.length}</span>
            </summary>
            {many && canFix && (
              <button className="small refs-all" disabled={!!busy} onClick={() => void fix(many.list, many.ask)}>
                {busy === `all-${kind}` ? <Spinner /> : many.label(many.list.length)}
              </button>
            )}
            <ul>
              {list.slice(0, 200).map((f) => (
                <Finding key={f.id} finding={f} busy={busy === f.id} disabled={!!busy} onFix={canFix ? () => void fix([f]) : undefined} />
              ))}
            </ul>
            {list.length > 200 && <p className="muted small">And {list.length - 200} more. They are in the text that "Copy as text" copies.</p>}
          </details>
        );
      })}
      {!report.findings.length && (
        <Empty icon="check" title="These references are in order">
          <p>Every citation has an entry, and every entry has what its type needs.</p>
        </Empty>
      )}
    </>
  );
}

function Online({ online, busy, onPress }: { online: LookupProgress | null; busy: boolean; onPress: (stop: boolean) => void }) {
  if (online?.running)
    return (
      <div className="refs-online">
        <progress max={Math.max(1, online.total)} value={online.done} aria-label="Entries looked up" />
        <div className="refs-bar">
          <span className="small">
            Asked Crossref about {online.done} of {online.total}
          </span>
          <span className="spacer" />
          <button className="small" disabled={busy} onClick={() => onPress(true)}>
            Stop
          </button>
        </div>
      </div>
    );
  return (
    <div className="refs-online">
      <p className="small muted">
        {online?.at
          ? `Asked Crossref ${timeAgo(online.at)}. Its answers are kept for a week, so only new entries are asked about.`
          : 'Crossref knows whether a paper was retracted or corrected, and which DOI it has. The title, first author, year and DOI of each cited entry are sent there when you press the button.'}
      </p>
      {online?.error && (
        <p className="small danger-text" role="alert">
          {online.error}
        </p>
      )}
      <button disabled={busy} onClick={() => onPress(false)}>
        {busy ? <Spinner /> : <Icon name="search" size={14} />} Look these up online
      </button>
    </div>
  );
}

function Finding({ finding: f, busy, disabled, onFix }: { finding: RefFinding; busy: boolean; disabled: boolean; onFix?: () => void }) {
  const { onOpen } = useRefs();
  const place = `${f.file}, line ${f.line}`;
  return (
    <li className={`refs-finding ${f.level}`}>
      <Icon name={ICON[f.level]} size={16} title={SAYS[f.level]} />
      <div>
        <div className="refs-who">
          <code>{f.key}</code>
          {onOpen ? (
            <button className="link small" onClick={() => onOpen(f.file, f.line)} aria-label={`Go to ${place}`}>
              {place}
            </button>
          ) : (
            <span className="muted small">{place}</span>
          )}
        </div>
        {f.title && <div className="muted small">{f.title}</div>}
        <p>
          {f.text}{' '}
          {f.doi && (
            <a href={`https://doi.org/${f.doi.split('/').map(encodeURIComponent).join('/')}`} target="_blank" rel="noreferrer">
              doi.org/{f.doi}
            </a>
          )}
        </p>
        {f.fix && onFix && (
          <button className="small" disabled={disabled} onClick={onFix}>
            {busy ? <Spinner /> : f.fix}
          </button>
        )}
      </div>
    </li>
  );
}
