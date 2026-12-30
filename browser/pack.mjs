/**
 * Puts the parts of a TeX Live that LaTeX documents use into packs a browser can fetch one by one.
 *
 *   node browser/pack.mjs <folder from engine/build.sh> <output folder>
 *
 * It writes the programs, the LaTeX format, index.pack (which pack holds which file) and packs/.
 * Every file goes in as TeX Live ships it.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { gunzipSync, gzipSync } from 'node:zlib';

const [engineDir, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
if (!outDir) throw new Error('Usage: node browser/pack.mjs <engine folder> <output folder>');

const roots = execFileSync('kpsewhich', ['--expand-path', '$TEXMFSYSVAR:$TEXMFDIST:$TEXMFDEBIAN'], { encoding: 'utf8' })
  .trim()
  .split(':')
  .concat('/usr/share/texlive/texmf-dist', '/usr/share/texmf', '/var/lib/texmf')
  .map((p) => (fs.existsSync(p) ? fs.realpathSync(p) : ''))
  .filter((p, i, all) => p && all.indexOf(p) === i);

/** What pdfLaTeX, BibTeX and makeindex read, in the order they look. */
const WANTED = [
  'tex/latex',
  'tex/generic',
  'tex/plain',
  'fonts/tfm',
  'fonts/vf',
  'fonts/enc',
  'fonts/map',
  'fonts/type1',
  'bibtex/bst',
  'bibtex/bib',
  'makeindex',
];
// Files for other engines, and collections nobody loads by name.
const SKIP = /^tex\/.*\/(luatex|lualatex|luahbtex|xetex|xelatex|context|dvips|dvipdfm)(\/|$)|^fonts\/map\/(?!pdftex)|^bibtex\/bib\/(?!base|biblatex)/i;
const PACK = 1_200_000;

/** Ubuntu's collection of extra fonts is bigger than all the rest. These are the ones papers use most. */
const FONTS = new Set(
  `bbm bbold bbold-type1 bboldx bera boondox cabin cmbright cochineal doublestroke dsserif ebgaramond ebgaramond-maths ec erewhon esint-type1
  esvect euxm fbb fira fontawesome fontawesome5 fourier garamondx gillius inconsolata kpfonts lato libertine libertinus-type1 libertinust1math ly1
  mathabx mathabx-type1 mathdesign mnsymbol newpx newtx newtxsf newtxtt noto-emoji opensans ptsans ptserif raleway
  roboto rsfso sourcecodepro sourcesanspro sourceserifpro stix stix2-type1 stickstoo tempora txuprcal xcharter xcharter-math academicons
  ccicons bbding dingbat ifsym yfonts yfonts-t1 comicneue concmath-fonts nimbus15 pxtxalfa`.split(/\s+/),
);
let extra = new Set();
try {
  extra = new Set(execFileSync('dpkg', ['-L', 'texlive-fonts-extra'], { encoding: 'utf8', maxBuffer: 1e9 }).split('\n'));
} catch {
  /* another system, where everything found goes in */
}
const leftOut = (abs) => extra.has(abs) && !abs.split('/').some((part) => FONTS.has(part.toLowerCase()));

const packs = [];
const seen = new Set();
const walk = (root, dir, into) => {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs) || SKIP.test(dir)) return;
  const files = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const stat = fs.statSync(path.join(abs, e.name), { throwIfNoEntry: false });
    if (stat?.isDirectory()) walk(root, `${dir}/${e.name}`, into);
    else if (stat?.isFile() && !/^(ls-R|.*\.(lua|luc|gz|dtx|ins|afm))$/.test(e.name) && !leftOut(path.join(abs, e.name))) files.push(e.name);
  }
  if (files.length) into.push({ dir, abs, files });
};
for (const want of WANTED)
  for (const root of roots) {
    const dirs = [];
    walk(root, want, dirs);
    for (const { dir, abs, files } of dirs) {
      let pack = null;
      let size = 0;
      for (const f of files) {
        if (seen.has(`${dir}/${f}`)) continue;
        seen.add(`${dir}/${f}`);
        const data = fs.readFileSync(path.join(abs, f));
        // A document uses a few outline fonts out of hundreds, so each is a pack of its own.
        if (!pack || size + data.length > PACK || want === 'fonts/type1') {
          pack = { dir, files: [], parts: [] };
          size = 0;
          packs.push(pack);
        }
        pack.files.push(f);
        pack.parts.push(data);
        size += data.length;
      }
    }
  }

fs.mkdirSync(path.join(outDir, 'packs'), { recursive: true });
let total = 0;
const index = { version: '', packs: [] };
const contents = new Map();
for (const p of packs) {
  const head = Buffer.from(JSON.stringify(p.parts.map((d, i) => [p.files[i], d.length])));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  const raw = Buffer.concat([size, head, ...p.parts]);
  const name = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  if (!contents.has(name)) {
    contents.set(name, raw);
    const small = gzipSync(raw, { level: 9 });
    total += small.length;
    fs.writeFileSync(path.join(outDir, 'packs', `${name}.pack`), small);
  }
  index.packs.push({ name, dir: p.dir, files: p.files });
}

const saveIndex = () => fs.writeFileSync(path.join(outDir, 'index.pack'), gzipSync(JSON.stringify(index), { level: 9 }));

// The format is LaTeX itself, loaded once here so that a document starts at its first line.
const bundle = path.join(outDir, '.runner.mjs');
await build({
  entryPoints: [new URL('../client/src/local/tex/node.ts', import.meta.url).pathname],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: bundle,
});
const { nodeEngine } = await import(bundle);
saveIndex();
for (const f of fs.readdirSync(engineDir)) if (/\.(mjs|wasm)$/.test(f)) fs.copyFileSync(path.join(engineDir, f), path.join(outDir, f));
const engine = await nodeEngine(outDir);
const made = await engine.run('pdftex', ['-ini', '-interaction=nonstopmode', '-jobname=pdflatex', '-etex', 'pdflatex.ini'], new Map(), '', true);
const format = made.files.get('pdflatex.fmt');
if (made.code || !format) {
  console.error(made.out.slice(-3000));
  throw new Error('The LaTeX format could not be built');
}
// TeX writes it gzipped. In columns it gets four times smaller; openFormat in packs.ts turns it back.
const plain = gunzipSync(format);
const rows = Math.floor(plain.length / 8);
const columns = Buffer.alloc(plain.length);
for (let column = 0, at = 0; column < 8; column++) for (let row = 0; row < rows; row++) columns[at++] = plain[row * 8 + column];
plain.copy(columns, rows * 8, rows * 8);
fs.writeFileSync(path.join(outDir, 'pdflatex.fmt.pack'), gzipSync(columns, { level: 9 }));
fs.rmSync(bundle);

index.version = crypto
  .createHash('sha1')
  .update(JSON.stringify(index.packs))
  .update(format)
  .update(fs.readFileSync(path.join(outDir, 'pdftex.wasm')))
  .digest('hex')
  .slice(0, 12);
saveIndex();
console.log(`${index.packs.length} packs, ${(total / 1e6).toFixed(0)} MB, ${seen.size} files, version ${index.version}`);
