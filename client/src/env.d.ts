/** True in the edition that runs with no server, where projects stay in the browser. Set in vite.config.ts. */
declare const __BROWSER_EDITION__: boolean;
declare const __VERSION__: string;
/** The address of Harper's program, packed. The plugin for it is in vite.config.ts. */
declare module 'virtual:harper' {
  const url: string;
  export default url;
}
