import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { wordCountOf } from '../shared/project.js';
import { countWords } from '../shared/words.js';
import { client, signedIn, startServer, tempDirSync } from './helpers.js';

const SAMPLE = String.raw`\documentclass{article}
\usepackage{graphicx}
\title{On the Motion of Small Things}
\author{A. Person and Another Person}
\begin{document}
\maketitle

% This comment has seven words in it.
\section{Introduction}\label{sec:intro}
We study the motion of well-known particles~\cite{one,two}, as in Section~\ref{sec:method}.
It was first seen in 1827, and Schr\"odinger's r\^ole came later.
The effect isn't large: about 5\% of $E = mc^2$, or \textbf{less} than that.\footnote{Unless it is very cold.}

\subsection*{A shorter part}
\begin{itemize}
  \item The first point is \emph{important}.
  \item[b)] The second one is not.
\end{itemize}
\begin{equation}
  \label{eq:a} a = b + \text{some words}
\end{equation}
where $a$ is a number and \(b\) another one.

\begin{figure}[ht]
  \centering
  \includegraphics[width=0.8\linewidth]{plot}
  \caption[Short]{The path of one particle, over time.}
  \label{fig:a}
\end{figure}

\begin{table}
  \caption{What was measured}
  \begin{tabular}{lcc}
    Name & Value & Unit \\
    One & 2 & 3 \\
  \end{tabular}
\end{table}

\section{Method}\label{sec:method}
We used a microscope---an old one---and a {\large very large} camera.
\begin{quote}
  Nothing is as it seems.
\end{quote}
See \textit{this page} for more.
\begin{verbatim}
these words are code
\end{verbatim}
\vspace{2em}
\[ x^2 + y^2 = z^2 \]
The end of the text is near, and it was typed in \LaTeX{} by hand.

\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const template = (id: string) => {
  const dir = path.resolve('templates', id);
  return wordCountOf('main.tex', (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null));
};
const all = (c: { words: number; headers: number; captions: number }) => c.words + c.headers + c.captions;

test('the counts agree with texcount', () => {
  // What texcount 3.1.1 says, and what in it is not a word of the text.
  const known: [id: string, texcount: number, extra: number][] = [
    ['article', 45 + 6 + 11, 1], // the heading "Abstract"
    ['beamer', 26 + 3, 5], // 0.5 twice, and the 1, 2 and 3 of \item<1->
    ['blank', 3 + 1, 0],
    ['cv', 41 + 4, 1], // an e-mail address is one word
    ['ieee', 20 + 6 + 3, 1],
    ['letter', 10, 0],
    ['revtex', 32 + 6, 1 + 4], // the affiliation
    ['thesis', 49 + 6, 0],
  ];
  for (const [id, texcount, extra] of known) {
    const mine = all(template(id));
    const theirs = texcount - extra;
    assert.ok(Math.abs(mine - theirs) <= theirs * 0.03, `${id}: ${mine} here, ${theirs} by texcount`);
  }
  const s = countWords(SAMPLE);
  assert.deepEqual([s.words, s.headers, s.captions, s.math], [87, 11, 15, 5]);
});

test('the same counts as the texcount on this machine', { skip: !!spawnSync('texcount', ['-v0']).error }, () => {
  const dir = tempDirSync('ool-words-');
  fs.writeFileSync(path.join(dir, 'a.tex'), SAMPLE);
  const m = /^(\d+)\+(\d+)\+(\d+)/.exec(execFileSync('texcount', ['-brief', '-q', 'a.tex'], { cwd: dir, encoding: 'utf8' }))!;
  const theirs = Number(m[1]) + Number(m[2]) + Number(m[3]);
  assert.ok(Math.abs(all(countWords(SAMPLE)) - theirs) <= theirs * 0.03);
});

test('commands, comments, tables, code and references are not words', () => {
  const n = (s: string) => countWords(s).words;
  assert.equal(n('one % two three\ntwo'), 2);
  assert.equal(n('\\textbf{bold}face and \\emph{two words}'), 4);
  assert.equal(n('Schr\\"odinger na\\"{\\i}ve \\ss{} fa\\c{c}ade Stra\\ss e'), 5);
  assert.equal(n('See \\citep[see][p. 3]{a,b} and \\ref{x}, \\url{http://a.b}'), 2);
  assert.equal(n('\\textcolor{red}{red words} \\href{http://x.y}{a link}'), 4);
  assert.equal(n('\\begin{tabular}{ll} a & b \\end{tabular} after'), 1);
  assert.equal(n('\\begin{lstlisting}\nint x;\n\\end{lstlisting}'), 0);
  assert.equal(n('\\newcommand{\\x}{some words} text'), 1);
  assert.equal(n('a line\\\\[2pt] and 1,000.5 pages, 2020--2021'), 7);
  assert.equal(n('word 漢字 かな'), 5);
  assert.equal(n(''), 0);
  assert.deepEqual(countWords('a\\footnote{two words} \\section{A head} $x$ \\[ y \\]'), { words: 1, headers: 2, captions: 2, math: 2 });
});

test('unfinished text is counted without trouble, and a long file quickly', () => {
  for (const s of ['\\begin{', '\\textbf{a', '$a', '\\[', '\\', '\\begin{figure} \\caption{a', '\\item<', '\\section', '{{{']) countWords(s);
  const long = `${SAMPLE.slice(SAMPLE.indexOf('We study'), SAMPLE.indexOf('\\bibliographystyle'))}\n`.repeat(400);
  const t = Date.now();
  assert.ok(countWords(long).words > 30_000);
  assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  for (const unit of ['\\caption{', '$', '{', '\\begin{figure}', '\\cite{', '\\section[', '\\begin{equation}']) {
    const at = Date.now();
    countWords(unit.repeat(200_000 / unit.length));
    assert.ok(Date.now() - at < 2000, `${unit} took ${Date.now() - at} ms`);
  }
});

test('the whole paper is the sum of its files', () => {
  const files: Record<string, string> = {
    'main.tex': '\\documentclass{a}\\title{Two words}\\begin{document}One. \\input{a} % \\input{c}\n\\include{b}\\input{a}\\end{document}',
    'a.tex': 'two three',
    'b.tex': '\\chapter{Four} five',
    'c.tex': 'not here',
  };
  const w = wordCountOf('main.tex', (f) => files[f] ?? null);
  assert.deepEqual([w.words, w.headers, w.files], [4, 3, ['main.tex', 'a.tex', 'b.tex']]);
  assert.equal(w.each['a.tex'].words, 2);
});

test('a goal is kept with the project, and only people who can edit set it', async () => {
  const srv = await startServer();
  try {
    const ada = await signedIn(srv.base, 'ada');
    const { id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'thesis' });
    const url = `/api/projects/${id}`;
    assert.equal((await ada.call('GET', url)).wordGoal, null);
    await ada.call('PATCH', url, { wordGoal: { words: 4000, kind: 'limit' } });
    assert.deepEqual((await ada.call('GET', url)).wordGoal, { words: 4000, kind: 'limit' });
    for (const words of [0, 1.5, '5', 1e9]) await assert.rejects(ada.call('PATCH', url, { wordGoal: { words } }), /400/);
    await ada.call('POST', '/api/admin/users', { username: 'rev', name: 'rev', password: 'correct horse' });
    await ada.call('POST', `${url}/members`, { username: 'rev', role: 'reviewer' });
    const rev = client(srv.base);
    await rev.call('POST', '/api/login', { username: 'rev', password: 'correct horse' });
    await assert.rejects(rev.call('PATCH', url, { wordGoal: null }), /403/);
    const count = await rev.call('GET', `${url}/wordcount`);
    assert.equal(count.each['chapters/background.tex'].headers, 4);
    await ada.call('PATCH', url, { wordGoal: null });
    assert.equal((await ada.call('GET', url)).wordGoal, null);
  } finally {
    await srv.stop();
  }
});
