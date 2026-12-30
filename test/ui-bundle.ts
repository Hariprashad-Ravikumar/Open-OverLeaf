import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

/** Bundles the browser app into one IIFE script that runs inside jsdom. */
export async function bundleClient(): Promise<string> {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ool-ui-')), 'app.js');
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
    logLevel: 'error',
    splitting: false,
    plugins: [
      {
        name: 'stubs',
        setup(b) {
          b.onResolve({ filter: /\?url$/ }, () => ({ path: 'url-stub', namespace: 'stub' }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default "/pdf.worker.js"', loader: 'js' }));
          b.onResolve({ filter: /\.css$/ }, () => ({ path: 'css-stub', namespace: 'css' }));
          b.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ contents: '', loader: 'js' }));
        },
      },
    ],
  });
  return fs.readFileSync(out, 'utf8');
}
