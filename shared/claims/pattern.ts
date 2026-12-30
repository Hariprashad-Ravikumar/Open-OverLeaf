/**
 * Reads a pattern the way Python does: `\w` and `\b` know Greek letters and raised digits too. In JavaScript
 * they stop at ASCII, and `σ_π` would have a word boundary in the middle.
 */
export function rx(source: string, flags = ''): RegExp {
  let out = '';
  let set = false;
  for (let i = 0; i < source.length; i++) {
    const two = source.slice(i, i + 2);
    if (two === '\\w') out += set ? '\\p{L}\\p{N}_' : '[\\p{L}\\p{N}_]';
    else if (two === '\\b' && !set) out += '(?:(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_])|(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_]))';
    else if (source[i] === '\\') out += two;
    else {
      if (source[i] === '[' && !set) set = true;
      else if (source[i] === ']') set = false;
      out += source[i];
      continue;
    }
    i++;
  }
  return new RegExp(out, `${flags}u`);
}
