import { Icon } from '../components/ui';
import type { Dropped } from '../move/drop';
import { MoveDrop, MoveSteps } from '../move/MoveIn';

/** One way to begin. The first page lists them, and the New menu has them too. */
export interface Start {
  icon: string;
  name: string;
  note: string;
  run: () => void;
}

/** The desk before there is a paper on it. */
export function FirstDesk({ starts, onDrop }: { starts: Start[]; onDrop: (d: Dropped) => void }) {
  return (
    <div className="first-desk">
      <div className="first-head">
        <h1>Put your first paper on the desk</h1>
        {__BROWSER_EDITION__ && <p>Your projects are kept in this browser, on this device, and nowhere else.</p>}
      </div>
      <section className="first-move" aria-labelledby="first-move">
        <h2 id="first-move">Move from Overleaf</h2>
        <MoveSteps />
        <MoveDrop onTake={onDrop} />
        <p className="muted small">
          A download holds your files. Comments, tracked changes and history stay in Overleaf, so keep your account until you no longer need them.
        </p>
      </section>
      <section className="starts" aria-labelledby="first-else">
        <h2 id="first-else">Or start here</h2>
        <ul>
          {starts.map((s) => (
            <li key={s.name}>
              <button onClick={s.run}>
                <Icon name={s.icon} size={18} />
                <span>
                  <b>{s.name}</b>
                  <span className="muted">{s.note}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
