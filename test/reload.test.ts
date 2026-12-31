/** Another program changes a file, and the server is killed right after. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { DocManager } from '../server/src/collab.js';
import { tempDir } from './helpers.js';
import { textOf } from './together.js';

const LINE = 'One line of the paper.\n';
const NEW = 'A line from git.\n';
const made: DocManager[] = [];
after(() => made.forEach((m) => m.shutdown()));

async function place() {
  const dir = await tempDir();
  fs.mkdirSync(path.join(dir, 'p'));
  const file = path.join(dir, 'p', 'a.tex');
  fs.writeFileSync(file, LINE);
  const start = () => {
    const hooks = { projectDir: () => path.join(dir, 'p'), stateDir: () => path.join(dir, 's'), mainFile: () => 'a.tex' };
    const quiet = { toUtf8() {}, onEdit() {}, onSuggestions() {}, tell() {}, writesPaused: () => false, locked: () => false };
    const m = new DocManager({ ...hooks, ...quiet });
    made.push(m);
    return m;
  };
  return { file, start };
}
const windowOf = (d: Y.Doc) => {
  const w = new Y.Doc();
  Y.applyUpdate(w, Y.encodeStateAsUpdate(d));
  return w;
};

for (const when of ['a file that is open', 'a file that is just opened', 'a file in which somebody types'])
  test(`new lines on disk are there once when the server is killed right after it read them, ${when}`, async () => {
    const { file, start } = await place();
    const first = start();
    let doc = first.open('x', 'a.tex');
    // Nothing is saved any more by a server that was killed.
    const kill = (m: DocManager) => m.loadedDocs('x').forEach((d) => (d.closed = true));
    let server = first;
    if (when.includes('just')) {
      first.shutdown();
      fs.writeFileSync(file, NEW + LINE);
      server = start();
      doc = server.open('x', 'a.tex');
    } else {
      if (when.includes('types')) doc.text.insert(LINE.length, 'Typed.\n');
      fs.writeFileSync(file, NEW + LINE);
      server.reloadProject('x', ['a.tex']);
    }
    const w = windowOf(doc.ydoc);
    const want = textOf(w);
    assert.ok(want.startsWith(NEW + LINE));
    kill(server);
    const next = start().open('x', 'a.tex');
    Y.applyUpdate(next.ydoc, Y.encodeStateAsUpdate(w));
    assert.equal(textOf(next.ydoc), want);
  });
