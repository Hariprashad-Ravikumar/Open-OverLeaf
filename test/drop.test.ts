/** What a drop on the projects page holds. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { chosen, filesOf, isMany } from '../client/src/move/drop';

test('a dropped folder gives its zips, and one without any is named', async () => {
  const file = (name: string) => ({ isFile: true, isDirectory: false, name, file: (ok: (f: File) => void) => ok(new File([name], name)) });
  const dir = (name: string, inside: unknown[]) => ({
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      // Browsers hand out a folder in portions.
      const left = [...inside];
      return { readEntries: (ok: (e: unknown[]) => void) => ok(left.splice(0, 2)) };
    },
  });
  const item = (e: unknown) => ({ kind: 'file', webkitGetAsEntry: () => e, getAsFile: () => null });
  const dt = {
    items: [
      item(dir('from overleaf', [file('a.zip'), file('b.zip'), dir('more', [file('c.zip'), file('read me.txt')])])),
      item(file('d.zip')),
      item(dir('Paper', [file('main.tex')])),
    ],
    files: [],
  };
  const { files, refused } = await filesOf(dt as unknown as DataTransfer);
  assert.deepEqual(
    files.map((f) => f.name),
    ['a.zip', 'b.zip', 'c.zip', 'd.zip'],
  );
  assert.deepEqual(
    refused.map((r) => r.name),
    ['Paper'],
  );
});

test('one project opens as before, and anything more opens the list', async () => {
  const file = (name: string, files: Record<string, Uint8Array>) => new File([zipSync(files) as BlobPart], name);
  const one = file('Paper.zip', { 'main.tex': strToU8('x') });
  const all = file('Overleaf Projects (2 items).zip', {
    'a.zip': zipSync({ 'main.tex': strToU8('a') }),
    'b.zip': zipSync({ 'main.tex': strToU8('b') }),
  });
  assert.equal(await isMany(chosen([one])), false);
  assert.equal(await isMany(chosen([new File(['x'], 'letter.docx')])), false);
  assert.equal(await isMany(chosen([new File(['broken'], 'broken.zip')])), false);
  assert.equal(await isMany(chosen([all])), true);
  assert.equal(await isMany(chosen([one, one])), true);
});
