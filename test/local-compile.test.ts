/** Compiling in the edition without a server: who waits for whom, and what a preview may show. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8 } from 'fflate';
import { Backend, type Compiler } from '../client/src/local/backend';
import { memoryStore } from '../client/src/local/store';
import { latexmk, type Built } from '../client/src/local/tex/latexmk';

const MAIN = '\\documentclass{book}\\begin{document}\\include{one}\\include{two}\\end{document}';
class Fake implements Compiler {
  jobs: Parameters<Compiler['compile']>[0][] = [];
  now = 0;
  pdf = true;
  async compile(job: Parameters<Compiler['compile']>[0]): Promise<Built> {
    assert.equal(++this.now, 1, 'TeX runs once at a time');
    this.jobs.push(job);
    await new Promise((r) => setTimeout(r, 5));
    this.now--;
    const log = this.pdf ? 'Output written on main.pdf (2 pages, 100 bytes).' : 'main.tex:1: Undefined control sequence.\nl.1 \\nope\n';
    const part = job.only?.replace('.tex', '') ?? null;
    return { pdf: this.pdf ? strToU8('%PDF') : null, synctex: null, log, blg: '', output: '', aux: new Map(), read: ['main.tex'], part };
  }
  stop() {}
}
async function start() {
  const tex = new Fake();
  const files = { 'main.tex': MAIN, 'one.tex': 'One', 'two.tex': 'Two' };
  const b = await Backend.start(memoryStore(), tex, [{ id: 'blank', name: 'Blank', description: '', group: '', main: 'main.tex', files }], '1');
  return { tex, call: <T = any>(method: string, url: string, body?: unknown) => b.handle(method, url, body) as Promise<T> };
}

test('people who press Compile again and again wait for one more run, and a preview has its own', async () => {
  const s = await start();
  const { id } = await s.call('POST', '/api/projects', { name: 'Busy', template: 'blank' });
  const compile = (body = {}) => s.call('POST', `/api/projects/${id}/compile`, body);
  const before = s.tex.jobs.length;
  const all = await Promise.all([compile(), compile(), compile(), compile(), compile()]);
  assert.equal(s.tex.jobs.length - before, 2, 'the one that ran, and one with everything typed since');
  assert.equal(new Set(all.slice(1).map((r) => r.buildId)).size, 1);
  assert.notEqual(all[0].buildId, all[1].buildId);
  const parts = await Promise.all([compile(), compile({ draft: true }), compile({ draft: true }), compile({ draft: true })]);
  assert.deepEqual([parts[0].draft ?? false, parts[1].draft, parts[3].draft], [false, true, true]);
  assert.equal(s.tex.jobs.length - before, 4, 'the draft that ran, and one more');
});

test('a preview that fails shows no pages of another one', async () => {
  const s = await start();
  const { id } = await s.call('POST', '/api/projects', { name: 'Kinds', template: 'blank' });
  const p = `/api/projects/${id}`;
  const compile = (body = {}) => s.call('POST', `${p}/compile`, body);
  assert.equal((await compile({ only: 'one.tex' })).pdf, true);
  s.tex.pdf = false;
  assert.equal((await compile({ only: 'one.tex' })).pdf, true, 'the last good pages of this chapter');
  assert.equal((await compile({ only: 'two.tex' })).pdf, false);
  assert.equal((await compile({ draft: true })).pdf, false);
  await assert.rejects(s.call('GET', `${p}/output.pdf?part=1`), /No PDF yet/);
});

test('the chapter preview in the browser runs TeX once when that is enough', async () => {
  const run = async (log: string) => {
    let runs = 0;
    const engine = {
      has: () => true,
      async run(_p: string, _a: string[], files: Map<string, Uint8Array>) {
        runs++;
        // The bookmarks of one chapter are never those of the whole paper.
        const made: [string, Uint8Array][] = [
          ['main.pdf', strToU8('%PDF')],
          ['main.log', strToU8(runs === 1 ? log : '')],
          ['main.out', strToU8(`only one ${runs}`)],
        ];
        return { code: 0, out: '', files: new Map([...files, ...made]), read: new Set<string>() };
      },
    };
    const files = new Map([
      ['main.tex', strToU8('\\documentclass{book}\\begin{document}\\include{one}\\end{document}')],
      ['one.tex', strToU8('x')],
    ]);
    const built = await latexmk(engine as any, { files, main: 'main.tex', aux: new Map([['main.out', strToU8('all')]]), only: 'one.tex' });
    return [built.part, runs];
  };
  assert.deepEqual(await run('Package rerunfilecheck Warning: File `main.out has changed. Rerun to get outlines right'), ['one', 1]);
  assert.deepEqual(await run('LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.'), ['one', 2]);
});
