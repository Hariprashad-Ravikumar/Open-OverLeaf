import katex from 'katex';
import 'katex/dist/katex.min.css';
import { closeOf } from '../../../shared/latex';

/** Draws small pieces of LaTeX as page elements: formulas, and text with its bold, italics and symbols. */
export const el = (tag: string, cls: string, text = '') => {
  const n = document.createElement(tag);
  n.className = cls;
  n.textContent = text;
  return n;
};

export const STYLE: Record<string, string> = { textbf: 'v-b', textit: 'v-i', emph: 'v-i', underline: 'v-u', texttt: 'v-tt', textsc: 'v-sc', textsl: 'v-i' };

const mathCache = new Map<string, string>();
let mathMacros = '';
export function math(tex: string, display: boolean, macros: Record<string, string>): HTMLElement {
  const box = el(display ? 'div' : 'span', display ? 'v-math-block' : 'v-math');
  const known = JSON.stringify(macros);
  if (known !== mathMacros) {
    mathCache.clear();
    mathMacros = known;
  }
  const key = `${display}${tex}`;
  let html = mathCache.get(key);
  if (html === undefined) {
    const clean = tex.replace(/\\label\s*\{[^}]*\}/g, '').replace(/\\(?:nonumber|notag)\b/g, '');
    html = katex.renderToString(clean, { displayMode: display, throwOnError: false, macros: { ...macros }, strict: 'ignore', trust: false, maxExpand: 500 });
    if (mathCache.size > 3000) mathCache.clear();
    mathCache.set(key, html);
  }
  // KaTeX builds this from the formula with trust off, so it holds no links, scripts or outside content.
  box.innerHTML = html;
  return box;
}

export const tidy = (s: string) =>
  s
    .replace(/\\(?:textbf|textit|emph|texttt|textsc|underline|thanks)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\s*\\and\b\s*/g, ', ')
    .replace(/\\\\(?:\[[^\]]*\])?/g, ' ')
    .replace(/\\today\b/g, new Date().toLocaleDateString(undefined, { dateStyle: 'long' }))
    .replace(/\\([%&_#$])/g, '$1')
    .replace(/\\[A-Za-z]+\*?/g, '')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** A caption or the text of a cell, with its formulas drawn and simple formatting shown. */
export function rich(text: string, macros: Record<string, string>): Node[] {
  const out: Node[] = [];
  let plain = '';
  const flush = () => {
    if (plain) out.push(document.createTextNode(plain));
    plain = '';
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const open = /^(\$\$?|\\\(|\\\[)/.exec(text.slice(i, i + 2))?.[0];
    if (open) {
      const shut = open === '\\(' ? '\\)' : open === '\\[' ? '\\]' : open;
      const end = text.indexOf(shut, i + open.length);
      if (end > 0) {
        flush();
        out.push(math(text.slice(i + open.length, end), false, macros));
        i = end + shut.length;
        continue;
      }
    }
    const verb = c === '\\' ? /^\\verb\*?([^A-Za-z\s*])([^\n]*?)\1/.exec(text.slice(i)) : null;
    if (verb) {
      flush();
      out.push(el('span', 'v-tt', verb[2]));
      i += verb[0].length;
      continue;
    }
    const word = c === '\\' ? /^\\([A-Za-z]+)\*?\s*/.exec(text.slice(i, i + 60)) : null;
    if (word) {
      const at = i + word[0].length;
      const end = text[at] === '{' ? closeOf(text, at) : -1;
      if (end > 0 && STYLE[word[1]]) {
        flush();
        const box = el('span', STYLE[word[1]]);
        box.append(...rich(text.slice(at + 1, end - 1), macros));
        out.push(box);
      } else if (word[1] === 'today' || word[1] === 'and') plain += tidy(text.slice(i, at));
      else if (/^(ref|eqref|cref|Cref|autoref|cite[a-z]*|label)$/.test(word[1]) && end > 0) {
        if (word[1] !== 'label') plain += `[${text.slice(at + 1, end - 1)}]`;
      } else if (/^(begin|end|cellcolor|color|textcolor|hspace|vspace|rule|includegraphics)$/.test(word[1])) {
        // The argument says how, and only what comes after it is text.
        i = at;
        while (text[i] === '{' || text[i] === '[') i = closeOf(text, i) > 0 ? closeOf(text, i) : text.length;
        if (word[1] === 'textcolor' && end > 0) i = end;
        continue;
      } else {
        if (/^(textbackslash|ldots|dots|quad|qquad)$/.test(word[1])) plain += { textbackslash: '\\', ldots: '…', dots: '…' }[word[1]] ?? ' ';
        i = at;
        continue;
      }
      i = end > 0 ? end : at;
      continue;
    }
    if (c === '\\') {
      plain += /[%&_#${}]/.test(text[i + 1] ?? '') ? text[i + 1] : ' ';
      i += 2;
    } else if (c === '%') i = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
    else {
      const dash = c === '-' ? /^--?-?/.exec(text.slice(i, i + 3))![0].length : 0;
      if (dash > 1) plain += dash === 3 ? '\u2014' : '\u2013';
      else if (!/[{}]/.test(c)) plain += c === '~' || c === '\n' ? ' ' : c;
      i += dash || 1;
    }
  }
  flush();
  return out;
}
