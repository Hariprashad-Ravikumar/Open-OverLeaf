import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { merge3, mergeFiles } from '../shared/merge3.js';
import { tempDirSync } from './helpers.js';

const dir = tempDirSync('ool-merge-');
/** What `git merge-file` makes of it. Null for a conflict. */
function gitMerge(texts: string[]): string | null {
  const files = texts.map((t, i) => (fs.writeFileSync(path.join(dir, `${i}`), t), path.join(dir, `${i}`)));
  const r = spawnSync('git', ['merge-file', '-p', '-q', ...files]);
  return r.status === 0 ? r.stdout.toString() : null;
}

/** Numbers that are the same in each run, so that a case that fails can be found again. */
let seed = 11;
const below = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
/** Three texts of a few lines. Two of them are edits of the one in the middle. `words` is how many different lines there are. */
function three(words: number, end = '\n'): string[] {
  const line = () => (below(3) ? `line ${below(words)}` : '');
  const edit = (from: string[]) => {
    const to = [...from];
    for (let k = below(3); k >= 0; k--) {
      const at = below(to.length + 1);
      const what = below(3);
      if (what === 0) to.splice(at, 0, ...Array.from({ length: 1 + below(2) }, line));
      else if (what === 1) to.splice(at, 1 + below(2));
      else if (at < to.length) to[at] = line();
    }
    return to;
  };
  const base = Array.from({ length: below(30) }, line);
  return [edit(base), base, edit(base)].map((l) => l.join(end) + (below(8) ? end : ''));
}

test('five hundred random merges come out as git makes them, with its conflicts', () => {
  let [merged, conflicts] = [0, 0];
  for (let i = 0; i < 500; i++) {
    const texts = three(1000, i % 5 ? '\n' : '\r\n');
    const git = gitMerge(texts);
    assert.equal(merge3(texts[0], texts[1], texts[2]), git, JSON.stringify(texts));
    if (git === null) conflicts++;
    else merged++;
  }
  assert.ok(merged > 100 && conflicts > 100, `${merged} merged, ${conflicts} conflicts`);
});

test('where the same few lines come again and again, no new line of either side is lost', () => {
  for (let i = 0; i < 2000; i++) {
    const texts = three(3);
    texts[0] = `${texts[0].slice(0, below(texts[0].length + 1))}\nmine ${i}\n${texts[0]}`;
    texts[2] = `${texts[2]}\ntheirs ${i}\n`;
    const text = merge3(texts[0], texts[1], texts[2]);
    if (text !== null) assert.ok(text.includes(`mine ${i}`) && text.includes(`theirs ${i}`), JSON.stringify(texts));
  }
});

test('the edges: empty texts, no last line end, the same change twice, changes that touch', () => {
  for (const texts of [
    ['', '', ''],
    ['a\n', '', ''],
    ['a\n', '', 'a\n'],
    ['a\n', '', 'b\n'],
    ['', 'a\n', 'a\nb\n'],
    ['', 'a\n', ''],
    ['a', 'a\n', 'a\n'],
    ['a\nb', 'a\nb\n', 'x\na\nb\n'],
    ['a\nb', 'a\n', 'a\nb\n'],
    ['x\nb\nc\n', 'a\nb\nc\n', 'a\nb\ny\n'],
    ['x\nb\nc\n', 'a\nb\nc\n', 'a\ny\nc\n'],
    ['a\nn\nb\n', 'a\nb\n', 'a\nm\nb\n'],
    ['x\nb\nsame\n', 'a\nb\nc\n', 'a\nb\nsame\n'],
  ])
    assert.equal(merge3(texts[0], texts[1], texts[2]), gitMerge(texts), JSON.stringify(texts));
});

test('a file in an old encoding and a file with Windows line ends merge', () => {
  const old = (s: string) => Buffer.from(s, 'latin1');
  assert.equal(Buffer.from(mergeFiles(old('é1\nb\nc\n'), old('é\nb\nc\n'), old('é\nb\nü\n'))!).toString('latin1'), 'é1\nb\nü\n');
  const win = 'one\r\ntwo\r\nthree\r\nfour';
  const merged = mergeFiles(Buffer.from('new one\ntwo\nthree\nfour'), Buffer.from(win), Buffer.from(win.replace('four', 'new four')));
  assert.equal(Buffer.from(merged!).toString(), 'new one\ntwo\nthree\nnew four');
});

test('two long texts that have nothing in common are left to people, and soon', () => {
  const long = (w: string) => Array.from({ length: 60_000 }, (_, i) => `${w} ${i}\n`).join('');
  const start = Date.now();
  assert.equal(merge3(long('a'), long('b'), long('c')), null);
  const base = long('b');
  assert.equal(merge3(`first\n${base}`, base, `${base}last\n`), `first\n${base}last\n`);
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
});
