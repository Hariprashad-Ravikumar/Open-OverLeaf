import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { tempDirSync } from './helpers.js';
import { pathToFileURL } from 'node:url';

const LEGACY = path.resolve('node_modules/pdfjs-dist/legacy/build');

/** What the build puts in place of `import.meta.glob`. */
function templates(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync('templates', { recursive: true }) as string[]) {
    const at = path.join('templates', f);
    if (fs.statSync(at).isFile()) out[`../../../templates/${f.replaceAll('\\', '/')}`] = fs.readFileSync(at, 'utf8');
  }
  return out;
}
const NO_TEX = `export class WorkerCompiler {
  start() {}
  stop() {}
  async compile() {
    return { pdf: null, synctex: null, log: '', blg: '', output: '', aux: new Map(), read: [], part: null };
  }
}`;

/**
 * Bundles the browser app into one IIFE script that runs inside jsdom. With `pages`, pdf.js can open PDFs there:
 * Node loads its worker in place of the browser, and the build for older engines runs on every Node we support.
 * `browser` makes the edition without a server, with the templates in it and a TeX that makes no pages.
 */
export async function bundleClient({ pages = false, browser = false } = {}): Promise<string> {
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
      __BROWSER_EDITION__: String(browser),
      'import.meta.env.PROD': 'false',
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
          if (browser) {
            b.onLoad({ filter: /client[\\/]src[\\/]local[\\/]index\.ts$/ }, (a) => ({
              contents: fs.readFileSync(a.path, 'utf8').replace(/import\.meta\.glob\([^)]*\)/, () => JSON.stringify(templates())),
              loader: 'ts',
            }));
            b.onLoad({ filter: /client[\\/]src[\\/]local[\\/]compiler\.ts$/ }, () => ({ contents: NO_TEX, loader: 'js' }));
          }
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
