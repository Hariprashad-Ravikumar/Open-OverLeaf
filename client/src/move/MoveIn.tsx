import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, checkSize, post } from '../api';
import type { CompileResult } from '../api';
import { Icon, Modal, Spinner } from '../components/ui';
import { drawPicture } from '../firstpage';
import { useFile } from '../live';
import { Link } from '../router';
import type { Source } from '../../../shared/zip';
import { chosen, filesOf, type Dropped } from './drop';
import { MoveRun, type MoveItem } from './run';

/** Sends one project. The older request object is the only one that tells how much has gone out. */
async function send(name: string, zip: Source, progress: (part: number) => void): Promise<{ id: string }> {
  const url = `/api/projects/import-zip?name=${encodeURIComponent(name)}`;
  checkSize(url, zip.size);
  const body = zip.blob ?? new Blob([(await zip.read(0, zip.size)) as BlobPart]);
  // In the edition without a server only fetch is answered, inside the page.
  if (__BROWSER_EDITION__ || typeof XMLHttpRequest === 'undefined') return api('POST', url, body, { raw: true });
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    x.setRequestHeader('X-Open-Overleaf', '1');
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && progress(e.loaded / e.total);
    x.onerror = () => reject(new Error('The connection was lost. Check it and try again.'));
    x.onload = () => {
      let answer: { id?: string; error?: string } = {};
      try {
        answer = JSON.parse(x.responseText);
      } catch {
        /* a proxy in between can answer with a page of its own */
      }
      if (x.status < 300 && answer.id) resolve({ id: answer.id });
      else if (answer.error) reject(new Error(answer.error));
      else
        reject(new Error(x.status === 413 ? 'A proxy in front of this server does not take files this large.' : `That did not work (${x.status}). Try again.`));
    };
    x.send(body);
  });
}

/** One for the whole app, so that it goes on while someone looks at a project. */
export const moving = new MoveRun({
  send,
  arrived: async (print) => (await post<{ id: string; name: string }[]>('/api/projects/arrived', { prints: [print] }))[0] ?? null,
  compile: (id) => post<CompileResult>(`/api/projects/${id}/compile`, {}),
  picture: async (id) => ((await drawPicture(id)) ? `/api/projects/${id}/thumb?t=${Date.now()}` : null),
});

export function useMoving(): MoveRun {
  useSyncExternalStore(moving.watch, () => moving.version);
  return moving;
}

/** Calls back whenever a project has arrived, for the list behind the window. */
export function useArrivals(fn: () => void) {
  useEffect(() => {
    let here = moving.sum().here;
    return moving.watch(() => {
      const now = moving.sum().here;
      if (now > here) fn();
      here = now;
    });
  }, []);
}

if (typeof window !== 'undefined')
  window.addEventListener('beforeunload', (e) => {
    // Projects that have not arrived would be lost. The PDFs can be made later.
    if (moving.arriving) e.preventDefault();
  });

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Where things stand, in a sentence. */
export function progressOf(m: MoveRun): string {
  if (m.looking) return 'Reading the file';
  const s = m.sum();
  if (!s.all) return '';
  if (m.arriving) return `Bringing over ${s.here + s.skipped + s.failed + 1} of ${n(s.all, 'project')}`;
  const left = m.items.filter((i) => i.state === 'queued' || i.state === 'compiling').length;
  const here = `${n(s.here, 'project is', 'projects are')} here.`;
  if (left) return `${here} Making ${n(left, 'more PDF')}.`;
  const before = m.before.length;
  const twice = s.skipped - before;
  return [
    s.here ? here : '',
    before ? `${n(before, 'project was', 'projects were')} here already and ${before === 1 ? 'was' : 'were'} left out.` : '',
    s.made ? `${n(s.made, 'PDF')} made.` : '',
    s.look ? `${n(s.look, 'project needs', 'projects need')} a look.` : '',
    twice ? `${twice} came twice and ${twice === 1 ? 'was' : 'were'} left out.` : '',
    s.failed ? `${s.failed} could not be brought over.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

const STATE: Record<MoveItem['state'], string> = {
  waiting: 'Waiting',
  sending: 'Bringing it over',
  queued: 'Here. The PDF comes next.',
  compiling: 'Here. Making the PDF.',
  done: '',
  skipped: 'The same project is already here',
  failed: '',
};

/** The first page, which appears as soon as there is a PDF of it. */
function Page({ item, mark }: { item: MoveItem; mark?: string }) {
  const src = useFile(item.picture ?? null);
  return (
    <span className="move-page" aria-hidden>
      {src ? <img src={src} alt="" /> : mark ? null : item.state === 'waiting' ? null : <Spinner size={15} />}
      {mark && (
        <i className="move-mark">
          <Icon name={mark} size={12} />
        </i>
      )}
    </span>
  );
}

/** The button goes away once it is pressed, so its row keeps the focus. */
const toRow = (e: React.MouseEvent) => e.currentTarget.closest('li')?.focus();

function Row({ item, run }: { item: MoveItem; run: MoveRun }) {
  const v = item.verdict;
  const look = item.state === 'failed' ? 'bad' : item.state === 'done' ? (v?.kind ?? 'ok') : item.state;
  const icon = ({ ok: 'check', partly: 'info', bad: 'alert', skipped: 'copy' } as Record<string, string>)[look];
  return (
    <li className={`move-row ${look}`} tabIndex={-1}>
      <Page item={item} mark={icon} />
      <div className="move-what">
        {item.id ? (
          <Link to={`/project/${item.id}`} className="move-name">
            {item.name}
          </Link>
        ) : (
          <span className="move-name">{item.name}</span>
        )}
        <span className="move-say">
          {v?.text ?? item.why ?? (item.before && item.before !== item.name ? `Here already, as ${item.before}` : STATE[item.state])}
          {item.state === 'sending' && item.sent > 0 && !__BROWSER_EDITION__ && `, ${Math.round(item.sent * 100)}%`}
        </span>
        {v?.todo && <span className="move-todo">{v.todo}</span>}
      </div>
      {item.state === 'skipped' && item.before !== undefined && (
        <button className="small" onClick={(e) => (toRow(e), run.bringAgain([item]))} aria-label={`Bring it again: ${item.name}`}>
          Bring it again
        </button>
      )}
      {run.canRetry(item) && (
        <button className="small" onClick={(e) => (toRow(e), run.retry(item))} aria-label={`Try again: ${item.name}`}>
          Try again
        </button>
      )}
      {item.id && (
        <Link to={`/project/${item.id}`} className="move-open" title={`Open ${item.name}`}>
          Open
        </Link>
      )}
    </li>
  );
}

export function MoveSteps() {
  return (
    <ol className="move-steps">
      <li>
        <b>Select your projects</b>
        <span>On Overleaf's project page, tick the box above the list. That selects all of them.</span>
      </li>
      <li>
        <b>Download them</b>
        <span>Press the download button that appears above the list. You get one .zip with every project in it.</span>
      </li>
      <li>
        <b>Drop that file here</b>
        <span>Leave it zipped. Single projects and folders of zips work too.</span>
      </li>
    </ol>
  );
}

/** Where the file goes: dropped, or picked. */
export function MoveDrop({ onTake, slim }: { onTake: (d: Dropped) => void; slim?: boolean }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      className={`move-drop ${over ? 'over' : ''} ${slim ? 'slim' : ''}`}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        // The page hears about it too, and sees that it is taken.
        e.preventDefault();
        setOver(false);
        void filesOf(e.dataTransfer).then(onTake);
      }}
    >
      {!slim && <Icon name="upload" size={24} />}
      <span>{slim ? 'Drop more here, or' : 'Drop the .zip here, or'}</span>
      <button className={slim ? 'small' : 'primary'} onClick={() => input.current?.click()}>
        Choose a file
      </button>
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip"
        multiple
        hidden
        aria-label="Zip files with your projects"
        onChange={(e) => {
          if (e.target.files?.length) onTake(chosen([...e.target.files]));
          e.target.value = '';
        }}
      />
    </div>
  );
}

/** Everything someone has on Overleaf, in one drop. */
export function MoveIn({ start, onClose }: { start?: Dropped | null; onClose: () => void }) {
  const run = useMoving();
  const take = (d: Dropped) => void run.add(d.files, d.refused);
  const started = useRef(false);
  useEffect(() => {
    if (start && !started.current) take(start);
    started.current = true;
  }, []);
  const some = run.items.length > 0 || run.looking;
  const s = run.sum();
  const done = s.here + s.skipped + s.failed;
  const waiting = run.items.some((i) => i.state === 'waiting');
  const close = () => {
    if (!run.busy) run.clear();
    onClose();
  };
  return (
    <Modal
      title="Move from Overleaf"
      onClose={close}
      wide
      className="move-in"
      footer={
        some && (
          <>
            {waiting && <button onClick={() => run.callOff()}>Stop after this one</button>}
            <button className="primary" onClick={close}>
              {run.busy ? 'Go on in the background' : 'Done'}
            </button>
          </>
        )
      }
    >
      {!some && <MoveSteps />}
      {some && (
        <div className="move-sum">
          <p role="status">{progressOf(run)}</p>
          {!run.arriving && run.before.length > 1 && (
            <p className="small">
              The same files came over before, and may have been changed here since.{' '}
              <button className="link small" onClick={() => run.bringAgain(run.before)}>
                Bring all {run.before.length} again as new projects
              </button>
            </p>
          )}
          {run.busy && (
            <div className="move-bar" role="progressbar" aria-label="Projects brought over" aria-valuemin={0} aria-valuemax={s.all} aria-valuenow={done}>
              <i style={{ width: `${s.all ? ((done + (run.items.find((i) => i.state === 'sending')?.sent ?? 0)) / s.all) * 100 : 0}%` }} />
            </div>
          )}
        </div>
      )}
      {run.items.length > 0 && (
        <ul className="move-list" aria-label="Projects">
          {run.items.map((i) => (
            <Row key={i.key} item={i} run={run} />
          ))}
        </ul>
      )}
      <MoveDrop onTake={take} slim={some} />
      <p className="muted small move-note">
        A download holds your files. Comments, tracked changes and history stay in Overleaf, so keep your account until you no longer need them.
      </p>
    </Modal>
  );
}

/** A line on the projects page while the window is closed and projects still arrive. */
export function MoveStrip({ onOpen }: { onOpen: () => void }) {
  const run = useMoving();
  if (!run.items.length && !run.looking) return null;
  return (
    <div className="banner info move-strip">
      {run.busy ? <Spinner /> : <Icon name="check" />} <span>{progressOf(run)}</span>
      <button className="small" onClick={onOpen}>
        Show the list
      </button>
      {!run.busy && (
        <button className="icon-btn" onClick={() => run.clear()} aria-label="Dismiss" title="Dismiss">
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
}
