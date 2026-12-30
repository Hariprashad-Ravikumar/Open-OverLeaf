/** A file in a project that is a copy of one somewhere else. */
export interface LinkedFile {
  id: string;
  path: string;
  kind: 'url' | 'project';
  /** Where it comes from, as far as this person may know. */
  label: string;
  lastAt: number | null;
  error: string | null;
  /** The file in the other project has changed since. */
  newer: boolean;
  /** Whether this person can fetch it again. */
  mine: boolean;
}

export const COPY_NOTE = 'This file is a copy from somewhere else, and fetching it again would undo your edits. Make it a normal file first.';

/** The file name in a web address, or nothing when there is none that can be used. */
export function nameFrom(address: string): string {
  try {
    const name = decodeURIComponent(new URL(address.trim()).pathname.split('/').pop() ?? '');
    return /^\.*$|[/\\\0]/.test(name) ? '' : name;
  } catch {
    return '';
  }
}

/** Code hosts and Dropbox show a page about a file at the address people copy. This is the address of the file itself. */
export function directAddress(address: string): string {
  const text = address.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return text;
  }
  const github = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname);
  if (url.hostname === 'github.com' && github) return `https://raw.githubusercontent.com/${github[1]}/${github[2]}/${github[3]}`;
  if (url.pathname.includes('/-/blob/')) return text.replace('/-/blob/', '/-/raw/');
  if (/(^|\.)dropbox\.com$/.test(url.hostname) && url.searchParams.get('dl') === '0') {
    url.searchParams.set('dl', '1');
    return url.href;
  }
  return text;
}
