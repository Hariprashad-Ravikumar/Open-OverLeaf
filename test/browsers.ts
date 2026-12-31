/** Several backends as in several browsers, with a real relay between them, for the tests of sharing. */
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8 } from 'fflate';
import { Backend, type Compiler, type Others, type TemplateSource } from '../client/src/local/backend';
import { memoryStore, type Store } from '../client/src/local/store';
import { readLink } from '../shared/sharelink';
import type { SharingState } from '../shared/sharing';
import { listChanges } from '../shared/tracking';
import { startServer, sleep, waitFor } from './helpers';

const templates: TemplateSource[] = [
  {
    id: 'blank',
    name: 'Blank',
    description: '',
    group: 'Papers',
    main: 'main.tex',
    files: { 'main.tex': '\\title{{{TITLE}}}\\input{ch/one}\n', 'ch/one.tex': 'One two three\n' },
  },
];
const tex: Compiler = {
  compile: async () => ({ pdf: strToU8('%PDF-1.5'), synctex: null, log: '', blg: '', output: '', aux: new Map(), read: [], part: null }),
  stop() {},
};
export const stops: (() => unknown)[] = [];
after(async () => {
  for (const s of stops.reverse()) await s();
});
/** The address of another relay to try, such as the one for Cloudflare. What needs a hand on the relay itself is left out then. */
export const OTHER = process.env.TRY_RELAY;
export const skip = !!OTHER;
export async function server(extra = {}) {
  const srv = await startServer({ relay: true, ...extra });
  let on = true;
  const stop = async () => on && ((on = false), await srv.stop());
  stops.push(stop);
  return { ...srv, stop, address: OTHER ?? srv.base.replace('http', 'ws') };
}

/** A browser of its own, with one project open. */
export async function browser(name: string, store: Store = memoryStore(), others?: Others) {
  const b = await Backend.start(store, tex, templates, '1', others);
  if (name) await b.handle('PATCH', '/api/me', { name });
  const call = <T = any>(method: string, url: string, body?: unknown) => b.handle(method, url, body) as Promise<T>;
  const me = {
    b,
    store,
    call,
    id: '',
    news: [] as any[],
    off: () => {},
    at: (rest = '') => `/api/projects/${me.id}${rest}`,
    async open(id: string) {
      me.off();
      me.id = id;
      me.off = b.listen(id, (e) => me.news.push(e));
      await b.connect(id);
    },
    async leave() {
      me.off();
      await b.close(me.id);
    },
    make: async () => (await call('POST', '/api/projects', { name: 'Paper', template: 'blank' })).id as string,
    share: (address: string) => call<SharingState>('POST', me.at('/share'), { address }),
    state: () => call<SharingState>('GET', me.at('/share')),
    async join(link: string, as = name) {
      const { room, secret, address } = readLink(link)!;
      const { id } = await call('POST', '/api/share/open', { room, secret, address, name: as });
      await me.open(id);
    },
    type: async (file: string, at: number, text: string) => {
      const doc = await b.doc(me.id, file);
      doc.transact(() => doc.getText('content').insert(at, text), 'editor');
    },
    text: async (file: string) => (await b.doc(me.id, file)).getText('content').toString(),
    /** All there is, file by file, with suggestions and comments. */
    async all() {
      const info = await call('GET', me.at());
      const files: Record<string, unknown> = {};
      for (const f of info.tree) {
        if (f.type !== 'file') continue;
        const data = (await call('GET', me.at(`/raw?path=${encodeURIComponent(f.path)}`))).data;
        files[f.path] = data;
        if (typeof data === 'string') {
          const doc = await b.doc(me.id, f.path);
          assert.equal(doc.getText('content').toString(), data, `${name}: the document and the file ${f.path} are the same`);
          files[`${f.path} suggestions`] = listChanges(doc).map((c) => [c.user, c.inserted, c.deleted]);
        }
      }
      return {
        files,
        comments: await call('GET', me.at('/comments')),
        settings: [info.name, info.mainFile, info.trackAll, info.compiler, info.wordGoal, info.spelling],
      };
    },
  };
  stops.push(() => me.leave().catch(() => {}));
  return me;
}
export type Browser = Awaited<ReturnType<typeof browser>>;
/** Waits until nothing is on its way, and checks that all have the same. */
export async function same(...all: Browser[]) {
  let last = '';
  await waitFor(async () => {
    const states = await Promise.all(all.map((b) => b.state()));
    if (states.some((s) => s && (s.state !== 'shared' || s.waiting || s.missing))) return false;
    const now = JSON.stringify(await Promise.all(all.map((b) => b.all())));
    const still = now === last;
    last = now;
    if (!still) await sleep(100);
    return still;
  }, 15_000);
  const [first, ...rest] = await Promise.all(all.map((b) => b.all()));
  for (const r of rest) assert.deepEqual(r, first);
  return first;
}
export const pair = async (srv: { address: string }) => {
  const [ada, bob] = [await browser('Ada'), await browser('Bob')];
  await ada.open(await ada.make());
  const { edit, read } = await ada.share(srv.address);
  await bob.join(edit!);
  return { ada, bob, edit: edit!, read };
};
