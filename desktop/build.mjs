// Puts everything that the app needs into desktop/build. Run `npm run build:client` in the main folder first.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { leftOut } from './git-files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const out = path.join(here, 'build');
const { build } = createRequire(path.join(root, 'package.json'))('esbuild');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const own = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
if (own.version !== version) throw new Error(`desktop/package.json has the version ${own.version} and package.json has ${version}`);
if (!fs.existsSync(path.join(root, 'dist', 'client', 'index.html'))) throw new Error('Run npm run build:client in the main folder first');
if (!fs.existsSync(path.join(here, 'node_modules', 'dugite', 'git'))) throw new Error('Run npm ci in desktop first, with its install scripts');

fs.rmSync(out, { recursive: true, force: true });
const common = { bundle: true, platform: 'node', target: 'node24', logLevel: 'warning', metafile: true };

// The app itself. It is small, and goes into the app's archive.
const main = await build({
  ...common,
  entryPoints: [path.join(here, 'src/main.ts')],
  outfile: path.join(out, 'main.cjs'),
  format: 'cjs',
  external: ['electron'],
});
await build({ ...common, entryPoints: [path.join(here, 'src/preload.ts')], outfile: path.join(out, 'preload.cjs'), format: 'cjs', external: ['electron'] });

// The server with all that it uses in one file, laid out as in the npm package.
const server = await build({
  ...common,
  entryPoints: [path.join(here, 'src/server.ts')],
  outfile: path.join(out, 'server/dist/server/app.js'),
  format: 'esm',
  sourcemap: true,
  banner: { js: "import { createRequire as ownRequire } from 'node:module'; const require = ownRequire(import.meta.url);" },
});
fs.writeFileSync(path.join(out, 'server/package.json'), '{ "type": "module" }\n');
fs.cpSync(path.join(root, 'dist/client'), path.join(out, 'server/dist/client'), { recursive: true });
fs.cpSync(path.join(root, 'templates'), path.join(out, 'server/templates'), { recursive: true });
fs.cpSync(path.join(here, 'node_modules/dugite/git'), path.join(out, 'git'), {
  recursive: true,
  verbatimSymlinks: true,
  filter: (from) => !leftOut(from, process.platform === 'win32'),
});
// A folder that is empty now had only translations of the helper, or its papers.
const emptied = (dir) => {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) if (f.isDirectory()) emptied(path.join(dir, f.name));
  if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
};
emptied(path.join(out, 'git'));

// ------------------------------------------------------------ licences
const licences = path.join(out, 'licences');
fs.mkdirSync(licences);
const packageOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
/** The folders of the packages whose code is in a bundle. */
const inside = (meta) =>
  Object.keys(meta.inputs).flatMap((f) => {
    const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path.resolve(f).split(path.sep).join('/'));
    return m ? [m[1]] : [];
  });
/** A package and everything it needs, as npm put them. */
const seen = new Set();
const withAll = (name, from) => {
  let dir = from;
  while (!fs.existsSync(path.join(dir, 'node_modules', name, 'package.json'))) {
    if (dir === path.dirname(dir)) return;
    dir = path.dirname(dir);
  }
  const at = path.join(dir, 'node_modules', name).split(path.sep).join('/');
  if (seen.has(at)) return;
  seen.add(at);
  for (const next of Object.keys(packageOf(at).dependencies ?? {})) withAll(next, at);
};
// What the page is made of. Tools that only build or test it are left out.
const tools = /^(@types\/.*|@vitejs\/.*|concurrently|esbuild|jsdom|prettier|tsx|typescript|vite)$/;
for (const name of Object.keys(packageOf(root).devDependencies)) if (!tools.test(name)) withAll(name, root);
const dirs = [...new Set([...inside(main.metafile), ...inside(server.metafile), ...seen])];
const entries = dirs.map((dir) => {
  const { name, version, license } = packageOf(dir);
  const texts = fs
    .readdirSync(dir)
    .filter((f) => /^(licen[cs]e|notice|copying)/i.test(f) && fs.statSync(path.join(dir, f)).isFile())
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim());
  return { name, text: `${name} ${version} (${license})\n\n${texts.join('\n\n') || `Its package has no text of the licence. It names ${license}.`}` };
});
entries.sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync(path.join(licences, 'Packages.txt'), `${entries.map((e) => e.text).join(`\n\n${'='.repeat(80)}\n\n`)}\n`);
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(licences, 'Open-OverLeaf.txt'));
fs.copyFileSync(path.join(here, 'git-licence.txt'), path.join(licences, 'Git.txt'));
const electron = path.join(here, 'node_modules/electron/dist');
fs.copyFileSync(path.join(electron, 'LICENSE'), path.join(licences, 'Electron.txt'));
fs.copyFileSync(path.join(electron, 'LICENSES.chromium.html'), path.join(licences, 'Chromium.html'));
fs.cpSync(path.join(root, 'client/src/fonts'), path.join(licences, 'Fonts'), {
  recursive: true,
  filter: (f) => fs.statSync(f).isDirectory() || /\.(txt|md)$|licen[cs]e|OFL/i.test(f),
});
console.log(`Built the app ${version} with ${entries.length} packages`);
