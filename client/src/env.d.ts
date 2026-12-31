/** True in the edition that runs with no server, where projects stay in the browser. Set in vite.config.ts. */
declare const __BROWSER_EDITION__: boolean;
declare const __VERSION__: string;

// What Chrome, Edge and Opera have for folders on this computer, and the list of the DOM's types leaves out.
interface FolderPermission {
  mode: 'read' | 'readwrite';
}
interface FileSystemHandle {
  queryPermission?(what: FolderPermission): Promise<PermissionState>;
  requestPermission?(what: FolderPermission): Promise<PermissionState>;
}
interface Window {
  showDirectoryPicker?(options?: { id?: string; mode?: 'read' | 'readwrite' }): Promise<FileSystemDirectoryHandle>;
}

/** The address of Harper's program, packed. The plugin for it is in vite.config.ts. */
declare module 'virtual:harper' {
  const url: string;
  export default url;
}
