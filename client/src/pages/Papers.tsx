import type { ReactNode } from 'react';
import type { DeskPaper } from '../../../shared/desk';
import { timeAgo } from '../api';
import { hostIcon, knownAt } from '../components/hosts';
import { Avatar, Icon } from '../components/ui';
import { Link } from '../router';
import { waits, type Selection, type Sort } from './desk';
import { PaperMenu } from './PaperMenu';
import { Sheet } from './Sheet';

interface Props {
  papers: DeskPaper[];
  layout: 'grid' | 'list';
  sort: Sort;
  onSort: (by: Sort) => void;
  selection: Selection;
  onPick: (id: string, range: boolean) => void;
  reload: () => void;
}

const Tags = ({ p }: { p: DeskPaper }) => (
  <>
    {p.tags.map((t) => (
      <span key={t} className="tag-chip">
        {t}
      </span>
    ))}
  </>
);

/** Who has it open right now. */
const Here = ({ p }: { p: DeskPaper }) =>
  p.here.length ? (
    <span className="here-now" role="img" aria-label={`${p.here.map((x) => x.name).join(', ')} ${p.here.length === 1 ? 'has' : 'have'} it open`}>
      {p.here.slice(0, 3).map((x) => (
        <Avatar key={x.id} name={x.name} color={x.color} size={20} title={`${x.name} has it open`} />
      ))}
      {p.here.length > 3 && <span>+{p.here.length - 3}</span>}
    </span>
  ) : null;

/** What needs a look, in a few letters. The whole sentence is in the title. */
function Flags({ p }: { p: DeskPaper }) {
  const open = p.suggestions + p.remarks;
  const errors = p.compile && p.compile.state !== 'success';
  return (
    <>
      {errors && (
        <span className="paper-flag bad" title="From the last compile">
          {p.compile!.errors ? `${p.compile!.errors} error${p.compile!.errors === 1 ? '' : 's'}` : 'No PDF'}
        </span>
      )}
      {open > 0 && (
        <span className="paper-flag" title={waits(p)}>
          {open} {open === 1 ? 'note' : 'notes'}
        </span>
      )}
      {p.remote && (
        <span className="synced" title={`Synced with ${p.remote}`}>
          <Icon name={hostIcon(knownAt(p.remote))} size={13} title={`Synced with ${knownAt(p.remote)?.name ?? 'a git repository'}`} />
        </span>
      )}
    </>
  );
}

export function Papers(props: Props) {
  return props.layout === 'grid' ? <Pages {...props} /> : <Rows {...props} />;
}

function Check({ p, selection, onPick }: { p: DeskPaper } & Pick<Props, 'selection' | 'onPick'>) {
  return (
    <input
      type="checkbox"
      className="pick"
      aria-label={`Select ${p.name}`}
      checked={selection.ids.has(p.id)}
      onChange={(e) => onPick(p.id, (e.nativeEvent as MouseEvent).shiftKey)}
    />
  );
}

function Pages({ papers, selection, onPick, reload }: Props) {
  return (
    <ul className={`paper-pages ${selection.ids.size ? 'picking' : ''}`}>
      {papers.map((p) => (
        <li key={p.id} className={`project-card ${selection.ids.has(p.id) ? 'picked' : ''}`}>
          <div className="paper-top">
            <Sheet p={p} />
            <Check p={p} selection={selection} onPick={onPick} />
            <Here p={p} />
          </div>
          <div className="paper-under">
            <Link to={`/project/${p.id}`} className="project-name" title={p.name}>
              {p.name}
            </Link>
            <PaperMenu p={p} reload={reload} />
            <p className="project-meta">
              {[p.role === 'owner' ? '' : p.owner, timeAgo(p.updatedAt), p.pages ? `${p.pages} page${p.pages === 1 ? '' : 's'}` : '']
                .filter(Boolean)
                .join(', ')}
              <Flags p={p} />
            </p>
            {p.tags.length > 0 && (
              <p className="project-tags">
                <Tags p={p} />
              </p>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Rows({ papers, sort, onSort, selection, onPick, reload }: Props) {
  const head = (by: Sort, label: ReactNode, cls = '') => (
    <th className={cls} aria-sort={sort === by ? (by === 'name' ? 'ascending' : 'descending') : undefined}>
      <button className="ghost" onClick={() => onSort(by)}>
        {label}
        {sort === by && <Icon name={by === 'name' ? 'arrowUp' : 'arrowDown'} size={12} />}
      </button>
    </th>
  );
  return (
    <table className={`paper-rows ${selection.ids.size ? 'picking' : ''}`}>
      <thead>
        <tr>
          <th className="pick-cell">
            <span className="visually-hidden">Select</span>
          </th>
          {head('name', 'Title')}
          <th className="col-owner">Owner</th>
          <th className="col-here">Here now</th>
          {head('words', 'Words', 'col-words')}
          {head('edited', 'Last edited', 'col-when')}
          <th>
            <span className="visually-hidden">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {papers.map((p) => (
          <tr key={p.id} className={`project-row ${selection.ids.has(p.id) ? 'picked' : ''}`}>
            <td className="pick-cell">
              <Check p={p} selection={selection} onPick={onPick} />
            </td>
            <td className="col-title">
              <div>
                <Link to={`/project/${p.id}`} className="project-name" title={p.name}>
                  {p.name}
                </Link>
                <Tags p={p} />
                <Flags p={p} />
              </div>
            </td>
            <td className="col-owner">{p.role === 'owner' ? 'You' : p.owner}</td>
            <td className="col-here">
              <Here p={p} />
            </td>
            <td className="col-words">{p.words?.toLocaleString('en-US')}</td>
            <td className="col-when">{timeAgo(p.updatedAt)}</td>
            <td className="row-actions">
              <PaperMenu p={p} reload={reload} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
