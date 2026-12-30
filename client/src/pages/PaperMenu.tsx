import type { DeskPaper } from '../../../shared/desk';
import { api, del, post } from '../api';
import { askFirst, askText, Icon, Menu, toast, toastError } from '../components/ui';

export async function askTags(title: string, tags: string[], action = 'Save'): Promise<string[] | null> {
  const text = await askText({
    title,
    body: 'Separate tags with commas. Only you see them.',
    label: 'Tags',
    value: tags.join(', '),
    placeholder: 'thesis, 2027, with Ana',
    action,
  });
  return text === null ? null : text.split(',');
}

export const archive = (p: DeskPaper, archived: boolean) => api('PUT', `/api/projects/${p.id}/archive`, { archived });
export const trash = (p: DeskPaper, trashed: boolean) => post(`/api/projects/${p.id}/trash`, { trashed });
export const setTags = (p: DeskPaper, tags: string[]) => api('PUT', `/api/projects/${p.id}/tags`, { tags });

/** Does something, says so with a way back if there is one, and has the list read again. */
export async function act(reload: () => void, fn: () => Promise<unknown>, msg?: string, undo?: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    if (msg) toast(msg, 'success', undo ? 7000 : 3500, undo && { label: 'Undo', run: () => void act(reload, undo) });
  } catch (e) {
    toastError(e);
  }
  reload();
}

export const FOREVER = `The files and history cannot be brought back.${__BROWSER_EDITION__ ? '' : ' A linked GitHub repository is not touched.'}`;

export function PaperMenu({ p, reload }: { p: DeskPaper; reload: () => void }) {
  const go = (fn: () => Promise<unknown>, msg?: string, undo?: () => Promise<unknown>) => void act(reload, fn, msg, undo);
  return (
    <Menu
      align="right"
      trigger={(open, isOpen) => (
        <button className={`icon-btn ${isOpen ? 'on' : ''}`} onClick={open} aria-label={`Actions for ${p.name}`} aria-haspopup="menu" aria-expanded={isOpen}>
          <Icon name="more" />
        </button>
      )}
    >
      {(close) =>
        p.trashed ? (
          <>
            <button onClick={() => (close(), go(() => trash(p, false), 'Restored'))}>
              <Icon name="restore" /> Restore
            </button>
            {p.role === 'owner' && (
              <button
                className="danger"
                onClick={async () => {
                  close();
                  if (await askFirst({ title: `Delete ${p.name} forever?`, body: FOREVER, action: 'Delete forever', danger: true }))
                    go(() => del(`/api/projects/${p.id}`), 'Deleted');
                }}
              >
                <Icon name="trash" /> Delete forever
              </button>
            )}
          </>
        ) : (
          <>
            <button
              onClick={async () => {
                close();
                const tags = await askTags(`Tags for ${p.name}`, p.tags);
                if (tags) go(() => setTags(p, tags));
              }}
            >
              <Icon name="tag" /> Tags
            </button>
            <button
              onClick={() => (
                close(),
                p.archived
                  ? go(() => archive(p, false), 'Back in your projects')
                  : go(
                      () => archive(p, true),
                      'Archived for you',
                      () => archive(p, false),
                    )
              )}
            >
              <Icon name={p.archived ? 'restore' : 'box'} /> {p.archived ? 'Take out of the archive' : 'Archive'}
            </button>
            {(p.role === 'owner' || p.role === 'editor') && (
              <button
                onClick={async () => {
                  close();
                  const name = (await askText({ title: 'Rename the project', label: 'Name', value: p.name, action: 'Rename' }))?.trim();
                  if (name && name !== p.name) go(() => api('PATCH', `/api/projects/${p.id}`, { name }));
                }}
              >
                <Icon name="edit" /> Rename
              </button>
            )}
            <button onClick={() => (close(), go(() => post(`/api/projects/${p.id}/copy`, { name: `${p.name} (copy)` }), 'Copy made'))}>
              <Icon name="copy" /> Make a copy
            </button>
            <a href={`/api/projects/${p.id}/download.zip`} onClick={close}>
              <Icon name="download" /> Download source (.zip)
            </a>
            <hr />
            {p.role === 'owner' ? (
              <button
                className="danger"
                onClick={() => (
                  close(),
                  go(
                    () => trash(p, true),
                    'Moved to the trash',
                    () => trash(p, false),
                  )
                )}
              >
                <Icon name="trash" /> Move to trash
              </button>
            ) : (
              <button
                className="danger"
                onClick={async () => {
                  close();
                  if (await askFirst({ title: `Leave ${p.name}?`, body: 'The owner can invite you again.', action: 'Leave', danger: true }))
                    go(() => trash(p, true));
                }}
              >
                <Icon name="logout" /> Leave
              </button>
            )}
          </>
        )
      }
    </Menu>
  );
}
