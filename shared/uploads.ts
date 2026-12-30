/** The most a server takes, in bytes: one file for a project, and a whole project on its way in. */
export interface UploadLimits {
  file: number;
  project: number;
}

// Rounded so that what is too large never looks as if it were not.
const mb = (n: number, up = false) => `${Math[up ? 'ceil' : 'floor'](n / 1024 / 1024)} MB`;

/** What is wrong with the size of something on its way to this address, or null. */
export function tooLarge(url: string, size: number | null, limits: UploadLimits | undefined): string | null {
  const project = /\/import-zip\b/.test(url);
  const most = limits?.[project ? 'project' : 'file'];
  if (!most || (size !== null && size <= most)) return null;
  const what = project ? 'project' : 'file';
  const how = `Whoever runs it can raise ${project ? 'OPEN_OVERLEAF_MAX_IMPORT_MB' : 'OPEN_OVERLEAF_MAX_UPLOAD_MB'}.`;
  return size === null
    ? `That ${what} is larger than this server takes, which is up to ${mb(most)}. ${how}`
    : `That ${what} is ${mb(size, true)}. This server takes up to ${mb(most)}. ${how}`;
}
