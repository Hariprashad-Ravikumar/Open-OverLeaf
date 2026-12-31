import { useId, useRef, useState } from 'react';
import { api, type FolderInfo, type ProjectInfo } from '../api';
import { Icon, Spinner, toastError, unlessBusy } from '../components/ui';
import { folders } from '../live';
import { nameTrouble } from '../../../shared/paperfiles';

const SOLO = __BROWSER_EDITION__;
type Answer = FolderInfo & { files?: number; taken?: boolean };

const put = (project: ProjectInfo, body: object) => api<Answer>('PUT', `/api/projects/${project.id}/folder-sync`, body);

/** The part of the desktop app that shows the system's own window for folders. */
const desktop = () => (window as { desktop?: { chooseFolder?: () => Promise<string | null> } }).desktop?.chooseFolder;

/** On a server the folder is the owner's to choose. In the browser edition everybody has a folder of their own, if they can edit. */
const chooses = (project: ProjectInfo) => (SOLO ? project.role !== 'viewer' : project.role === 'owner');
/** Otherwise it is one of those in the server's sync folder. */
const ownChoice = (folder: string) => SOLO || /^([/\\]|[a-z]:)/i.test(folder);

const COUNT = (n: number) => (n === 1 ? 'There is 1 file' : `There are ${n} files`);

/** Keeping the project in step with a folder on a disk. */
export function FolderSync({ project, onSaved }: { project: ProjectInfo; onSaved: () => void }) {
  const info = project.folderSync;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [path, setPath] = useState('');
  /** Files that are in the folder already. It waits for a yes then. */
  const [files, setFiles] = useState(0);
  /** Another copy of this shared project has the folder. That waits for a yes too. */
  const [taken, setTaken] = useState(false);
  const field = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const owner = chooses(project);

  const run = async (work: () => Promise<Answer | null>) => {
    setBusy(true);
    setError('');
    try {
      const r = await work();
      setFiles(r?.files ?? 0);
      setTaken(!!r?.taken);
      if (r && !r.files && !r.taken) {
        onSaved();
        // The buttons that were pressed are gone.
        heading.current?.focus();
      }
    } catch (e) {
      setFiles(0);
      setTaken(false);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const use = (sure: boolean, at = path) => run(() => put(project, { on: true, sure, ...(SOLO ? { take: sure && taken } : { path: at }) }));
  const choose = () =>
    run(async () => {
      if (SOLO) return (await folders.choose!()) ? put(project, { on: true }) : null;
      const at = await desktop()!();
      if (!at) return null;
      setPath(at);
      return put(project, { on: true, path: at });
    });

  const local = info.folder ? ownChoice(info.folder) : SOLO || info.anywhere;
  const title = (
    <h3 ref={heading} tabIndex={-1}>
      {local ? 'A folder on this computer' : 'A folder on the server'}
    </h3>
  );
  if (!info.available && !info.folder)
    return (
      <>
        {title}
        <p className="muted small">
          {SOLO ? (
            'This browser cannot open a folder. Chrome, Edge and Opera on a computer can.'
          ) : (
            <>
              Off on this server. The admin can turn it on by pointing <code>OPEN_OVERLEAF_SYNC_DIR</code> at a folder, for example one inside Dropbox.
            </>
          )}
        </p>
      </>
    );
  const why = (
    <p className="muted small">
      {local
        ? 'Keeps this project in step with a folder on this computer, both ways. Work on the same files in VS Code, Vim or any other editor, or choose a folder that Dropbox syncs.'
        : "Keeps this project in step with a folder on the server's disk, both ways. If Dropbox, Nextcloud, Syncthing or iCloud syncs that folder, the project is on all your computers."}{' '}
      When both sides change the same lines, both versions of the file stay.{SOLO && ' It syncs while this page is in front.'}
      {project.sharing && ' Each of you needs a folder of your own for that.'}
    </p>
  );
  /** Always said while others are in the project, and afterwards as long as a file is held back. */
  const held = info.apart ?? [];
  const outside = info.outside ?? [];
  const some = (l: string[]) => (l.length > 5 ? `${l.slice(0, 5).join(', ')} and ${l.length - 5} more` : l.join(', '));
  /** Files of a paper that would go along if they were called something else. */
  const badlyNamed = [...held, ...outside].flatMap((f) => nameTrouble(f) ?? []).length;
  const named = [...held, ...outside].find((f) => nameTrouble(f));
  const kinds = (project.sharing || project.members.length > 1 || held.length > 0 || outside.length > 0) && (
    <>
      <p className="muted small">
        Others can write in a shared project, and programs run some files by themselves. So only the files of a paper go to the folder: text, styles,
        references, figures, fonts, and data as .txt, .csv, .tsv or .dat. Scripts, settings and hidden files stay where they are, on both sides, also after the
        sharing ends.
      </p>
      {held.length > 0 && (
        <p className="muted small">
          Not in the folder as they are here: <code>{some(held)}</code>. If you want one there, read it and save it in the folder yourself.
        </p>
      )}
      {outside.length > 0 && (
        <p className="muted small">
          In the folder and not here: <code>{some(outside)}</code>.
        </p>
      )}
      {named && (
        <p className="muted small">
          <code>{named}</code> stays where it is because {nameTrouble(named)}. With another name it goes along
          {badlyNamed > 1 && `, and the same goes for ${badlyNamed - 1} more`}.
        </p>
      )}
    </>
  );
  const wrong = (
    <p id={`${field}-error`} className={error ? 'field-error' : 'visually-hidden'} role="alert">
      {error}
    </p>
  );
  const whole = info.shared && (
    <label className="check">
      <input type="checkbox" checked={!!info.folder} disabled={!owner} onChange={(e) => put(project, { on: e.target.checked }).then(onSaved, toastError)} />{' '}
      {info.anywhere ? "Sync this project with a new folder in the server's sync folder" : 'Sync this project with a folder'}
    </label>
  );

  if (info.folder && info.state === 'off')
    return (
      <>
        {title}
        <div className="member-row">
          <span className="member-name folder-name">
            Not in step with <code>{info.folder}</code>
          </span>
          {owner && (
            <button className="small" {...unlessBusy(busy, () => void run(() => put(project, { on: false })))}>
              {info.anywhere ? 'Choose another folder' : 'Stop syncing'}
            </button>
          )}
        </div>
        <Trouble project={project} />
        <p className="muted small">
          Both sides keep their files.{' '}
          {local ? (
            <>
              To go on, start the server for this computer alone, in single-user mode on 127.0.0.1 and without <code>OPEN_OVERLEAF_HOSTS</code>.
            </>
          ) : (
            <>
              To go on, start the server with <code>OPEN_OVERLEAF_SYNC_DIR</code> as before.
            </>
          )}
        </p>
        {wrong}
      </>
    );
  if (info.folder)
    return (
      <>
        {title}
        {why}
        {kinds}
        {info.shared && !local && !info.anywhere ? (
          <>
            {whole}
            <p className="muted small">
              It is <code>{info.folder}</code> in the server's sync folder.
            </p>
            <Trouble project={project} />
          </>
        ) : (
          <>
            <div className="member-row">
              <span className="member-name folder-name">
                {info.state === 'ok' ? 'In step with' : 'Syncs with'} <code>{info.folder}</code>
              </span>
              {owner && (
                <button className="small" {...unlessBusy(busy, () => void run(() => put(project, { on: false })))}>
                  Stop syncing
                </button>
              )}
            </div>
            <Trouble project={project} />
          </>
        )}
        {wrong}
      </>
    );
  /** Where no window shows the folders, someone types the path, and what is wrong with it stands beside it. */
  const typed = info.anywhere && owner && !files && !taken && !SOLO && !desktop();
  return (
    <>
      {title}
      {why}
      {kinds}
      {whole}
      {info.anywhere && owner && taken ? (
        <div className="note" role="group" aria-label="Another copy of this project uses the folder">
          <p>
            Another copy of this shared project is in step with this folder, in another browser or on another computer. If both wrote to it, words would come
            twice. Choose another folder, or use it here, and the other copy stops. Where a file differs, you get both versions.
          </p>
          <div className="row">
            <button className="small" autoFocus onClick={() => (setTaken(false), setFiles(0))}>
              Choose another
            </button>
            <button className="small" {...unlessBusy(busy, () => void use(true))}>
              Use it here
            </button>
            {busy && <Spinner />}
          </div>
        </div>
      ) : info.anywhere && owner && files > 0 ? (
        <div className="note" role="group" aria-label="The folder has files in it">
          <p>
            {COUNT(files)} in this folder already. {files === 1 ? 'It becomes' : 'They become'} part of the project. Where a file is on both sides and differs,
            you get both versions, and nothing is written over.
          </p>
          <div className="row">
            <button className="primary small" autoFocus {...unlessBusy(busy, () => void use(true))}>
              Use this folder
            </button>
            <button className="small" onClick={() => setFiles(0)}>
              Choose another
            </button>
            {busy && <Spinner />}
          </div>
        </div>
      ) : info.anywhere && owner ? (
        !typed ? (
          <button {...unlessBusy(busy, () => void choose())}>{busy && <Spinner />} Choose a folder</button>
        ) : (
          <form
            className="folder-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void use(false);
            }}
          >
            <label>
              Path of the folder
              <input
                value={path}
                onChange={(e) => (setPath(e.target.value), setError(''))}
                placeholder="~/Dropbox/Paper"
                spellCheck={false}
                autoCapitalize="off"
                aria-invalid={!!error || undefined}
                aria-describedby={`${field}-error`}
              />
            </label>
            {wrong}
            <div className="row end">
              <button type="submit" disabled={!path.trim()} aria-disabled={busy || undefined}>
                {busy && <Spinner />} Use this folder
              </button>
            </div>
          </form>
        )
      ) : (
        info.anywhere && (
          <p className="muted small">
            {SOLO
              ? "With a link to read you can't keep the project in step with a folder. You can download it as a .zip."
              : 'Only the owner can choose a folder.'}
          </p>
        )
      )}
      {!typed && wrong}
    </>
  );
}

/** What stands between the project and its folder, with the way on. Null when they are in step. */
function Trouble({ project, inBar, onLook }: { project: ProjectInfo; inBar?: boolean; onLook?: () => void }) {
  const { state, why, folder } = project.folderSync;
  const [busy, setBusy] = useState(false);
  if (!folder || !state || state === 'ok' || (inBar && !chooses(project))) return null;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work().catch(toastError);
    setBusy(false);
  };
  const [text, label, go] =
    state === 'asks'
      ? ['The folder is not connected.', 'Reconnect', () => act(() => folders.allow!(project.id))]
      : state === 'taken'
        ? [
            'Another copy of this shared project is in step with the folder now, so this one stopped. If both wrote to it, words would come twice.',
            inBar ? 'Show the folder' : 'Use it here instead',
            inBar ? onLook : () => act(() => put(project, { on: true, again: true })),
          ]
        : state === 'merge'
          ? [
              // The editor has a line of its own for the merge, with a button.
              inBar
                ? 'Nothing goes to the folder or comes from it until the merge is over.'
                : 'A git merge is open in this project. Until you finish or cancel it, nothing goes to the folder or comes from it.',
              false,
              undefined,
            ]
          : state === 'empty'
            ? [
                "The project's files are gone from the synced folder, so nothing was changed here. If it is the right folder, they can be written there again, beside what is there now.",
                'Write the files again',
                () => act(() => put(project, { on: true, again: true })),
              ]
            : state === 'off'
              ? [inBar ? 'This project is not in step with its folder any more.' : why, inBar && 'Show the folder', onLook]
              : [
                  state === 'gone' ? 'The synced folder is not there. When it is back, the sync goes on.' : `Folder sync: ${why}`,
                  inBar && 'Show the folder',
                  onLook,
                ];
  return (
    <div className={`banner ${state === 'asks' ? 'info' : 'warn'} ${inBar ? '' : 'inline'}`} role="status">
      <Icon name={state === 'asks' ? 'folder' : 'alert'} /> <span>{text}</span>
      {label && go && (
        <button className="small" {...unlessBusy(busy, () => void go())}>
          {label}
        </button>
      )}
    </div>
  );
}

/** The same over the editor, because someone who works in two programs has to know when they part. */
export const FolderBar = (p: { project: ProjectInfo; onLook: () => void }) => <Trouble inBar {...p} />;
