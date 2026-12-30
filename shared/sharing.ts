/** How a project of the browser edition is shared, as the screen shows it. */

export interface Present {
  id: string;
  name: string;
  color: string;
  file?: string;
}
export type Trouble = 'full' | 'spent' | 'people' | 'busy' | 'unreadable' | 'key' | 'empty';
export interface SharingState {
  role: 'owner' | 'editor' | 'viewer';
  state: 'connecting' | 'shared' | 'offline';
  trouble: Trouble | null;
  /** The name of the relay's machine. */
  host: string;
  /** What comes after the # in the two links. The one to edit is missing for someone who may only read. */
  edit: string | null;
  read: string;
  /** Changes that the relay doesn't have yet. */
  waiting: number;
  /** Files that are still on their way to this browser. */
  missing: number;
  here: Present[];
}

/** What someone reads when sharing doesn't work. */
export const SAY: Record<Trouble, string> = {
  full: 'This shared project is full. Take out large files, or go on without the link.',
  spent: 'Sharing has used up what it may use today. Your text is safe in this browser and goes out tomorrow.',
  people: 'This project has as many people in it as it takes. Try again when somebody has left.',
  busy: 'The relay does not take more right now. Your text is safe in this browser and goes out later.',
  unreadable: 'Some changes could not be read. Ask for a new link.',
  key: 'This link has a mistake in it, so nothing can be read or sent with it. Ask for it again.',
  empty: 'There is nothing at this link any more. Ask for a new one.',
};
