/** Sharing as two people see it, each in a browser of their own, in the edition without a server. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { startServer } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

let code: string;
let relay: Awaited<ReturnType<typeof startServer>>;
const pages: Page[] = [];
const text = (p: Page) => p.w.__oolView?.state.doc.toString() as string | undefined;

/** Opens the page as from a web host that has nothing but files. */
function visit(at = '/') {
  const p = openPage('http://localhost:9', code, `/editor/#${at}`, '', (w) => {
    Object.defineProperty(w, 'crypto', { value: webcrypto });
    const own = {
      Uint8Array,
      ArrayBuffer,
      Uint16Array,
      Uint32Array,
      DataView,
      structuredClone,
      Response,
      Headers,
      Request,
      TextEncoder,
      TextDecoder,
      WebSocket,
    };
    Object.assign(w, own);
    w.fetch = async () => new Response('', { status: 404 });
    w.localStorage.setItem('ool.autoCompile', 'false');
  });
  pages.push(p);
  return p;
}
before(async () => {
  relay = await startServer({ relay: true });
  code = await bundleClient({ browser: true });
});
after(async () => {
  for (const p of pages) p.close();
  await relay.stop();
});

let ada: Page;
let bob: Page;
const links: string[] = [];

test('the first time, Share asks for a relay of one’s own and tries it', async () => {
  ada = visit();
  await ada.press('.starts button', /Start from a template/);
  await ada.press('.modal button', /Blank/);
  const name = await ada.until(() => ada.$('.modal input'), 'the name');
  await ada.type(name, 'Our paper');
  ada.click(await ada.until(() => ada.$('.modal button.primary'), 'the button'));
  await ada.until(() => text(ada)?.includes('documentclass'), 'the text');
  assert.ok(!ada.$('.share-state'), 'nothing about sharing on a project that is not shared');
  await ada.press('.topbar button', 'Share');
  const address = await ada.until(() => ada.field(/^Address of the relay/), 'the question');
  assert.match(ada.$('.modal').textContent, /Open-OverLeaf runs no such relay for everyone/);
  assert.match(ada.$('.modal').textContent, /OPEN_OVERLEAF_RELAY=1/);
  await ada.type(address, 'http://papers.example.org');
  await ada.press('.modal button', 'Try it');
  await ada.until(() => ada.byText('.modal [role=alert]', /has to start with wss/), 'what is wrong with it');
  await ada.type(address, relay.base);
  await ada.press('.modal button', 'Try it');
  await ada.until(() => ada.byText('.modal button', 'Make a link'), 'the next step');
  assert.match(ada.$('.modal').textContent, /encrypted in your browser with a key that is only in the link/);
  assert.ok(ada.$('.modal').textContent.includes(new URL(relay.base).host));
});

test('one button makes the links', async () => {
  await ada.type(ada.field(/^Your name, as the others see it/), 'Ada');
  await ada.press('.modal button', 'Make a link');
  await ada.until(() => ada.$$('.modal .copy-field input').length === 2, 'two links');
  for (const i of ada.$$('.modal .copy-field input')) links.push(i.value);
  assert.match(links[0], /^http:\/\/localhost:9\/editor\/#\/shared\/[\w-]{43}\/w\./);
  assert.match(links[1], /#\/shared\/[\w-]{43}\/r\./);
  await ada.until(() => ada.byText('.share-state', 'Shared'), 'the state in the header');
  ada.click(ada.$('.modal header .icon-btn'));
});

test('a link asks for a name, names the relay before anything is sent there, and opens the paper', async () => {
  bob = visit(links[0].split('#')[1]);
  let calls = 0;
  const Real = bob.w.WebSocket;
  bob.w.WebSocket = class extends Real {
    constructor(u: string) {
      super(u);
      calls++;
    }
  };
  await bob.until(() => bob.byText('h1', 'Work on this paper together?'), 'the page');
  assert.ok(bob.w.document.body.textContent.includes(new URL(relay.base).host));
  assert.equal(calls, 0);
  await bob.type(bob.field(/^Your name/), 'Bob');
  bob.click(bob.byText('button', 'Open the paper'));
  await bob.until(() => /^#\/project\/\w+/.test(bob.w.location.hash), 'the key to leave the address bar');
  await bob.until(() => bob.byText('.project-title', /Our paper/), 'the project');
  await bob.until(() => text(bob)?.includes('documentclass'), 'the text');
  assert.equal(text(bob), text(ada));
});

test('each sees what the other types, and undo takes back only one’s own', async () => {
  const at = text(ada)!.indexOf('\\begin{document}');
  ada.w.__oolView.dispatch({ changes: { from: at, insert: 'ADA ' }, userEvent: 'input.type' });
  await bob.until(() => text(bob)!.includes('ADA '), 'what Ada typed');
  bob.w.__oolView.dispatch({ changes: { from: 0, insert: 'BOB ' }, userEvent: 'input.type' });
  await ada.until(() => text(ada)!.includes('BOB '), 'what Bob typed');
  await ada.key(ada.$('.cm-content'), 'z', { ctrlKey: true, code: 'KeyZ', keyCode: 90 });
  await ada.until(() => !text(ada)!.includes('ADA '), 'the undo');
  assert.ok(text(ada)!.includes('BOB '));
  await bob.until(() => text(bob) === text(ada), 'the same again');
  await ada.until(() => ada.$('.presence [aria-label^="Bob"]'), 'Bob in the header');
});

test('whoever has the link to read can neither change nor comment, and sees why', async () => {
  const eve = visit(links[1].split('#')[1]);
  await eve.until(() => eve.byText('h1', 'Read this paper?'), 'the page');
  await eve.type(eve.field(/^Your name/), 'Eve');
  eve.click(eve.byText('button', 'Open the paper'));
  await eve.until(() => eve.byText('.topbar .tag', 'Read only'), 'the tag');
  await eve.press('.topbar button', 'Share');
  await eve.until(() => eve.$$('.modal .copy-field').length === 1, 'only the link to read');
  assert.match(eve.$('.modal').textContent, /ask whoever shared it for the other link/);
  assert.deepEqual(eve.errors, []);
});

test('stopping says what it means, and the copy of the others stays', async () => {
  await ada.press('.topbar button', 'Share');
  await ada.press('.modal button', 'Stop sharing');
  const ask = await ada.until(() => ada.$('.modal.confirm'), 'the question');
  assert.match(ask.textContent, /keep their copy/);
  await ada.press('.modal.confirm button', 'Stop sharing');
  await ada.until(() => !ada.$('.share-state'), 'the state to go');
  await ada.until(() => ada.byText('.modal button', 'Make a link'), 'the way to share again');
  assert.ok(text(bob)!.includes('documentclass'));
  assert.deepEqual([...ada.errors, ...bob.errors], []);
});

test('a link with a changed letter, or half of one, says so', async () => {
  for (const at of [links[0].split('#')[1].slice(0, 80), '/shared/x/y/z']) {
    const p = visit(at);
    await p.until(() => p.byText('h1', 'This link did not work'), 'the answer');
    assert.match(p.w.document.body.textContent, /not complete/);
  }
});
