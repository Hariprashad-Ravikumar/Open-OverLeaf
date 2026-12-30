import { StreamLanguage, indentUnit } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { EditorSelection, type Extension } from '@codemirror/state';
import { EditorView, keymap, type KeyBinding } from '@codemirror/view';
import type { Symbols } from '../api';
import { searchCitations } from '../../../shared/bibtex';

export const latexLanguage = StreamLanguage.define({
  ...stex,
  languageData: { commentTokens: { line: '%' }, closeBrackets: { brackets: ['(', '[', '{', '$'] } },
});

const ENVIRONMENTS = [
  'document',
  'abstract',
  'figure',
  'figure*',
  'table',
  'table*',
  'tabular',
  'tabularx',
  'array',
  'equation',
  'equation*',
  'align',
  'align*',
  'aligned',
  'gather',
  'gather*',
  'multline',
  'multline*',
  'split',
  'cases',
  'pmatrix',
  'bmatrix',
  'vmatrix',
  'matrix',
  'itemize',
  'enumerate',
  'description',
  'center',
  'flushleft',
  'flushright',
  'quote',
  'quotation',
  'verbatim',
  'lstlisting',
  'minted',
  'minipage',
  'tikzpicture',
  'frame',
  'block',
  'columns',
  'column',
  'theorem',
  'lemma',
  'proof',
  'definition',
  'corollary',
  'proposition',
  'remark',
  'example',
  'thebibliography',
  'subfigure',
  'appendix',
  'landscape',
  'algorithm',
  'algorithmic',
  'eqnarray',
  'longtable',
];

const SNIPPETS: [string, string, string][] = [
  ['\\section', '\\section{${title}}', 'Section heading'],
  ['\\subsection', '\\subsection{${title}}', 'Subsection heading'],
  ['\\subsubsection', '\\subsubsection{${title}}', ''],
  ['\\chapter', '\\chapter{${title}}', 'Chapter heading'],
  ['\\paragraph', '\\paragraph{${title}}', ''],
  ['\\textbf', '\\textbf{${text}}', 'Bold'],
  ['\\textit', '\\textit{${text}}', 'Italic'],
  ['\\emph', '\\emph{${text}}', 'Emphasis'],
  ['\\underline', '\\underline{${text}}', ''],
  ['\\texttt', '\\texttt{${text}}', 'Monospace'],
  ['\\textsc', '\\textsc{${text}}', 'Small caps'],
  ['\\frac', '\\frac{${num}}{${den}}', 'Fraction'],
  ['\\sqrt', '\\sqrt{${x}}', 'Square root'],
  ['\\sum', '\\sum_{${i=1}}^{${n}}', 'Sum'],
  ['\\int', '\\int_{${a}}^{${b}}', 'Integral'],
  ['\\prod', '\\prod_{${i=1}}^{${n}}', 'Product'],
  ['\\lim', '\\lim_{${x \\to 0}}', 'Limit'],
  ['\\mathbf', '\\mathbf{${x}}', 'Bold math'],
  ['\\mathrm', '\\mathrm{${x}}', 'Upright math'],
  ['\\mathcal', '\\mathcal{${X}}', 'Calligraphic'],
  ['\\mathbb', '\\mathbb{${R}}', 'Blackboard bold'],
  ['\\left(', '\\left( ${} \\right)', 'Scaled parentheses'],
  ['\\label', '\\label{${name}}', 'Label for \\ref'],
  ['\\ref', '\\ref{${label}}', 'Reference'],
  ['\\eqref', '\\eqref{${label}}', 'Equation reference'],
  ['\\cite', '\\cite{${key}}', 'Citation'],
  ['\\citep', '\\citep{${key}}', 'Parenthetical citation'],
  ['\\citet', '\\citet{${key}}', 'Textual citation'],
  ['\\footnote', '\\footnote{${text}}', 'Footnote'],
  ['\\url', '\\url{${https://}}', ''],
  ['\\href', '\\href{${url}}{${text}}', 'Link'],
  ['\\includegraphics', '\\includegraphics[width=${0.8}\\linewidth]{${file}}', 'Image'],
  ['\\caption', '\\caption{${text}}', ''],
  ['\\input', '\\input{${file}}', 'Insert another file'],
  ['\\include', '\\include{${file}}', 'Include a chapter file'],
  ['\\usepackage', '\\usepackage{${package}}', ''],
  ['\\newcommand', '\\newcommand{\\${name}}[${1}]{${definition}}', 'Define a macro'],
  ['\\renewcommand', '\\renewcommand{\\${name}}{${definition}}', ''],
  ['\\item', '\\item ${}', 'List item'],
  ['\\bibliography', '\\bibliography{${references}}', ''],
  ['\\bibliographystyle', '\\bibliographystyle{${plain}}', ''],
  ['\\maketitle', '\\maketitle', ''],
  ['\\tableofcontents', '\\tableofcontents', ''],
  ['\\documentclass', '\\documentclass{${article}}', ''],
  ['\\hline', '\\hline', ''],
  ['\\toprule', '\\toprule', ''],
  ['\\midrule', '\\midrule', ''],
  ['\\bottomrule', '\\bottomrule', ''],
  ['\\vspace', '\\vspace{${1em}}', ''],
  ['\\hspace', '\\hspace{${1em}}', ''],
  ['\\newpage', '\\newpage', ''],
  ['\\clearpage', '\\clearpage', ''],
  ['\\centering', '\\centering', ''],
  ['\\noindent', '\\noindent', ''],
  ['\\today', '\\today', ''],
  ['\\cref', '\\cref{${label}}', 'cleveref reference'],
  ['\\autoref', '\\autoref{${label}}', 'hyperref reference'],
  ['\\pageref', '\\pageref{${label}}', ''],
  ['\\textcite', '\\textcite{${key}}', 'biblatex'],
  ['\\parencite', '\\parencite{${key}}', 'biblatex'],
  ['\\addbibresource', '\\addbibresource{${references.bib}}', 'biblatex'],
  ['\\printbibliography', '\\printbibliography', 'biblatex'],
];

const PLAIN = [
  'alpha',
  'beta',
  'gamma',
  'delta',
  'epsilon',
  'varepsilon',
  'zeta',
  'eta',
  'theta',
  'vartheta',
  'iota',
  'kappa',
  'lambda',
  'mu',
  'nu',
  'xi',
  'pi',
  'rho',
  'sigma',
  'tau',
  'upsilon',
  'phi',
  'varphi',
  'chi',
  'psi',
  'omega',
  'Gamma',
  'Delta',
  'Theta',
  'Lambda',
  'Xi',
  'Pi',
  'Sigma',
  'Phi',
  'Psi',
  'Omega',
  'partial',
  'nabla',
  'infty',
  'cdot',
  'cdots',
  'ldots',
  'dots',
  'times',
  'pm',
  'mp',
  'leq',
  'geq',
  'neq',
  'approx',
  'equiv',
  'sim',
  'simeq',
  'propto',
  'in',
  'notin',
  'subset',
  'subseteq',
  'cup',
  'cap',
  'forall',
  'exists',
  'to',
  'rightarrow',
  'leftarrow',
  'Rightarrow',
  'Leftrightarrow',
  'mapsto',
  'langle',
  'rangle',
  'hbar',
  'ell',
  'dagger',
  'otimes',
  'oplus',
  'quad',
  'qquad',
  'hat',
  'bar',
  'vec',
  'dot',
  'ddot',
  'tilde',
  'overline',
  'underbrace',
  'overbrace',
  'operatorname',
  'text',
  'displaystyle',
  'limits',
  'sin',
  'cos',
  'tan',
  'log',
  'ln',
  'exp',
  'det',
  'max',
  'min',
  'sup',
  'inf',
  'arg',
  'small',
  'large',
  'Large',
  'footnotesize',
  'normalsize',
  'tiny',
  'huge',
  'linewidth',
  'textwidth',
  'columnwidth',
  'smallskip',
  'medskip',
  'bigskip',
  'par',
  'appendix',
  'frontmatter',
  'mainmatter',
  'backmatter',
];

const PACKAGES = [
  'amsmath',
  'amssymb',
  'amsthm',
  'mathtools',
  'graphicx',
  'hyperref',
  'cleveref',
  'geometry',
  'booktabs',
  'tabularx',
  'xcolor',
  'tikz',
  'pgfplots',
  'siunitx',
  'natbib',
  'biblatex',
  'babel',
  'inputenc',
  'fontenc',
  'lmodern',
  'microtype',
  'caption',
  'subcaption',
  'float',
  'listings',
  'minted',
  'algorithm',
  'algpseudocode',
  'enumitem',
  'fancyhdr',
  'setspace',
  'multirow',
  'longtable',
  'physics',
  'braket',
  'bm',
  'url',
  'csquotes',
  'xspace',
  'todonotes',
  'lipsum',
  'parskip',
  'titlesec',
  'tocbibind',
  'appendix',
  'pdfpages',
  'wrapfig',
  'slashed',
];

const commandCompletions: Completion[] = [
  ...SNIPPETS.map(([label, tpl, detail]) => snippetCompletion(tpl, { label, detail, type: 'function', boost: 2 })),
  ...PLAIN.map((c) => ({ label: `\\${c}`, type: 'keyword' })),
];

export interface SymbolSource {
  get(): Symbols | null;
}

/** What is being typed inside a \\cite{...}, or null elsewhere. */
export function citeArgument(ctx: CompletionContext): { query: string; from: number } | null {
  const line = ctx.state.doc.lineAt(ctx.pos);
  const typed = /\\[A-Za-z]*cite[A-Za-z]*\*?(?:\[[^\]]*\])*\{([^{}]*)$/i.exec(line.text.slice(0, ctx.pos - line.from))?.[1];
  if (typed === undefined) return null;
  const query = typed.slice(typed.lastIndexOf(',') + 1).trimStart();
  return { query, from: ctx.pos - query.length };
}

/** Autocomplete for commands, environments, labels, citations, files and packages. */
export function latexCompletions(symbols: SymbolSource) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    const sym = symbols.get();

    // Inside \cmd{...}: complete the argument.
    const arg = /\\([A-Za-z]+)\*?(?:\[[^\]]*\])?\{([^{}]*)$/.exec(before);
    if (arg) {
      const cmd = arg[1];
      const typed = arg[2];
      const lastComma = typed.lastIndexOf(',');
      const from = ctx.pos - (typed.length - lastComma - 1);
      let options: Completion[] = [];
      if (/^(ref|eqref|cref|Cref|autoref|pageref|vref|nameref)$/.test(cmd)) {
        options = (sym?.labels ?? []).map((l) => ({ label: l.name, detail: `${l.file}:${l.line}`, type: 'variable' }));
      } else if (/cite|^(nocite)$/i.test(cmd)) {
        // Search authors, titles and years too, not only keys. The search ranks, so CodeMirror must not filter again.
        const query = typed.slice(lastComma + 1);
        options = searchCitations(sym?.cites ?? [], query, 60).map((c, i) => ({
          label: c.key,
          detail: [c.authors, c.year].filter(Boolean).join(' '),
          info: c.title ? `${c.title}${c.venue ? `. ${c.venue}` : ''}` : undefined,
          type: 'constant',
          boost: 60 - i,
        }));
        const lead = /^\s*/.exec(query)![0].length;
        return { from: from + lead, options, filter: false };
      } else if (cmd === 'begin' || cmd === 'end') {
        if (cmd === 'begin') {
          const envs = [...new Set([...ENVIRONMENTS, ...(sym?.environments ?? [])])];
          options = envs.map((env) => ({
            label: env,
            type: 'type',
            apply: (view: EditorView, _c: Completion, from: number, to: number) => {
              const indent = /^\s*/.exec(line.text)?.[0] ?? '';
              const after = view.state.sliceDoc(to, to + 1) === '}' ? 1 : 0;
              const insert = `${env}}\n${indent}  \n${indent}\\end{${env}}`;
              view.dispatch({
                changes: { from, to: to + after, insert },
                selection: EditorSelection.cursor(from + env.length + 2 + indent.length + 2),
              });
            },
          }));
        } else {
          options = [...ENVIRONMENTS, ...(sym?.environments ?? [])].map((e) => ({ label: e, type: 'type' }));
        }
      } else if (/^(includegraphics|input|include|subfile|bibliography|addbibresource|lstinputlisting|includepdf|import)$/.test(cmd)) {
        const files = sym?.files ?? [];
        const want =
          cmd === 'includegraphics'
            ? /\.(png|jpe?g|pdf|eps|svg)$/i
            : cmd === 'bibliography' || cmd === 'addbibresource'
              ? /\.bib$/i
              : cmd === 'includepdf'
                ? /\.pdf$/i
                : /\.(tex|ltx)$/i;
        options = files
          .filter((f) => want.test(f))
          .map((f) => ({ label: cmd === 'input' || cmd === 'include' || cmd === 'bibliography' ? f.replace(/\.(tex|bib)$/, '') : f, type: 'text' }));
      } else if (cmd === 'usepackage' || cmd === 'RequirePackage') {
        options = PACKAGES.map((p) => ({ label: p, type: 'namespace' }));
      } else if (cmd === 'documentclass') {
        options = ['article', 'report', 'book', 'beamer', 'letter', 'memoir', 'revtex4-2', 'amsart', 'scrartcl', 'scrreprt', 'standalone'].map((c) => ({
          label: c,
          type: 'class',
        }));
      } else return null;
      return { from, options, validFor: /^[^,}]*$/ };
    }

    const word = ctx.matchBefore(/\\[A-Za-z@]*/);
    if (!word || (word.from === word.to && !ctx.explicit)) return null;
    const custom: Completion[] = (sym?.commands ?? []).map((c) => ({ label: `\\${c}`, type: 'function', detail: 'yours' }));
    return { from: word.from, options: [...commandCompletions, ...custom], validFor: /^\\[A-Za-z@]*$/ };
  };
}

function wrapWith(cmd: string) {
  return (view: EditorView) => {
    const changes = view.state.changeByRange((range) => {
      const text = view.state.sliceDoc(range.from, range.to);
      const insert = `\\${cmd}{${text}}`;
      return {
        changes: { from: range.from, to: range.to, insert },
        range: range.empty ? EditorSelection.cursor(range.from + cmd.length + 2) : EditorSelection.range(range.from, range.from + insert.length),
      };
    });
    view.dispatch(view.state.update(changes, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

export function latexKeymap(onCompile: () => void, onComment: () => void): Extension {
  const bindings: KeyBinding[] = [
    { key: 'Mod-Enter', run: () => (onCompile(), true), preventDefault: true },
    { key: 'Mod-s', run: () => (onCompile(), true), preventDefault: true },
    { key: 'Mod-b', run: wrapWith('textbf') },
    { key: 'Mod-i', run: wrapWith('textit') },
    { key: 'Mod-Shift-c', run: () => (onComment(), true) },
  ];
  return [keymap.of(bindings), indentUnit.of('  ')];
}

export interface OutlineItem {
  level: number;
  title: string;
  line: number;
}

const LEVELS: Record<string, number> = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5 };

export function parseOutline(text: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const lines = text.split('\n');
  lines.forEach((l, i) => {
    const code = l.replace(/(^|[^\\])%.*$/, '$1');
    const m = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(code);
    if (m)
      items.push({
        level: LEVELS[m[1]],
        title:
          m[2]
            .replace(/\\[a-zA-Z]+\s*/g, '')
            .replace(/[{}$]/g, '')
            .trim() || '(untitled)',
        line: i + 1,
      });
    else {
      const frame = /\\begin\{frame\}(?:\[[^\]]*\])?\{([^}]*)\}/.exec(code);
      if (frame) items.push({ level: 4, title: frame[1].trim() || '(frame)', line: i + 1 });
    }
  });
  return items;
}
