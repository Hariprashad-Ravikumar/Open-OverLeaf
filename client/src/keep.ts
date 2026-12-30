import { ApiError, get, type User } from './api';
import { askFirst } from './components/ui';
import { live } from './live';
import { memoryStore, openStore, type Store } from './local/store';
import { Texts, type TextServer } from './texts';

const server: TextServer = {
  find: (projectId, path, doc) => get(`/api/projects/${projectId}/doc?path=${encodeURIComponent(path)}${doc ? `&doc=${encodeURIComponent(doc)}` : ''}`),
  link: (projectId, docId, ydoc) => live.doc(projectId, docId, ydoc),
  mayOpen: (projectId) =>
    get(`/api/projects/${projectId}`).then(
      () => true,
      (e) => ![403, 404].includes((e as ApiError).status),
    ),
};

/** Saves text as a file on this device. */
function saveText(name: string, text: string) {
  const link = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  Object.assign(document.createElement('a'), { href: link, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(link), 60_000);
}

async function offerCopy(path: string, text: string): Promise<boolean> {
  const ok = await askFirst({
    title: `Save what you typed in ${path}?`,
    body: 'The server cannot take it any more, because the file was deleted or you may no longer change it. After you save the copy it is removed from here.',
    action: 'Save a copy',
  });
  if (ok) saveText(path.split('/').pop()!, text);
  return ok;
}

let mine: { user: string; texts: Promise<Texts> } | null = null;

/** What this person typed that is still on its way. The edition without a server has no such way. */
export function textsOf(user: Pick<User, 'id' | 'name'>): Promise<Texts> {
  if (mine?.user !== user.id) mine = { user: user.id, texts: begin(user) };
  return mine.texts;
}

async function begin(user: Pick<User, 'id' | 'name'>): Promise<Texts> {
  let store: Store;
  let lasts = true;
  try {
    // Lets the automated tests put a database where the browser has none.
    store = __BROWSER_EDITION__ ? memoryStore() : ((window as { __oolStore?: Store }).__oolStore ?? (await openStore('open-overleaf-unsent')));
  } catch {
    store = memoryStore();
    lasts = false;
  }
  const texts = new Texts(store, server, { user, lasts, onStranded: offerCopy });
  if (!__BROWSER_EDITION__) addEventListener('beforeunload', (e) => texts.atRisk() && e.preventDefault());
  return texts;
}

/** Someone signs out, so nothing of theirs may stay here. False when they would rather wait for their text to be sent. */
export async function clearForSignOut(user: User): Promise<boolean> {
  const texts = await textsOf(user);
  const left = (await texts.waiting()).length;
  const ok =
    !left ||
    (await askFirst({
      title: 'Sign out before your text is sent?',
      body: `The server does not have all you typed in ${left === 1 ? 'a file' : `${left} files`} yet. Signing out deletes that text from this device.`,
      action: 'Sign out and delete it',
      danger: true,
    }));
  if (ok) await texts.forget();
  return ok;
}
