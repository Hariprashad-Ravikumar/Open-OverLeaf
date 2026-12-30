import type { DeskPaper } from '../../../shared/desk';
import { del } from '../api';
import { askFirst, Icon } from '../components/ui';
import { leaves, type Filter } from './desk';
import { act, archive, askTags, FOREVER, setTags, trash } from './PaperMenu';

const n = (count: number) => `${count} project${count === 1 ? '' : 's'}`;

/** What to do with the selected papers. It stands where the filters were. */
export function PickBar({
  picked,
  filter,
  total,
  onAll,
  onClear,
  reload,
}: {
  picked: DeskPaper[];
  filter: Filter;
  /** How many are shown. */
  total: number;
  onAll: () => void;
  onClear: () => void;
  reload: () => void;
}) {
  const each = (fn: (p: DeskPaper) => Promise<unknown>) => async () => {
    // One after another, so that a refusal names the first one that failed and the rest stay as they are.
    for (const p of picked) await fn(p);
  };
  const go = (fn: () => Promise<unknown>, msg: string, undo?: () => Promise<unknown>) => void act(() => (onClear(), reload()), fn, msg, undo);
  const mine = picked.filter((p) => p.role === 'owner');

  const toTrash = async () => {
    const others = leaves(picked);
    if (
      others &&
      !(await askFirst({
        title: others === picked.length ? `Leave ${n(others)}?` : `Move ${n(mine.length)} to the trash and leave ${others}?`,
        body: `${others === 1 ? 'One of them belongs' : `${others} of them belong`} to someone else, so you can only leave. The owner can invite you again.`,
        action: others === picked.length ? 'Leave' : 'Move and leave',
        danger: true,
      }))
    )
      return;
    go(
      each((p) => trash(p, true)),
      others === picked.length ? `You left ${n(others)}` : `${n(mine.length)} moved to the trash`,
      others ? undefined : each((p) => trash(p, false)),
    );
  };
  const addTags = async () => {
    const tags = await askTags(`Add tags to ${n(picked.length)}`, [], 'Add tags');
    if (tags?.some((t) => t.trim()))
      go(
        each((p) => setTags(p, [...p.tags, ...tags])),
        'Tags added',
        each((p) => setTags(p, p.tags)),
      );
  };
  const erase = async () => {
    if (await askFirst({ title: `Delete ${n(mine.length)} forever?`, body: FOREVER, action: 'Delete forever', danger: true }))
      go(
        async () => {
          for (const p of mine) await del(`/api/projects/${p.id}`);
        },
        `${n(mine.length)} deleted`,
      );
  };

  const zip = picked.length === 1 ? `/api/projects/${picked[0].id}/download.zip` : `/api/projects.zip?ids=${picked.map((p) => p.id).join(',')}`;
  return (
    <div className="pick-bar" role="toolbar" aria-label="Selected projects">
      <b role="status">{picked.length} selected</b>
      {filter === 'trash' ? (
        <>
          <button
            className="small"
            onClick={() =>
              go(
                each((p) => trash(p, false)),
                `${n(picked.length)} restored`,
              )
            }
          >
            <Icon name="restore" /> Restore
          </button>
          {mine.length > 0 && (
            <button className="small danger-outline" onClick={() => void erase()}>
              <Icon name="trash" /> Delete forever
            </button>
          )}
        </>
      ) : (
        <>
          <a className="button small" href={zip} title={picked.length === 1 ? undefined : 'One .zip with a .zip for each project'}>
            <Icon name="download" /> Download .zip
          </a>
          <button className="small" onClick={() => void addTags()}>
            <Icon name="tag" /> Add tags
          </button>
          {filter === 'archived' ? (
            <button
              className="small"
              onClick={() =>
                go(
                  each((p) => archive(p, false)),
                  'Back in your projects',
                )
              }
            >
              <Icon name="restore" /> Take out of the archive
            </button>
          ) : (
            <button
              className="small"
              onClick={() =>
                go(
                  each((p) => archive(p, true)),
                  `${n(picked.length)} archived for you`,
                  each((p) => archive(p, false)),
                )
              }
            >
              <Icon name="box" /> Archive
            </button>
          )}
          <button className="small danger-outline" onClick={() => void toTrash()}>
            <Icon name="trash" /> {mine.length ? 'Move to trash' : 'Leave'}
          </button>
        </>
      )}
      <div className="spacer" />
      {picked.length < total && (
        <button className="small ghost" onClick={onAll}>
          Select all {total}
        </button>
      )}
      <button className="small ghost" onClick={onClear}>
        Clear
      </button>
    </div>
  );
}
