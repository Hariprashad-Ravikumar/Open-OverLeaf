import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const target = process.env.OPEN_OVERLEAF_DEV_SERVER ?? 'http://127.0.0.1:3210';

/** Writes the service worker of the browser edition, with the list of files it should keep. */
const offline: Plugin = {
  name: 'offline',
  apply: 'build',
  generateBundle(_options, bundle) {
    // Whoever puts this on a web page of their own can name a relay here, for visitors who want to share a project.
    this.emitFile({ type: 'asset', fileName: 'relay.json', source: '{ "address": null }\n' });
    // The writing checker is large, and kept from the first time that someone turns it on.
    const files = Object.keys(bundle).filter((f) => !/\.(ttf|woff)$|harper-[^/]*\.pack$|writingworker/.test(f));
    const sw = fs.readFileSync(new URL('../browser/sw.js', import.meta.url), 'utf8');
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: sw
        .replace('self.VERSION', JSON.stringify(createHash('sha1').update(files.join()).digest('hex').slice(0, 10)))
        .replace('self.SHELL;', `${JSON.stringify(['./', 'favicon.svg', 'theme.js', ...files])};`),
    });
  },
};

const HARPER = fileURLToPath(new URL('../node_modules/harper.js/dist/harper_wasm_slim_bg.wasm', import.meta.url));
/** Puts Harper's program beside the page, gzipped, because neither our server nor every web host packs what it sends. */
const harper: Plugin = {
  name: 'harper',
  resolveId: (id) => (id === 'virtual:harper' ? '\0harper' : undefined),
  load(id) {
    if (id !== '\0harper') return;
    if (this.meta.watchMode) return `export default ${JSON.stringify(`/@fs/${HARPER.replaceAll('\\', '/').replace(/^\//, '')}`)}`;
    const ref = this.emitFile({ type: 'asset', name: 'harper.pack', source: gzipSync(fs.readFileSync(HARPER), { level: 9 }) });
    return `export default import.meta.ROLLUP_FILE_URL_${ref}`;
  },
};

/** `vite build --mode browser` makes the edition that needs no server: static files for any web host. */
export default defineConfig(({ mode }) => ({
  base: mode === 'browser' ? './' : '/',
  define: {
    __BROWSER_EDITION__: JSON.stringify(mode === 'browser'),
    __VERSION__: JSON.stringify(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version),
  },
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), harper, mode === 'browser' && offline],
  build: {
    outDir: fileURLToPath(new URL(mode === 'browser' ? '../dist/browser' : '../dist/client', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
  },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['harper.js'] },
  server: {
    port: 5173,
    proxy: {
      '/api': target,
      '/ws': { target: target.replace(/^http/, 'ws'), ws: true },
    },
  },
}));
