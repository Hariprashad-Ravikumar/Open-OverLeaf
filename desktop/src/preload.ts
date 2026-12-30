import { contextBridge, ipcRenderer } from 'electron';

const [version, platform] = process.argv.filter((a) => a.startsWith('--ool-')).map((a) => a.split('=')[1]);

contextBridge.exposeInMainWorld('desktop', {
  /** The system's own window for choosing a folder. Null when nobody chose one. */
  chooseFolder: (): Promise<string | null> => ipcRenderer.invoke('choose-folder'),
  version,
  platform,
});
