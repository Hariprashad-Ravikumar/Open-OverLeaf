import { Icon, Menu } from '../components/ui';

interface Props {
  visual: boolean;
  palette: boolean;
  ai: boolean;
  onVisual: (v: boolean) => void;
  onWrap: (before: string, after: string) => void;
  onPalette: () => void;
  onReferences: () => void;
  onAssist: () => void;
}

const HEADINGS = [
  ['Section', '\\section{'],
  ['Subsection', '\\subsection{'],
  ['Subsubsection', '\\subsubsection{'],
  ['Paragraph', '\\paragraph{'],
];
const TABLE = [
  '\n\\begin{table}[ht]\n  \\centering\n  \\begin{tabular}{lcc}\n    Name & A & B \\\\\n    \\hline\n    ',
  'First & 1 & 2 \\\\\n    Second & 3 & 4 \\\\\n  \\end{tabular}\n  \\caption{What the table shows}\n  \\label{tab:name}\n\\end{table}\n',
];
const FIGURE = [
  '\n\\begin{figure}[ht]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{',
  '}\n  \\caption{What the figure shows}\n  \\label{fig:name}\n\\end{figure}\n',
];

const INSERTS = [
  ['Numbered equation', '\n\\begin{equation}\n  \\label{eq:name}\n  ', '\n\\end{equation}\n'],
  ['Numbered list', '\n\\begin{enumerate}\n  \\item ', '\n\\end{enumerate}\n'],
  ['Figure', ...FIGURE],
  ['Table', ...TABLE],
  ['Footnote', '\\footnote{', '}'],
  ['Link', '\\href{https://}{', '}'],
];

/** Common LaTeX without remembering the commands, in both editors. */
export function FormatBar({ visual, palette, ai, onVisual, onWrap, onPalette, onReferences, onAssist }: Props) {
  const keep = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div className="format-bar" role="toolbar" aria-label="Formatting">
      <div className="seg small" role="group" aria-label="Editor view">
        <button className={visual ? '' : 'active'} onClick={() => onVisual(false)}>
          Source
        </button>
        <button className={visual ? 'active' : ''} onClick={() => onVisual(true)}>
          Visual
        </button>
      </div>
      <Menu
        trigger={(open) => (
          <button className="ghost small" onClick={open} title="Heading">
            Heading <Icon name="chevronDown" size={12} />
          </button>
        )}
      >
        {(close) =>
          HEADINGS.map(([name, before]) => (
            <button key={name} onClick={() => (close(), onWrap(before, '}'))}>
              {name}
            </button>
          ))
        }
      </Menu>
      <button className="ghost small" onMouseDown={keep} onClick={() => onWrap('\\textbf{', '}')} title="Bold (Ctrl+B)" aria-label="Bold">
        <b>B</b>
      </button>
      <button className="ghost small" onMouseDown={keep} onClick={() => onWrap('\\textit{', '}')} title="Italic (Ctrl+I)" aria-label="Italic">
        <i>I</i>
      </button>
      <button
        className="ghost small"
        onMouseDown={keep}
        onClick={() => onWrap('\n\\begin{itemize}\n  \\item ', '\n\\end{itemize}\n')}
        title="List"
        aria-label="List"
      >
        <Icon name="list" size={14} />
      </button>
      <button className="ghost small" onMouseDown={keep} onClick={() => onWrap('$', '$')} title="Inline math" aria-label="Inline math">
        <i className="serif">x²</i>
      </button>
      <Menu
        trigger={(open) => (
          <button className="ghost small" onClick={open} title="Insert an equation, a figure or a table">
            Insert <Icon name="chevronDown" size={12} />
          </button>
        )}
      >
        {(close) =>
          INSERTS.map(([name, before, after]) => (
            <button key={name} onClick={() => (close(), onWrap(before, after))}>
              {name}
            </button>
          ))
        }
      </Menu>
      <button className={`ghost small ${palette ? 'on' : ''}`} onMouseDown={keep} onClick={onPalette} title="Symbols">
        <Icon name="sigma" size={14} /> <span className="wide-only">Symbols</span>
      </button>
      <button className="ghost small" onMouseDown={keep} onClick={onReferences} title="References: search, cite, add, link Zotero">
        <Icon name="book" size={14} /> <span className="wide-only">Cite</span>
      </button>
      {ai && (
        <button className="ghost small" onMouseDown={keep} onClick={onAssist} title="Rewrite the selection, or write LaTeX from a description">
          <Icon name="wand" size={14} /> <span className="wide-only">Assist</span>
        </button>
      )}
    </div>
  );
}
