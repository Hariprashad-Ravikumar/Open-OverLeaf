import type { EditorView, ViewUpdate } from '@codemirror/view';
import type { Thing } from '../../../shared/names';
import type { Symbols } from '../api';
import type { Spot } from '../components/ui';

/** What the parts of the editor that help with writing need from the page around them. */
export interface WritingHost {
  projectId: string;
  symbols(): Symbols | null;
  /** Labels and references as they are now. The page asks the server at most every few seconds. */
  fresh(): Promise<Symbols | null>;
  /** Goes to a place in the project and remembers where the cursor was. */
  open(at: { file: string; line?: number }): void;
  /** Goes back to where `open` was used. False when there is nowhere to go. */
  back(): boolean;
  rename(thing: Pick<Thing, 'kind' | 'name'>, to?: string): void;
  menu(view: EditorView, at: Spot): void;
  /** Hears of every change in the open file. */
  changed(u: ViewUpdate): void;
  /** The mistakes that are marked in the open file are other ones now. */
  marked(): void;
}
