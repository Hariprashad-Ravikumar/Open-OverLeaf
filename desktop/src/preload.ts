import { contextBridge, ipcRenderer } from 'electron';

const [version, platform] = process.argv.filter((a) => a.startsWith('--ool-')).map((a) => a.split('=')[1]);

contextBridge.exposeInMainWorld('desktop', {
  /** The system's own window for choosing a folder. Null when nobody chose one. */
  chooseFolder: (): Promise<string | null> => ipcRenderer.invoke('choose-folder'),
  /** A websocket of the app's server. client/src/appsocket.ts makes it look like any other. */
  connect: (path: string, hear: (what: unknown) => void) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => hear(e.data);
    ipcRenderer.postMessage('connect', path, [port2]);
    return {
      send: (data: string | Uint8Array) => port1.postMessage(data),
      close: () => port1.postMessage(null),
    };
  },
  version,
  platform,
});
