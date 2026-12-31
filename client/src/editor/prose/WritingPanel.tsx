import { useMemo, useRef, useState } from 'react';
import { Icon, Spinner } from '../../components/ui';
import { useKeptFocus } from '../../components/focus';
import type { CodeEditorHandle } from '../CodeEditor';
import { usePersisted } from '../hooks';
import { PanelHead } from '../PanelHead';
import type { Area } from '../../../../shared/writing';
import { areaName, readable } from './marks';
import type { ListedMark, Prose } from './useProse';

/** What has to come once. The web host of the browser edition gets the same file as our server. */
const SIZE = 'about 8 MB';
const AREAS: Area[] = ['spelling', 'grammar', 'clarity', 'consistency'];
/** The rules that are about one word, so that all of its places can be changed at once. */
const ONE_WORD = /^(Spelling|Ocean|IzeIse|Hyphen|Reference|Percent)$/;
/** A list longer than this is cut, and a button shows the rest. */
const FIRST = 60;

/** The same thing to look at, in one place or in several. */
interface Row {
  key: string;
  marks: ListedMark[];
}
function rowsOf(marks: ListedMark[], paper: boolean): Row[] {
  const rows = new Map<string, Row>();
  for (const [i, m] of marks.entries()) {
    const key = ONE_WORD.test(m.rule) ? `${paper ? m.file : ''} ${m.rule} ${m.said}` : `${i}`;
    const row = rows.get(key);
    if (row) row.marks.push(m);
    else rows.set(key, { key, marks: [m] });
  }
  return [...rows.values()];
}
/** The last words before a mark, so that the mark itself stands in the first line. */
const shorter = (s: string) => (s.length > 24 ? `… ${s.slice(-24).replace(/^\S*\s+/, '')}` : s);
const places = (n: number) => `${n} ${n === 1 ? 'place' : 'places'}`;

/** Everything that the writing checker found, in the left column. */
export function WritingPanel({ prose, file, ed, onClose }: { prose: Prose; file: string | null; ed: () => CodeEditorHandle | null; onClose: () => void }) {
  const { prefs, state, foreign, desktop } = prose;
  const [scope, setScope] = usePersisted<'file' | 'paper'>('ool.writingScope', 'file');
  const [more, setMore] = useState<ReadonlySet<Area>>(new Set());
  const list = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useKeptFocus(list, () => head.current?.querySelector<HTMLElement>('button'), '.writing-row');
  const tex = !!file && /\.(tex|ltx)$/i.test(file);
  const paper = scope === 'paper';
  const marks = useMemo(() => (paper ? prose.marks : prose.marks.filter((m) => m.file === file)), [prose.marks, paper, file]);
  const rows = useMemo(
    () =>
      AREAS.map(
        (area) =>
          [
            area,
            rowsOf(
              marks.filter((m) => m.area === area),
              paper,
            ),
          ] as const,
      ).filter(([, r]) => r.length),
    [marks, paper],
  );
  const reading = state.stage === 'loading' || state.done < 1;

  const body = () => {
    if (foreign !== null)
      return (
        <div className="writing-start">
          <p>The writing checker reads English only. {foreign ? `This paper is in ${foreign}.` : 'This paper seems to be in another language.'}</p>
          <p className="muted small">If that is wrong, set the language under Settings, This project, Spelling.</p>
        </div>
      );
    if (!prefs.on)
      return (
        <div className="writing-start">
          <p>Checks grammar, spelling and style in English. It runs {desktop ? 'on this computer' : 'in this browser'}, so your text is not sent anywhere.</p>
          {prose.model && <p>A model is set up here too. If you press “Rewrite this sentence” on a mark, that sentence goes to the model.</p>}
          <p>{desktop ? 'It comes with the app, so it needs no connection.' : `It downloads once, ${SIZE}, and works without a connection from then on.`}</p>
          <button className="primary" onClick={() => prose.setPrefs({ ...prefs, on: true })}>
            Turn on the writing checker
          </button>
        </div>
      );
    if (state.stage === 'failed')
      return (
        <div className="writing-start">
          <p role="status">{state.problem}</p>
          <button onClick={prose.retry}>Try again</button>
        </div>
      );
    if (state.stage === 'loading')
      return (
        <div className="writing-start">
          <p>
            <Spinner /> <span role="status">{desktop ? 'Starting the writing checker.' : `Getting the writing checker, ${SIZE}. It comes only once.`}</span>
            {!desktop && !!state.fetched && <span aria-hidden> {Math.round(state.fetched * 100)} percent</span>}
          </p>
        </div>
      );
    return (
      <>
        <div className="writing-scope" ref={head}>
          <div className="seg small" role="group" aria-label="What to look at">
            {(
              [
                ['file', 'This file'],
                ['paper', 'Whole paper'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} className={scope === id ? 'active' : ''} aria-pressed={scope === id} onClick={() => setScope(id)}>
                {label}
              </button>
            ))}
          </div>
          <span className="muted small">
            {reading ? (
              <>
                <Spinner size={11} /> Reading, {Math.round(state.done * 100)} percent
              </>
            ) : marks.length ? (
              `${marks.length} to look at`
            ) : (
              ''
            )}
          </span>
        </div>
        {!marks.length && !reading && (
          <div className="empty small-empty">
            <Icon name="check" size={26} />
            <p>
              {!paper && !tex ? 'Open a .tex file to have it read, or look at the whole paper.' : `Nothing to look at in ${paper ? 'the paper' : 'this file'}.`}
            </p>
          </div>
        )}
        {rows.map(([area, all]) => (
          <section key={area} aria-label={areaName[area]}>
            <h3>
              {areaName[area]} <span className="count quiet">{all.reduce((n, r) => n + r.marks.length, 0)}</span>
            </h3>
            {(more.has(area) ? all : all.slice(0, FIRST)).map((r) => (
              <RowView key={r.key} row={r} paper={paper} prose={prose} ed={ed} />
            ))}
            {!more.has(area) && all.length > FIRST && (
              <button className="small ghost" onClick={() => setMore(new Set(more).add(area))}>
                Show {all.length - FIRST} more
              </button>
            )}
          </section>
        ))}
        <Words prose={prose} />
      </>
    );
  };
  return (
    <>
      <PanelHead title="Writing" onBack={onClose}>
        {prefs.on && (
          <button className="ghost small" onClick={() => prose.setPrefs({ ...prefs, on: false })}>
            Turn off
          </button>
        )}
      </PanelHead>
      <div className="panel-body writing-list" ref={list}>
        {body()}
      </div>
    </>
  );
}

function RowView({ row, paper, prose, ed }: { row: Row; paper: boolean; prose: Prose; ed: () => CodeEditorHandle | null }) {
  const [m] = row.marks;
  const n = row.marks.length;
  const fix = m.acts?.find((a) => a.fix);
  const change = () => {
    const view = ed()?.view();
    if (!view) return;
    // From the end on, so that the places before stay where they are.
    for (const x of [...row.marks].reverse()) x.acts?.find((a) => a.fix)?.run(view);
  };
  const learn = m.area === 'spelling' && (
    <button className="small ghost" onClick={() => prose.host?.learn(m.said)}>
      Add to my words
    </button>
  );
  return (
    <div className="writing-row">
      <button className="writing-go" onClick={() => prose.go(m)}>
        <span className="writing-words">
          {shorter(m.before)}
          <mark>{m.said}</mark>
          {m.after}
        </span>
        <span className="writing-why">
          {m.message}
          {n > 1 && ` It is in ${places(n)}.`}
          {paper && ` ${m.file.split('/').pop()}`}
        </span>
      </button>
      <span className="writing-acts">
        {fix && (
          <button className="small" onClick={change} title={n > 1 ? `Changes ${places(n)}` : undefined}>
            {readable(m.fixes[0])}
            {n > 1 && `, all ${n}`}
          </button>
        )}
        {learn}
        {m.area !== 'spelling' && (
          <button className="small ghost" onClick={() => prose.putAway(m)}>
            Not a mistake
          </button>
        )}
      </span>
    </div>
  );
}

/** Someone's own words, and what they put away. */
function Words({ prose }: { prose: Prose }) {
  const { words, prefs } = prose;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const away = prefs.off?.length ?? 0;
  const save = () => {
    if (text !== null) prose.setWords([...new Set(text.split(/[\s,;]+/).filter(Boolean))].slice(0, 20_000));
    setText(null);
  };
  return (
    <section className="writing-own" aria-label="My words">
      <h3>
        <button className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          My words
        </button>{' '}
        {words.length > 0 && <span className="count quiet">{words.length}</span>}
      </h3>
      {open && (
        <>
          <textarea
            rows={5}
            aria-label="My words, one on each line"
            value={text ?? words.join('\n')}
            placeholder="One word on each line"
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            onBlur={save}
          />
          <p className="muted small">
            These are never marked. They stay {prose.desktop ? 'in this app' : 'in this browser'} and count for all of your papers. Copy the list to take it to
            another one.
          </p>
        </>
      )}
      {away > 0 && (
        <p className="muted small">
          {away === 1 ? 'One mark was' : `${away} marks were`} put away as no mistake.{' '}
          <button className="link" onClick={() => prose.setPrefs({ ...prefs, off: [] })}>
            Show {away === 1 ? 'it' : 'them'} again
          </button>
        </p>
      )}
    </section>
  );
}
