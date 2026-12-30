import type { ReactNode } from 'react';
import { Icon, Menu, keys } from '../components/ui';

interface Props {
  /** False for files that are not LaTeX, which get no LaTeX buttons. */
  tex: boolean;
  visual: boolean;
  palette: boolean;
  /** Without a keyboard, undoing needs buttons. */
  phone: boolean;
  onVisual: (v: boolean) => void;
  onWrap: (before: string, after: string) => void;
  onPalette: () => void;
  onReferences: () => void;
  /** Asks for the size of a new table. */
  onTable: () => void;
  onComment: () => void;
  onUndo: () => void;
  onRedo: () => void;
  /** Goes at the right end: how edits are made. */
  children?: ReactNode;
}

export const HEADINGS = [
  ['Section', '\\section{'],
  ['Subsection', '\\subsection{'],
  ['Subsubsection', '\\subsubsection{'],
  ['Paragraph', '\\paragraph{'],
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
  ['sigma', 'Numbered equation', '\n\\begin{equation}\n  \\label{eq:name}\n  ', '\n\\end{equation}\n'],
  ['sigma', 'Inline math', '$', '$'],
  ['list', 'Bulleted list', ...LIST],
  ['rows', 'Numbered list', ...NUMBERED],
  ['terminal', 'Code', '\n\\begin{verbatim}\n', '\n\\end{verbatim}\n'],
  ['link', 'Link', '\\href{https://}{', '}'],
  ['more', 'Footnote', '\\footnote{', '}'],
];

/** Common LaTeX without remembering the commands. In the source there is less of it, since the source has commands. */
export function FormatBar({ tex, visual, palette, phone, onVisual, onWrap, onPalette, onReferences, onTable, onComment, onUndo, onRedo, children }: Props) {
  // The focus stays in the text, so the button acts on the selection.
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const tool = (icon: ReactNode, label: string, run: () => void, extra = '', combo?: string) => (
    <button className={`icon-btn ${extra}`} onMouseDown={keep} onClick={run} title={combo ? `${label} (${keys(combo)})` : label} aria-label={label}>
      {icon}
    </button>
  );
  const word = (label: string, run: () => void, extra = '', title = label) => (
    <button className={`ghost small ${extra}`} onMouseDown={keep} onClick={run} title={title} aria-label={label}>
      {label}
    </button>
  );
  const choices = (label: string, title: string, items: (close: () => void) => ReactNode, icon?: string) => (
    <Menu
      trigger={(open, isOpen) => (
        <button
          className={`${icon ? 'icon-btn' : 'ghost small'} ${isOpen ? 'on' : ''}`}
          onClick={open}
          title={title}
          aria-label={icon && label}
          aria-haspopup="menu"
          aria-expanded={isOpen}
        >
          {icon ? (
            <Icon name={icon} />
          ) : (
            <>
              {label} <Icon name="chevronDown" size={12} />
            </>
          )}
        </button>
      )}
    >
      {items}
    </Menu>
  );
  return (
    <div className="format-bar" role="toolbar" aria-label="Formatting">
      {tex && (
        <div className="seg small" role="group" aria-label="How the text shows">
          <button className={visual ? '' : 'active'} aria-pressed={!visual} onMouseDown={keep} onClick={() => onVisual(false)} title="Show the LaTeX source">
            Source
          </button>
          <button
            className={visual ? 'active' : ''}
            aria-pressed={visual}
            onMouseDown={keep}
            onClick={() => onVisual(true)}
            title="Show the text as it will look"
          >
            Visual
          </button>
        </div>
      )}
      {phone && (
        <>
          {tool(<Icon name="undo" />, 'Undo', onUndo)}
          {tool(<Icon name="redo" />, 'Redo', onRedo)}
          {tool(<Icon name="comment" />, 'Comment', onComment)}
        </>
      )}
      {tex && (
        <>
          {visual && (
            <>
              {choices('Heading', 'Turn the selection into a heading', (close) =>
                HEADINGS.map(([name, before]) => (
                  <button key={name} onClick={() => (close(), onWrap(before, '}'))}>
                    {name}
                  </button>
                )),
              )}
              {tool(<b className="glyph">B</b>, 'Bold', () => onWrap('\\textbf{', '}'), '', 'Mod+B')}
              {tool(<i className="glyph serif">I</i>, 'Italic', () => onWrap('\\textit{', '}'), '', 'Mod+I')}
            </>
          )}
          {choices(
            'Insert',
            'Insert a figure, a table or an equation',
            (close) => (
              <>
                <button onClick={() => (close(), onTable())}>
                  <Icon name="table" /> Table
                </button>
                {INSERTS.map(([icon, name, before, after]) => (
                  <button key={name} onClick={() => (close(), onWrap(before, after))}>
                    <Icon name={icon} /> {name}
                  </button>
                ))}
              </>
            ),
            phone ? 'plus' : undefined,
          )}
          {word('Cite', onReferences, 'hide-xs', 'Cite a paper')}
          {word('Symbols', onPalette, `hide-s ${palette ? 'on' : ''}`, 'Math symbols')}
        </>
      )}
      {!phone && word('Comment', onComment, '', `Comment on the selection (${keys('Mod+Shift+C')})`)}
      <span className="spacer" />
      {children}
    </div>
  );
}
