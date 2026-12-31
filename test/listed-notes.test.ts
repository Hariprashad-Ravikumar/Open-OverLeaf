/** Comments on the list of references, and on words that are no longer in the source, with papers set by real TeX. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { Note, NotesAnswer } from '../shared/notes.js';
import { entriesIn, entryOf } from '../shared/listed.js';
import { signedIn, startServer, type Client } from './helpers.js';
import { wordsOf, type Word } from './paper.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
});
after(() => srv.stop());

const bib = `@article{gupta2018, author={Gupta, Rajan and Jang, Yong-Chull}, title={Isovector charges of the nucleon}, journal={Phys. Rev. D}, volume={98}, pages={034503}, year={2018}}
@article{chang2018, author={Chang, C. C. and others}, title={A per-cent-level determination of the nucleon axial coupling}, journal={Nature}, volume={558}, pages={91}, year={2018}}
@article{old, author={Chang, C. C.}, title={Notes on nothing}, journal={Nature}, volume={12}, pages={91}, year={1998}}
`;
const body = `\\title{Axial charge}\\author{Priya Student}\\maketitle
\\begin{abstract}We find that the charge is 1.246(28), in line with 98 earlier values from 2018.\\end{abstract}
\\section{Introduction}
The axial charge was computed before \\cite{gupta2018,chang2018}. We use 558 configurations and 91 sources, and repeat the analysis of the group.
\\section{Conclusion}
The charge agrees with experiment\\footnote{We thank nobody at all.}, and D and N are letters.
`;
const paper = (head: string, end: string) => `${head}\n\\begin{document}\n${body}${end}\n\\end{document}\n`;
const KINDS: Record<string, [string, string?]> = {
  'the numbers of article': [paper('\\documentclass{article}\\usepackage[T1]{fontenc}', '\\bibliographystyle{unsrt}\\bibliography{refs}')],
  'natbib with names and years': [
    paper('\\documentclass{article}\\usepackage[T1]{fontenc}\\usepackage{natbib}', '\\bibliographystyle{plainnat}\\bibliography{refs}'),
  ],
  IEEEtran: [paper('\\documentclass[conference]{IEEEtran}', '\\bibliographystyle{IEEEtran}\\bibliography{refs}')],
  'biblatex with Biber': [
    paper('\\documentclass{article}\\usepackage[T1]{fontenc}\\usepackage[backend=biber]{biblatex}\\addbibresource{refs.bib}', '\\printbibliography'),
  ],
};
const revtex = `\\documentclass[aps,prd,twocolumn]{revtex4-2}
\\begin{document}
\\title{Nucleon axial charge}
\\author{Priya Student}\\affiliation{Some University}
\\begin{abstract}We find 1.246(28) and N letters.\\end{abstract}
\\maketitle
The axial charge \\cite{gupta2018,chang2018} was computed on 558 configurations with 91 sources\\footnote{A preliminary account was given at the annual conference.} in 2018.
\\bibliography{refs}
\\end{document}
`;
KINDS.RevTeX = [revtex];

async function made(files: Record<string, string>) {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' });
  const at = (p: string) => `/api/projects/${id}${p}`;
  const put = (f: string, text: string) => ada.call('PUT', at(`/upload?path=${f}`), Buffer.from(text), true);
  for (const [f, text] of Object.entries(files)) await put(f, text);
  const r = await ada.call('POST', at('/compile'), {});
  assert.equal(r.pdf, true, r.output);
  const words = wordsOf(path.join(srv.dataDir, 'builds', id, 'served', 'main.pdf'));
  return { at, put, words };
}
/** What someone gets who picks these letters with the mouse, from the `nth` time they are there. A negative one counts from the end. */
function pick(words: Word[], letters: string, nth = -1) {
  const flat = (s: string) => s.normalize('NFKC').replace(/[\s-]/g, '');
  let all = '';
  const of: number[] = [];
  words.forEach((w, i) => [...flat(w.text)].forEach((c) => ((all += c), of.push(i))));
  const places: number[] = [];
  for (let i = all.indexOf(flat(letters)); i >= 0; i = all.indexOf(flat(letters), i + 1)) places.push(i);
  const a = places.at(nth);
  assert.ok(a !== undefined, `${letters} is not on the page: ${all}`);
  const b = a + flat(letters).length;
  const read = (from: number, to: number) => {
    let out = '';
    for (let i = Math.max(0, from); i < Math.min(all.length, to); i++) out += (i > from && of[i] !== of[i - 1] ? ' ' : '') + all[i];
    return out;
  };
  const w = words[of[a]];
  return { page: w.page, x: w.x, y: w.y, quote: letters, before: `${read(a - 60, a)} `, after: ` ${read(b, b + 60)}` };
}
const add = async (p: { at: (s: string) => string }, sel: object, text = 'x') =>
  (await ada.call('POST', p.at('/notes'), { ...sel, body: text })) as { note: Note; exact: boolean; part?: boolean };
const lineOf = (key: string) => bib.split('\n').findIndex((l) => l.includes(`{${key},`)) + 1;

for (const [name, [main]] of Object.entries(KINDS))
  test(`a comment on a part of a reference stays on that reference: ${name}`, async () => {
    const p = await made({ 'main.tex': main, 'refs.bib': bib });
    const list: [string, string][] = [
      ['558', 'chang2018'],
      ['Chang', 'chang2018'],
      ['Nature', 'chang2018'],
      ['Phys. Rev. D', 'gupta2018'],
      ['034503', 'gupta2018'],
      ['Isovector charges', 'gupta2018'],
      ['nucleon axial coupling', 'chang2018'],
      ['Gupta', 'gupta2018'],
    ];
    if (!/names/.test(name)) list.push([name.startsWith('biblatex') ? '[1]' : '[2]', 'chang2018']);
    if (name === 'RevTeX') list.push(['558, 91 (2018)', 'chang2018'], ['Chang et al.', 'chang2018']);
    for (const [quote, key] of list) {
      const sel = pick(p.words, quote);
      const { note, exact } = await add(p, sel);
      assert.deepEqual([quote, exact, note.file, note.line, note.quote], [quote, true, 'refs.bib', lineOf(key), quote]);
      assert.equal(note.words.replace(/[^\p{L}\p{N}]/gu, ''), quote.replace(/[^\p{L}\p{N}]/gu, ''));
      // The mark stands on the lines of this entry. Biber's list doesn't say where they are.
      if (name.startsWith('biblatex')) assert.deepEqual(note.boxes, []);
      else
        assert.ok(note.boxes.length && note.boxes.length < 7 && note.boxes.some((b) => Math.abs(b.v - sel.y) < 12), JSON.stringify([quote, note.boxes, sel]));
    }
    // A point between its words, or between two of its lines, is on that reference as well.
    if (!name.startsWith('biblatex'))
      for (const down of [0, 4]) {
        const { x, y, page } = pick(p.words, 'axial coupling');
        const { note } = await add(p, { page, x, y: y + down });
        assert.deepEqual([note.file, note.line], ['refs.bib', lineOf('chang2018')], `${down} lower`);
        assert.match(note.quote, /^C\. ?C\. Chang/);
      }
    // The same words in the text are still found in the text.
    const { note } = await add(p, pick(p.words, '558', 0));
    assert.deepEqual([note.file, note.quote, note.words], ['main.tex', '558', '558']);
    // A change that is suggested there opens the entry and nothing else.
    const q = (sel: object) => p.at(`/paragraph?${new URLSearchParams(Object.entries(sel).map(([k, v]) => [k, String(v)]))}`);
    const par = await ada.call('GET', q(pick(p.words, '034503')));
    assert.deepEqual([par.file, par.text, par.text.slice(par.words.from, par.words.to)], ['refs.bib', bib.split('\n')[0], '034503']);
    // Exported notes have the words that were chosen.
    const md = String(await ada.call('GET', p.at('/notes.md')));
    assert.match(md, /^> Nature$/m);
    assert.doesNotMatch(md, /articlechang/);
  });

test('a footnote that RevTeX prints in the list is found in the text, and words of an entry that is gone get no place', async () => {
  const p = await made({ 'main.tex': revtex, 'refs.bib': bib });
  const note = (await add(p, pick(p.words, 'A preliminary account'))).note;
  assert.deepEqual([note.file, note.quote], ['main.tex', 'A preliminary account']);
  await p.put('refs.bib', bib.split('\n')[0]);
  const lost = await add(p, pick(p.words, 'nucleon axial coupling'));
  assert.deepEqual([lost.exact, lost.note.file, lost.note.line, lost.note.quote, lost.note.boxes], [false, null, null, 'nucleon axial coupling', []]);
});

test('one entry is chosen only when no other one fits as well', () => {
  const list = entriesIn(`\\begin{thebibliography}{2}
\\bibitem[Smith(2001)]{a}
J.~Smith.
\\newblock {\\em Waves of water}. Springer, 2001.
\\bibitem[Smith(2002)]{b}
J.~Smith.
\\newblock {\\em Waves of light}. Springer, 2002.
\\end{thebibliography}`);
  const which = (before: string, quote: string, after: string) => entryOf(list, { before, quote, after })?.entry.key ?? null;
  assert.equal(which('J. Smith. ', 'Waves', ' of light. Springer, 2002.'), 'b');
  assert.equal(which('J. Smith. ', 'Waves', ' of water. Springer, 2001. J. Smith. Waves of light. Springer, 2002.'), 'a');
  assert.equal(which('Waves of water. Springer, 2001. ', 'J. Smith.', ' Waves of light. Springer, 2002.'), null, 'the edge of two entries');
  assert.equal(which('', 'Springer', ''), null);
  assert.equal(entryOf(list, { before: 'Waves of water. Springer, 2001. ', quote: 'J. Smith.', after: ' Waves of light.' }, [list[1]])?.entry.key, 'b');
});

test('words that somebody deleted or changed since the pages were made keep to their spot, and say so', async () => {
  const text = 'The first paragraph is about tea.\n\nThis paragraph will go away.\n\nThe third paragraph is about coffee, and this is that.';
  const whole = (t: string) => `\\documentclass{article}\n\\begin{document}\n${t}\n\\end{document}\n`;
  const p = await made({ 'main.tex': whole(text) });
  await p.put('main.tex', whole(`A new line.\n\n${text.replace('This paragraph will go away.\n\n', '').replace('coffee', 'cocoa')}`));
  const gone = await add(p, pick(p.words, 'This paragraph will go'));
  assert.deepEqual([gone.exact, gone.note.quote, gone.note.moved, gone.note.words], [false, 'This paragraph will go', true, '']);
  const changed = (await add(p, pick(p.words, 'coffee'))).note;
  assert.deepEqual([changed.quote, changed.moved], ['coffee', true]);
  const there = await add(p, pick(p.words, 'about tea'));
  assert.deepEqual([there.exact, there.note.quote, there.note.moved, there.note.line], [true, 'about tea', undefined, 5]);
  const list = (await ada.call<NotesAnswer>('GET', p.at('/notes'))).notes;
  assert.ok(list.find((n) => n.id === gone.note.id)!.moved);
  assert.match(String(await ada.call('GET', p.at('/notes.md'))), /^> This paragraph will go$/m);
  await assert.rejects(
    ada.call('GET', p.at(`/paragraph?${new URLSearchParams(Object.entries(pick(p.words, 'This paragraph will go')).map(([k, v]) => [k, String(v)]))}`)),
    /404/,
  );
});

test('a selection with a footnote mark in it keeps its own words', async () => {
  const p = await made({
    'main.tex':
      '\\documentclass{article}\n\\begin{document}\nWe go on with improved statistics\\footnote{A preliminary account was given at the annual conference.} and a more careful analysis.\n\\end{document}\n',
  });
  const { note, exact } = await add(p, pick(p.words, 'improved statistics1 and a more careful'));
  assert.deepEqual([exact, note.line, note.quote], [true, 3, 'improved statistics1 and a more careful']);
  // Written beside the source, it is about the text too, and not about the footnote.
  assert.doesNotMatch(note.words + note.quote, /preliminary/);
});
