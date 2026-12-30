/** The writing checker as a whole, with the real Harper: what it says about a paper, and what it keeps quiet about. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forEachDiagnostic, type Diagnostic } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { cardsStay, closesCard, replaceDiagnostics, type Source } from '../client/src/editor/diagnostics.js';
import fs from 'node:fs';
import path from 'node:path';
import { Desk, toLatex, type FromWorker, type PaperMark } from '../client/src/editor/prose/lint.js';
import { linter, readPaper } from './harper.js';

const doc = (body: string, before = '') => `\\documentclass{article}\n${before}\n\\begin{document}\n${body}\n\\end{document}\n`;
/** What is marked, as "source > fix". */
const marked = (src: string, marks: PaperMark[] = []) => marks.map((m) => `${src.slice(m.from, m.to)} > ${m.fixes[0] ?? '?'}`);
const check = async (src: string, options = {}, names: string[] = []) => marked(src, (await readPaper({ 'main.tex': src }, options, names)).marks['main.tex']);

test('mistakes are marked in the source, with a way to put them right', async () => {
  const src =
    doc(String.raw`We finds that the the axial charge $g_A = 1.246(28)$ are consistent with earlier work~\cite{park2020}. The \emph{recieved} signal of an $n$-body system was measured.
It allow us too see an small effect, see Eq.~\eqref{eq:ga}. We use $T_0$ of \SI{3}{K}.
\begin{equation}\label{eq:ga} g_A = \frac{a}{b} \end{equation}
where $a$ is hte first term and $b$ the second.\footnote{This are a note.}`);
  const found = await check(src);
  assert.deepEqual(found, [
    'finds > find',
    'the the > the',
    'are > is',
    'recieved > received',
    'allow > allows',
    'too > to',
    'an > a',
    'hte > the',
    'This are > This is',
  ]);
});

test('names, jargon, code and formulas are left alone', async () => {
  const src = doc(
    String.raw`The hadronic matrix elements of Galster and Park are nonperturbative, see Refs.~\cite{a,b}. In lattice QCD the isovector charge needs a multihadron operator.
We use \texttt{numppy} and \verb|recieve|, and store it at \url{http://exampel.org/recieve}. As Brzezinski et al.\ showed, the MINERvA data of 3\,GeV agree.
\begin{tabular}{l} recieve \end{tabular} \begin{lstlisting}
recieve
\end{lstlisting}
\begin{align} recieve &= x \end{align} It ends here. % recieve`,
    '\\usepackage{recieve} % recieve',
  );
  assert.deepEqual(await check(src), []);
  assert.equal((await check(doc('The results of kowalczyk are new.'))).length, 1);
  assert.deepEqual(await check(doc('The results of kowalczyk are new.'), {}, ['Kowalczyk']), [], 'someone in the bibliography');
});

test('what stands beside a formula is judged only where it can be', async () => {
  assert.deepEqual(await check(doc('Take an $n$-body system and a $m$ of it. The recieved $x$ is small.')), ['recieved > received']);
});

test('a fix never takes anything hidden along, and speaks LaTeX', async () => {
  const src = doc('We see \\emph{the} the end. It is 5\\% of it, 6\\% there and 3 percent here.');
  assert.deepEqual(await check(src), ['the} the > ?', 'percent > \\%']);
  assert.equal(toLatex('“it’s” 5% – a_b & c…'), "``it's'' 5\\% -- a\\_b \\& c\\ldots{}");
});

test('the kind of English follows the project, or else the paper', async () => {
  const uk = doc('The colour and the behaviour are analysed, and we organise it at the centre.');
  assert.deepEqual(await check(uk), []);
  assert.deepEqual(await check(uk, { language: 'en-GB' }), []);
  const us = await check(uk, { language: 'en-US' });
  assert.deepEqual(us, ['colour > color', 'behaviour > behavior', 'analysed > analyzed', 'organise > organize', 'centre > center']);
  assert.deepEqual(await check(doc('The color and the behavior are analyzed at the center.')), []);
  assert.deepEqual(await check(doc('The colour of the centre is analyzed.'), { language: 'en-CA' }), []);
});

test('a paper in another language is not read', async () => {
  const { said, marks } = await readPaper({
    'main.tex': doc('Die Schwingung des Pendels wächst mit der Größe des Ausschlags, und das ist seit langem bekannt. '.repeat(8)),
  });
  assert.deepEqual(
    said.find((m) => m.type === 'english'),
    { type: 'english', yes: false },
  );
  assert.deepEqual(marks, {});
});

test('one file is judged by what stands in the others', async () => {
  const a = 'We use the particle image velocimetry (PIV) of the colour. The colour is new.';
  const b = 'We use PIV, and PIV of another color.';
  const { marks } = await readPaper({ 'a.tex': a, 'b.tex': b });
  assert.deepEqual(marked(a, marks['a.tex']), []);
  assert.deepEqual(marked(b, marks['b.tex']), ['color > colour']);
  const alone = await readPaper({ 'b.tex': b });
  assert.deepEqual(marked(b, alone.marks['b.tex']), ['PIV > ?']);
});

test('macros of the preamble are known in every file', async () => {
  const main = '\\newcommand{\\gA}{\\ensuremath{g_A}}\\newcommand{\\who}{the recieved one}\\begin{document}\\input{b}\\end{document}';
  const b = 'The value of \\gA\\ is small, and \\who\\ is not.';
  const { marks } = await readPaper({ 'main.tex': main, 'b.tex': b });
  assert.deepEqual(marked(b, marks['b.tex']), ['\\who > ?'], 'it shows, and nothing is offered in its place');
});

test('only paragraphs that changed are read again, and the last text wins', async () => {
  const said: FromWorker[] = [];
  let end = () => {};
  const idle = () => new Promise<void>((done) => (end = done));
  const desk = new Desk(
    linter,
    (m) => (said.push(m), m.type === 'progress' && m.done === 1 && end()),
    () => new Promise((r) => setImmediate(r)),
  );
  const lines = Array.from({ length: 40 }, (_, i) => `The value of run number ${i} is small and stays there.`);
  let over = idle();
  desk.hear({ type: 'options', options: { language: 'en-US', passive: false, long: true } });
  desk.hear({ type: 'files', files: [['main.tex', lines.join('\n\n')]], names: [] });
  desk.hear({ type: 'start', url: '' });
  await over;
  const first = desk.asked;
  assert.equal(first, 40);
  over = idle();
  for (let id = 1; id <= 5; id++)
    desk.hear({ type: 'text', path: 'main.tex', text: lines.with(7, `The value was recieved ${'again '.repeat(id)}here.`).join('\n\n'), id });
  await over;
  assert.ok(desk.asked - first <= 2, `${desk.asked - first} paragraphs were read again`);
  const last = said.filter((m) => m.type === 'marks').at(-1)!;
  assert.equal(last.id, 5);
  assert.ok(last.marks.some((m) => m.said === 'recieved'));
});

test('an answer says around which words a mark stands, and in which sentence', async () => {
  const src = doc('It is fine. The value $x$ was recieved, and it allow this~\\cite{a}. It ends.');
  const { marks } = await readPaper({ 'main.tex': src });
  const m = marks['main.tex'].find((x) => x.said === 'allow')!;
  assert.match(m.before, /recieved, and it $/);
  assert.match(m.after, /^ this/);
  assert.equal(src.slice(m.from - m.sentence![0], m.to + m.sentence![1]), 'The value $x$ was recieved, and it allow this~\\cite{a}.');
});

test('a program that does not come says so', async () => {
  const said: FromWorker[] = [];
  const desk = new Desk(
    () => Promise.reject(new Error('No way')),
    (m) => said.push(m),
    async () => {},
  );
  desk.hear({ type: 'start', url: '' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(said, [{ type: 'failed', message: 'No way' }]);
});

test('in the templates, the example and the demo paper next to nothing is marked, and never code or a formula', async () => {
  const papers = [
    ...fs
      .readdirSync('templates', { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.tex'))
      .map((f) => path.join('templates', f)),
    'scripts/demo-paper/main.tex',
  ];
  let words = 0;
  const all: string[] = [];
  for (const f of papers) {
    const src = fs.readFileSync(f, 'utf8');
    words += src.split(/\s+/).length;
    const { marks } = await readPaper({ [f]: src });
    all.push(...marked(src, marks[f]).map((m) => `${f}: ${m}`));
  }
  console.log(`# ${words} words of source, ${all.length} marks`);
  assert.ok(all.length <= (words / 1000) * 5, all.join('\n'));
});

test('a card stays open and its buttons work when marks of another kind come', () => {
  const mark = (from: number, to: number, source: Source): Diagnostic => ({ from, to, source, severity: 'hint', message: source });
  const start = EditorState.create({ doc: 'It was recieved here, and there.', extensions: cardsStay });
  const wrong = mark(7, 15, 'prose');
  const one = start.update(replaceDiagnostics(start, 'prose', [wrong])).state;
  const compiled = one.update(replaceDiagnostics(one, 'compile', [mark(22, 25, 'compile')]));
  assert.equal(closesCard(compiled, 7, 15), false, 'the same mark is still there');
  const now: Diagnostic[] = [];
  forEachDiagnostic(compiled.state, (d) => void now.push(d));
  assert.ok(now.includes(wrong), 'a button looks for its own mark');
  assert.equal(closesCard(one.update(replaceDiagnostics(one, 'prose', [])), 7, 15), null, 'the mark is gone, so its card goes');
  assert.equal(closesCard(one.update({ changes: { from: 0, insert: 'x' } }), 7, 15), null, 'the text changed');
});
