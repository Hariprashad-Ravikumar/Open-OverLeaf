/** A comment on words that are deleted and come back, in the real editor. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { anchorAt } from '../shared/anchor.js';
import { signedIn, startServer, type Client } from './helpers.js';
import { join, leaveAll } from './live.js';
import { bundleClient } from './ui-bundle.js';
import { openPage } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let code: string;
before(async () => {
  code = await bundleClient();
  srv = await startServer();
  ada = await signedIn(srv.base);
});
after(async () => {
  leaveAll();
  await srv.stop();
});

test('a paragraph with a comment is deleted, and Ctrl+Z puts the comment back on its words', async () => {
  const P = 'We find no strong effect in the first group.';
  const words = 'strong effect';
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' });
  await ada.call(
    'PUT',
    `/api/projects/${id}/upload?path=main.tex`,
    `\\documentclass{article}\n\\begin{document}\nFirst.\n${P}\nLast.\n\\end{document}\n`,
    true,
  );
  const a = await join(ada, id, 'main.tex');
  const at = a.text.toString().indexOf(words);
  await ada.call('POST', `/api/projects/${id}/comments`, { file: 'main.tex', anchor: anchorAt(a.doc, at, at + words.length), quote: words, body: 'Is it?' });
  const page = openPage(srv.base, code, `/project/${id}?mode=write`, ada.cookie) as any;
  const marked = () => [...page.w.document.querySelectorAll('.cm-comment-mark')].map((m: any) => m.textContent).join('');
  await page.until(() => page.w.__oolView && marked() === words, 'the comment');
  const view = page.w.__oolView;
  const from = view.state.doc.toString().indexOf(P);
  view.dispatch({ changes: { from, to: from + P.length }, userEvent: 'delete.selection' });
  await page.until(() => marked() === '', 'the words are gone');
  view.focus();
  page.key(view.contentDOM, 'z', { ctrlKey: true, keyCode: 90 });
  await page.until(() => view.state.doc.toString().includes(P) && marked() === words, 'the comment is back on its words');
  assert.equal(a.text.toString().indexOf(words), at);
  page.close?.();
});
