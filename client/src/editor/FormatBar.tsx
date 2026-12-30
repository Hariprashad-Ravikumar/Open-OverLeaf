import type { ReactNode } from 'react';
import { Icon, Menu, keys } from '../components/ui';

interface Props {
  /** False for files that are not LaTeX, which get no LaTeX buttons. */
  tex: boolean;
  visual: boolean;
  palette: boolean;
  ai: boolean;
  onVisual: (v: boolean) => void;
  onWrap: (before: string, after: string) => void;
  onPalette: () => void;
  onReferences: () => void;
  onAssist: () => void;
  onUndo: () => void;
  onRedo: () => void;
  /** Goes at the right end: how edits are made, and comments. */
  children?: ReactNode;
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

const LIST = ['\n\\begin{itemize}\n  \\item ', '\n\\end{itemize}\n'];
const NUMBERED = ['\n\\begin{enumerate}\n  \\item ', '\n\\end{enumerate}\n'];
/** Icon, name, what goes before the selection and what goes after it. */
export const INSERTS = [
  ['image', 'Figure', ...FIGURE],
  ['table', 'Table', ...TABLE],
  ['sigma', 'Numbered equation', '\n\\begin{equation}\n  \\label{eq:name}\n  ', '\n\\end{equation}\n'],
  ['list', 'Bulleted list', ...LIST],
  ['rows', 'Numbered list', ...NUMBERED],
  ['sigma', 'Inline math', '$', '$'],
  ['link', 'Link', '\\href{https://}{', '}'],
  ['more', 'Footnote', '\\footnote{', '}'],
];

/** Common LaTeX without remembering the commands, in both editors. */
export function FormatBar({ tex, visual, palette, ai, onVisual, onWrap, onPalette, onReferences, onAssist, onUndo, onRedo, children }: Props) {
  // The focus stays in the text, so the button acts on the selection.
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const tool = (icon: ReactNode, label: string, run: () => void, extra = '', combo?: string) => (
    <button className={`icon-btn ${extra}`} onMouseDown={keep} onClick={run} title={combo ? `${label} (${keys(combo)})` : label} aria-label={label}>
      {icon}
    </button>
  );
  return (
    <div className="format-bar" role="toolbar" aria-label="Formatting">
      {tex && (
        <>
          <div className="seg small" role="group" aria-label="Editor view">
            <button className={visual ? '' : 'active'} aria-pressed={!visual} onMouseDown={keep} onClick={() => onVisual(false)} title="Show the LaTeX source">
              Source
            </button>
            <button
              className={visual ? 'active' : ''}
              aria-pressed={visual}
              onMouseDown={keep}
              onClick={() => onVisual(true)}
              title="Show the text with its formatting"
            >
              Visual
            </button>
          </div>
          <span className="bar-sep hide-s" />
        </>
      )}
      {tool(<Icon name="undo" />, 'Undo', onUndo, 'hide-s', 'Mod+Z')}
      {tool(<Icon name="redo" />, 'Redo', onRedo, 'hide-s', 'Mod+Shift+Z')}
      {tex && (
        <>
          <span className="bar-sep hide-s" />
          <Menu
            trigger={(open, isOpen) => (
              <button className={`ghost small ${isOpen ? 'on' : ''}`} onClick={open} title="Heading" aria-haspopup="menu" aria-expanded={isOpen}>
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
          {tool(<b className="glyph">B</b>, 'Bold', () => onWrap('\\textbf{', '}'), '', 'Mod+B')}
          {tool(<i className="glyph serif">I</i>, 'Italic', () => onWrap('\\textit{', '}'), '', 'Mod+I')}
          {tool(<i className="glyph serif">x²</i>, 'Inline math', () => onWrap('$', '$'), 'hide-m')}
          {tool(<Icon name="list" />, 'List', () => onWrap(LIST[0], LIST[1]), 'hide-m')}
          <Menu
            trigger={(open, isOpen) => (
              <button
                className={`ghost small ${isOpen ? 'on' : ''}`}
                onClick={open}
                title="Insert a figure, a table or an equation"
                aria-haspopup="menu"
                aria-expanded={isOpen}
              >
                Insert <Icon name="chevronDown" size={12} />
              </button>
            )}
          >
            {(close) =>
              INSERTS.map(([icon, name, before, after]) => (
                <button key={name} onClick={() => (close(), onWrap(before, after))}>
                  <Icon name={icon} /> {name}
                </button>
              ))
            }
          </Menu>
          {tool(<Icon name="book" />, 'Cite', onReferences, 'hide-xs')}
          {tool(<Icon name="sigma" />, 'Symbols', onPalette, palette ? 'on hide-xs' : 'hide-xs')}
          {ai && tool(<Icon name="wand" />, 'Writing help', onAssist)}
        </>
      )}
      <span className="spacer" />
      {children}
    </div>
  );
}
