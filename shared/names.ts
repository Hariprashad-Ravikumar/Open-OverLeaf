/** Labels and citation keys: which one is at a place in the text, and how to find every use of one. */

export interface Thing {
  kind: 'label' | 'cite' | 'picture' | 'file';
  name: string;
  /** Where the name is. */
  from: number;
  to: number;
  /** The whole command around it. */
  start: number;
  end: number;
  /** This is where the name is given, not where it is used. */
  defines: boolean;
}

const REACH = 1500;

function kindOf(command: string): Thing['kind'] | null {
  if (command === 'href') return null;
  if (command === 'label' || /ref(range)?$/i.test(command)) return 'label';
  if (command === 'bibitem' || /cite/i.test(command)) return 'cite';
  if (command === 'includegraphics') return 'picture';
  return /^(input|include|subfile|bibliography|addbibresource|lstinputlisting)$/.test(command) ? 'file' : null;
}

/** The label, citation, picture or file that a position is on. */
export function thingAt(doc: string, pos: number): Thing | null {
  const base = Math.max(0, pos - REACH);
  const near = doc.slice(base, pos + REACH);
  const at = pos - base;
  const pick = (kind: Thing['kind'], list: string, listAt: number, start: number, end: number, defines: boolean): Thing | null => {
    let from = listAt;
    let best: Thing | null = null;
    for (const part of kind === 'picture' ? [list] : list.split(',')) {
      const lead = /^\s*/.exec(part)![0].length;
      const name = part.trim();
      if (name && (!best || at >= from))
        best = { kind, name, from: base + from + lead, to: base + from + lead + name.length, start: base + start, end: base + end, defines };
      from += part.length + 1;
    }
    return best && !/[\\#]/.test(best.name) ? best : null;
  };
  for (const m of near.matchAll(/\\([A-Za-z]+)\*?((?:\s*\[[^\]]*\])*)\s*\{([^{}]*)\}/g)) {
    if (m.index > at) break;
    const end = m.index + m[0].length;
    const kind = at <= end ? kindOf(m[1]) : null;
    // \hyperref[label]{text} is the one command with its name in the square brackets.
    if (kind && m[1] === 'hyperref') return pick('label', m[2].trim().slice(1, -1), near.indexOf('[', m.index) + 1, m.index, end, false);
    if (kind) return pick(kind, m[3], end - 1 - m[3].length, m.index, end, m[1] === 'label' || m[1] === 'bibitem');
  }
  for (const m of near.matchAll(/^[ \t]*@\s*([A-Za-z]+)\s*[{(]\s*([^\s,{}()]+)\s*,/gm)) {
    const end = m.index + m[0].length;
    if (at >= m.index && at <= end && !/^(string|comment|preamble)$/i.test(m[1]))
      return pick('cite', m[2], m.index + m[0].lastIndexOf(m[2]), m.index, end, true);
  }
  return null;
}

/** An expression that finds a label or a citation key wherever it is given or used, and nowhere else. */
export function usesOf(kind: 'label' | 'cite', name: string): string {
  const key = name.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  const args = '(?:\\s*\\[[^\\]]*\\])*\\s*\\{(?:[^{}]*,)?\\s*';
  const before =
    kind === 'label'
      ? [
          `\\\\(?!href\\b)(?:z?label|[A-Za-z]*[rR]ef|[A-Za-z]*refrange)\\*?${args}`,
          `\\\\[A-Za-z]*refrange\\*?\\{[^{}]*\\}\\{\\s*`,
          '\\\\hyperref\\s*\\[\\s*',
          '\\blabel\\s*=\\s*\\{?\\s*',
        ]
      : [
          `\\\\[A-Za-z]*[cC]ite[A-Za-z]*\\*?(?:\\{[^{}]*\\}|\\([^()]*\\))*${args}`,
          '\\\\bibitem\\s*(?:\\[[^\\]]*\\])?\\s*\\{\\s*',
          '@\\s*\\w+\\s*[{(]\\s*',
          '\\b(?:crossref|xref|xdata|related|entryset)\\s*=\\s*[{"](?:[^{}"]*,)?\\s*',
        ];
  // The name comes first, so that the look back happens only where it is.
  return `${key}(?=\\s*[,}\\]"])(?<=(?:${before.join('|')})${key})`;
}

/** Why a name can't be used, or null when it can. */
export function badName(name: string): string | null {
  if (!name) return 'Type a name first.';
  if (/[\\{}%#~,$&^"[\]]/.test(name)) return 'A name can have letters, numbers and signs like : - _ in it, but no \\ { } % # ~ , $ & ^ " or square brackets.';
  if (/^\s|\s$|\s\s/.test(name) || name.length > 150) return 'That name is too long or has spaces at its ends.';
  return null;
}
