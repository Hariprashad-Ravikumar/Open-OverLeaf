/** Short words that a person sets, and the LaTeX that takes their place. */
export interface Abbreviation {
  /** What is typed. */
  key: string;
  /** What comes instead. $1, $2 are the places Tab goes to, and $0 is where it ends. */
  text: string;
  /** Without waiting for Tab. */
  auto: boolean;
  /** Only inside formulas. */
  math: boolean;
  on: boolean;
}

/** A start for a list of one's own. All of them are off until someone turns them on. */
export const EXAMPLES: Abbreviation[] = [
  { key: 'ali', text: '\\begin{align}\n  $1\n\\end{align}\n$0', auto: false, math: false, on: false },
  {
    key: 'fig',
    text: '\\begin{figure}[ht]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{$1}\n  \\caption{$2}\n  \\label{fig:$3}\n\\end{figure}\n$0',
    auto: false,
    math: false,
    on: false,
  },
  { key: 'sec', text: '\\section{$1}\n\\label{sec:$2}\n$0', auto: false, math: false, on: false },
  { key: 'mk', text: '$$1$$0', auto: false, math: false, on: false },
  { key: '//', text: '\\frac{$1}{$2}$0', auto: true, math: true, on: false },
  { key: ';a', text: '\\alpha', auto: true, math: true, on: false },
];

/** The abbreviation that the text before the cursor ends with. The longest one wins. */
export function matching(list: Abbreviation[], before: string, auto: boolean, math: () => boolean): Abbreviation | null {
  let inside: boolean | undefined;
  return (
    list
      .filter((a) => a.on && a.key && a.auto === auto && before.endsWith(a.key))
      .sort((a, b) => b.key.length - a.key.length)
      .find((a) => {
        // A word only counts as a whole: "ali" is not in "alias" or "\ali".
        const prior = before[before.length - a.key.length - 1] ?? '';
        if (/^[\p{L}\p{N}]/u.test(a.key) && /[\p{L}\p{N}\\@]/u.test(prior)) return false;
        return !a.math || (inside ??= math());
      }) ?? null
  );
}

/** The editor's own way to write tab stops. Everything else in the text stays as it was typed. */
export function template(text: string): string {
  const out = text.replace(/\\\$|\$(\d)|\\([{}])|([$#])\{/g, (all, stop, brace, sign) =>
    // The editor drops the backslash of \{ and takes ${ and #{ for tab stops.
    stop ? `\${${stop}}` : brace ? `\\\\${brace}` : sign ? `${sign}\\{` : all,
  );
  // Without a place to end, the cursor goes after the text.
  return text.includes('$0') ? out : `${out}\${0}`;
}
