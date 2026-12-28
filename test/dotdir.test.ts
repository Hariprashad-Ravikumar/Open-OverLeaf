import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startServer, signedIn, tempDir } from './helpers.js';

// The default data folder is ~/.open-overleaf. Express does not serve files from dot folders unless told to.
test('files and the PDF are served when the data folder starts with a dot', async () => {
  const srv = await startServer({ dataDir: path.join(await tempDir(), '.open-overleaf') });
  try {
    const c = await signedIn(srv.base);
    const { id } = await c.call('POST', '/api/projects', { name: 'Dot', template: 'blank' });
    const raw = await c.fetchRaw(`/api/projects/${id}/raw?path=main.tex`);
    assert.equal(raw.status, 200);
    assert.match(await raw.text(), /documentclass/);
    const r = await c.call('POST', `/api/projects/${id}/compile`, {});
    assert.equal(r.status, 'success');
    const pdf = await c.fetchRaw(`/api/projects/${id}/output.pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
      '%PDF-',
    );
  } finally {
    await srv.stop();
  }
});
