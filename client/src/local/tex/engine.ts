/**
 * Runs pdfTeX, BibTeX and makeindex as WebAssembly.
 *
 * Each run starts from a fresh copy of the program, as it would on a server. The programs ask for
 * files by name through `findFile`: first the project is searched, then the TeX Live packages,
 * which arrive in packs the first time a document needs them.
 */

export type Program = 'pdftex' | 'bibtex' | 'makeindex';
export type Files = Map<string, Uint8Array>;

interface Module {
  FS: {
    writeFile(path: string, data: Uint8Array | string): void;
    readFile(path: string): Uint8Array;
    mkdirTree(path: string): void;
    readdir(path: string): string[];
    stat(path: string): { mode: number };
    isDir(mode: number): boolean;
    isFile(mode: number): boolean;
    chdir(path: string): void;
  };
  ENV: Record<string, string>;
  HEAP32: Int32Array;
  allocateUTF8(s: string): number;
  _malloc(n: number): number;
  _ool_main(argc: number, argv: number): number;
}
export type Factory = (options: Record<string, unknown>) => Promise<Module>;

/** Which pack holds which TeX Live file. The folder is there for names like `tikz/x.tex`. */
export interface PackIndex {
  version: string;
  packs: { name: string; dir: string; files: string[] }[];
}

export interface Loader {
  program(name: Program): Promise<{ make: Factory; wasm: WebAssembly.Module }>;
  index: PackIndex;
  /** The files of a pack, now. Called while TeX waits, so it can't be a promise. */
  pack(name: string, dir: string): Files;
  format: Uint8Array;
}

/** The limits TeX Live sets for LaTeX, and nothing that lets a document run a program. */
const TEXMF_CNF = `main_memory = 5000000
extra_mem_top = 0
extra_mem_bot = 0
font_mem_size = 8000000
font_max = 9000
hash_extra = 600000
pool_size = 6250000
string_vacancies = 90000
max_strings = 500000
pool_free = 47500
buf_size = 200000
trie_size = 1000000
hyph_size = 8191
nest_size = 1000
max_in_open = 15
param_size = 20000
save_size = 200000
stack_size = 10000
dvi_buf_size = 16384
ent_str_size = 250
glob_str_size = 200000
max_cites = 30000
error_line = 254
half_error_line = 238
max_print_line = 10000
openin_any = a
openout_any = p
shell_escape = f
`;

const folder = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const last = (p: string) => p.slice(p.lastIndexOf('/') + 1);

export class Engine {
  private where = new Map<string, number[]>();

  constructor(private load: Loader) {
    load.index.packs.forEach((p, i) => {
      for (const f of p.files) {
        const known = this.where.get(f);
        if (known) known.push(i);
        else this.where.set(f, [i]);
      }
    });
  }

  /** Has pdfTeX ready, so the first compile doesn't wait for it. */
  async warm() {
    await this.load.program('pdftex');
  }

  /** Whether TeX Live has a file of this name. */
  has(name: string): boolean {
    return this.where.has(last(name));
  }

  /** A TeX Live file by the name a document uses for it. */
  private installed(name: string): { path: string; data: Uint8Array } | null {
    const base = last(name);
    const dir = folder(name);
    for (const i of this.where.get(base) ?? []) {
      const pack = this.load.index.packs[i];
      if (dir && !`/${pack.dir}`.endsWith(`/${dir}`)) continue;
      const data = this.load.pack(pack.name, pack.dir).get(base);
      if (data) return { path: `/texmf/${pack.dir}/${base}`, data };
    }
    return null;
  }

  /** Runs a program in a folder with these files. Answers every file that was there when it stopped. */
  async run(
    program: Program,
    args: string[],
    files: Files,
    near = '',
    making = false,
  ): Promise<{ code: number; out: string; files: Files; read: Set<string> }> {
    const { make, wasm } = await this.load.program(program);
    let out = '';
    let code = 0;
    const read = new Set<string>();
    const print = (s: string) => void (out.length < 2_000_000 && (out += `${s}\n`));
    let m: Module;
    const isFile = (p: string) => {
      try {
        return m.FS.isFile(m.FS.stat(p).mode);
      } catch {
        return false;
      }
    };
    const findFile = (names: string[]): string | null => {
      const wanted = names.filter(Boolean).map((n) => n.replace(/^(\.\/)+/, ''));
      for (const dir of near ? [`${near}/`, ''] : [''])
        for (const n of wanted) {
          const p = n.startsWith('/') ? n : dir + n;
          if (!isFile(p.startsWith('/') ? p : `/work/${p}`)) continue;
          if (!p.startsWith('/')) read.add(p);
          return p;
        }
      for (const n of wanted) {
        const found = this.installed(n);
        if (!found) continue;
        if (!isFile(found.path)) {
          m.FS.mkdirTree(folder(found.path));
          m.FS.writeFile(found.path, found.data);
        }
        return found.path;
      }
      return null;
    };
    m = await make({
      print,
      printErr: print,
      findFile,
      preRun: [(mod: Module) => Object.assign(mod.ENV, { TEXMFCNF: '/' })],
      instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => {
        const instance = new WebAssembly.Instance(wasm, imports);
        done(instance);
        return instance.exports;
      },
    });
    for (const dir of ['/work', '/bin']) m.FS.mkdirTree(dir);
    m.FS.writeFile('/texmf.cnf', TEXMF_CNF);
    m.FS.writeFile(`/bin/${program}`, '');
    if (program === 'pdftex' && !making) m.FS.writeFile('/work/pdflatex.fmt', this.load.format);
    for (const [p, data] of files) {
      if (p.includes('/')) m.FS.mkdirTree(`/work/${folder(p)}`);
      // \include{chapters/x} in a paper in its own folder writes chapters/x.aux at the top.
      if (near && p.startsWith(`${near}/`) && folder(p.slice(near.length + 1))) m.FS.mkdirTree(`/work/${folder(p.slice(near.length + 1))}`);
      m.FS.writeFile(`/work/${p}`, data);
    }
    m.FS.chdir('/work');
    const argv = [`/bin/${program}`, ...args].map((a) => m.allocateUTF8(a));
    const at = m._malloc(4 * (argv.length + 1));
    argv.forEach((a, i) => (m.HEAP32[(at >> 2) + i] = a));
    m.HEAP32[(at >> 2) + argv.length] = 0;
    try {
      code = m._ool_main(argv.length, at);
    } catch (e) {
      if ((e as { name?: string }).name === 'ExitStatus') code = (e as { status: number }).status;
      else {
        // A program that falls over still leaves its log.
        code = 134;
        print(`${program} stopped: ${(e as Error).message}`);
      }
    }
    const left: Files = new Map();
    const walk = (dir: string) => {
      for (const name of m.FS.readdir(`/work/${dir}`)) {
        if (name === '.' || name === '..') continue;
        const p = dir + name;
        if (m.FS.isDir(m.FS.stat(`/work/${p}`).mode)) walk(`${p}/`);
        else if (making || p !== 'pdflatex.fmt') left.set(p, m.FS.readFile(`/work/${p}`));
      }
    };
    walk('');
    return { code, out, files: left, read };
  }
}
