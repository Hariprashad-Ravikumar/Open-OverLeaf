/**
 * A small web server for trying the browser edition on your own computer.
 *
 *   node browser/serve.mjs [folder] [port]
 *
 * In the downloaded edition it sits next to index.html, and `node serve.mjs` is enough.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const beside = path.join(import.meta.dirname, 'index.html');
const root = path.resolve(process.argv[2] ?? (fs.existsSync(beside) ? import.meta.dirname : 'dist/browser'));
const port = Number(process.argv[3] ?? 8080);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

http
  .createServer((req, res) => {
    let name = '/';
    try {
      name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      return res.writeHead(400).end('Bad address');
    }
    const file = path.join(root, path.normalize(name));
    const at = fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() ? path.join(file, 'index.html') : file;
    if (!(at + path.sep).startsWith(root + path.sep) || !fs.existsSync(at)) return res.writeHead(404).end('Not found');
    res.writeHead(200, { 'Content-Type': types[path.extname(at)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(at).pipe(res);
  })
  .listen(port, '127.0.0.1', () => console.log(`Open-OverLeaf is at http://localhost:${port}`));
