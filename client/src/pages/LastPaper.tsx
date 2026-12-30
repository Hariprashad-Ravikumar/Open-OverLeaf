import type { DeskPaper } from '../../../shared/desk';
import { timeAgo } from '../api';
import { Icon } from '../components/ui';
import { Link } from '../router';
import { compileSays, length, nameList, waits, withWhom } from './desk';
import { Sheet } from './Sheet';

/** The paper someone was last in: enough to know where it stands, and the way back into it. */
export function LastPaper({ p }: { p: DeskPaper }) {
  const writes = p.role === 'owner' || p.role === 'editor';
  const compiled = compileSays(p);
  const size = length(p);
  // Those who are in it now stand in the line above.
  const others = p.people.length >= p.others && p.people.every((x) => p.here.some((h) => h.id === x.id)) ? '' : withWhom(p);
  const open = waits(p);
  return (
    <section className="last-paper" aria-label="The project you were last in">
      <Sheet p={p} now />
      <div className="last-text">
        <p className="last-when">
          {p.visitedAt ? `Last opened ${timeAgo(p.visitedAt)}` : `Last edited ${timeAgo(p.updatedAt)}`}
          {p.here.length > 0 && (
            <span className="last-here">
              {nameList(
                p.here.map((x) => x.name),
                p.here.length,
              )}{' '}
              {p.here.length === 1 ? 'is' : 'are'} in it now
            </span>
          )}
        </p>
        <h2>
          <Link to={`/project/${p.id}`} title={p.name}>
            {p.name}
          </Link>
        </h2>
        <ul className="last-facts">
          {size && <li>{size}</li>}
          {others && <li>{others}</li>}
          <li>
            {compiled.bad && <Icon name="alert" size={14} />}
            <span className={compiled.bad ? 'danger-text' : ''}>{compiled.text}</span>
            {open && (
              <>
                {', '}
                <Link to={`/project/${p.id}?mode=read`}>{open}</Link>
              </>
            )}
          </li>
        </ul>
        <div className="last-go">
          {writes && (
            <Link to={`/project/${p.id}`} className="button primary">
              Carry on writing
            </Link>
          )}
          <Link to={`/project/${p.id}?mode=read`} className="button">
            Read
          </Link>
        </div>
      </div>
    </section>
  );
}
