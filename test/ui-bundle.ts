import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { tempDirSync } from './helpers.js';
import { pathToFileURL } from 'node:url';

const LEGACY = path.resolve('node_modules/pdfjs-dist/legacy/build');

/**
 * Bundles the browser app into one IIFE script that runs inside jsdom. With `pages`, pdf.js can open PDFs there:
 * Node loads its worker in place of the browser, and the build for older engines runs on every Node we support.
 */
export async function bundleClient({ pages = false } = {}): Promise<string> {
  const worker = pages ? pathToFileURL(path.join(LEGACY, 'pdf.worker.min.mjs')).href : '/pdf.worker.js';
  const out = path.join(tempDirSync('ool-ui-'), 'app.js');
  await build({
    entryPoints: [path.resolve('client/src/main.tsx')],
    outfile: out,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    define: {
      __BROWSER_EDITION__: 'false',
      __VERSION__: '"test"',
      'import.meta.env.BASE_URL': '"/"',
      'import.meta.env.DEV': 'false',
      'process.env.NODE_ENV': '"production"',
    },
    alias: pages ? { 'pdfjs-dist': path.join(LEGACY, 'pdf.mjs') } : undefined,
    logLevel: 'error',
    splitting: false,
    plugins: [
      {
        name: 'stubs',
        setup(b) {
          b.onResolve({ filter: /\?url$/ }, () => ({ path: 'url-stub', namespace: 'stub' }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `export default ${JSON.stringify(worker)}`, loader: 'js' }));
          b.onResolve({ filter: /^virtual:harper$/ }, () => ({ path: 'harper-stub', namespace: 'stub' }));
          b.onResolve({ filter: /\.css$/ }, () => ({ path: 'css-stub', namespace: 'css' }));
          b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ contents: '', loader: 'js' }));
        },
      },
    ],
  });
  return fs.readFileSync(out, 'utf8');
}
