# How Open-OverLeaf looks, and why

This page is for anyone who changes a screen. The values live in `client/src/styles/tokens.css`.

## Who it is for

People who write papers: a student with a thesis in twelve files, co-authors in three time zones, a supervisor who has never seen LaTeX and only wants to leave comments. They look at this app for eight hours, or for five minutes from a link in an email. It should feel like a clean desk with the paper on it.

## The idea

The app takes its forms from a typeset paper and its proof.

- **The contents list is a contents list.** Section numbers, dotted leaders, page numbers, set in Latin Modern, the face LaTeX uses. It is the one ornament the app has, and it is also how you get around.
- **Comments stand in the margin**, beside the words they are about, on the source and on the page alike.
- **The stages of a paper are the modes of the app**: Write, Read, History, Submit. Tools belong to a stage, so nobody sees all of them at once.

Everything else stays quiet so that these three carry the look.

## Type

| Voice      | Font                                | Where                                                                           |
| ---------- | ----------------------------------- | ------------------------------------------------------------------------------- |
| The paper  | Latin Modern (`--title`, `--serif`) | Its title, its contents, the heading of a screen or a window, the visual editor |
| The app    | Inter (`--sans`)                    | Everything you press, and running text                                          |
| The source | JetBrains Mono (`--mono`)           | LaTeX, file contents, commands                                                  |

Latin Modern has thin strokes. Never set it under 16px, and use `--title` only from 20px up. In the dark theme it gets a stroke of 0.3px (`base.css`) and keeps its face and its weight, titles too, so that a line is as long as in light and bold still stands out. Never use it for a button, a label or a number that changes.

Sizes: 12 (the status line, counts and tags), 13 (secondary, and small buttons), 14 (base, buttons and fields), 16, 20, 28, 34. Only the source on a phone has 15. The visual editor takes its sizes from the paper. Weights for Inter: 450 for text, 500 for what is pressed, and 600 for emphasis. In a row of choices the chosen one keeps the weight of the others, or its neighbors would move. Sentence case everywhere, no capitals for labels.

## Color

| Token               | Means                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `--canvas`          | The desk. Contents, files and the header lie on it without a box                                                                     |
| `--surface`         | A sheet: the source, a page, a window                                                                                                |
| `--brand`           | Ink. The one thing to press on a screen, and the mark of the current mode                                                            |
| `--accent`          | Blue: the focus ring, links, selected things. Nothing decorative                                                                     |
| `--green` / `--red` | Put in or done / taken out or wrong. Insertions are underlined and deletions struck through as well, so color is never the only sign |
| `--amber`           | A comment, or a warning                                                                                                              |
| `--prose-wrong`     | Dots under a slip of spelling or grammar. A mistake in the LaTeX is a wave, so the two differ without their color                    |
| `--prose-better`    | Dots under something that could be clearer or more consistent                                                                        |
| `--field-line`      | The edge of a field and of a chosen part, and a switch that is off                                                                   |

The colors are petrol ink on warm paper in light, and a lamp on a green-black desk in dark. The accent is teal, the fold of the logo is copper. No purple, and no blue-to-purple fades.

The desk is not flat. `--desk` lays three faint pools of color (`--glow-lamp`, `--glow-cool`, `--glow-warm`) and a paper grain over `--canvas`, behind everything. Sheets stay one plain color, so the source, the page and running text are never read over a pattern.

One accent at a time. No gradients on controls or sheets, no colored cards. Text needs a contrast of 4.5 to 1 on its background, marks and lines that carry meaning 3 to 1. `test/look.test.ts` checks the colors themselves, and `scripts/tour.mjs` the text on every screen in both themes. Color alone never says anything: a link in a sentence is underlined, the chosen line of a list has a bar beside it, and a file with errors shows how many.

## Space and depth

Everything sits on a 4px grid: 4, 8, 12, 16, 24, 32, 48. Related things are 8 apart, groups 24.

Depth has two levels. Sheets have a hairline (`--shadow-pane`), and the pages and the work area lie on the desk with a soft shadow (`--shadow-sheet`, `--shadow-work`). Things that float for a moment, like menus and windows, have `--shadow-pop`. Nothing else casts a shadow. Corners: 4 for controls, 6 for fields and cards, 10 for windows. Panes run edge to edge and have none.

## Controls

- One `primary` button per screen or window, in ink. Others are outlined or plain.
- Buttons are 32px high, 28 in bars, and at least 38 where a finger presses them.
- A button says what it does: "Add to references". An icon alone needs a label and a tooltip, and only stands where people meet it all day.
- Every control has a hover, a pressed, a focused and a disabled look. Every list has a look for loading, for empty and for failed, and the empty one says what to do.
- A button that can't be pressed yet is flat and grey. An icon or a bare word fades to half. One that is at work keeps the focus and ignores another press: `unlessBusy` in `components/ui.tsx`.
- The chosen line of a list is grey with a blue bar at its left edge, in every list.
- Things you do all day don't move. An error lies over the foot of the page and never pushes it. Menus and windows may fade in within 150ms. People who ask for less motion get none.

## The screen of a project

One header, 48px high, lies over every stage. In Write the contents and files are at the left (232px), then the source, the notes beside their lines, and the page. Notes get a column when the source keeps 60 letters to a line, and are small marks otherwise. The line under the text has their number, which opens the list of all of them. In Read the page is in the middle and the notes stand at the right. A phone shows one of these at a time, with a bar at the bottom.

A note that is not open is two lines high at most. The open one stands exactly beside its words and the others make room. The keys are the same everywhere: F6 moves between the parts of the screen, F8 goes to the next problem, F9 to the next note, and Escape goes back to the text.

A window that is only a few lines high, like a screen at 400%, lets the bars scroll away, and a button leaves only the text.

## Without a mouse, and without seeing it

- The focus never falls back to the top of the page. When what had it goes away, the item that took its place gets it, or the heading of the list, or what stands nearest, or the text. `components/focus.ts` watches the whole page for this. A list only tells it what its items are, and a part of the screen marks where to start with `data-region-start`.
- What opens takes the focus with its heading, and gives it back to the button that opened it.
- Something that opens by itself, or late, never takes the focus from a field someone is writing in.
- Everything that is dragged has a menu line or a command too.
- A screen reader hears news once. While someone types, the same compile error is no news. Nothing uses `role="alert"` unless work would be lost.
- A message with something to press stays until it is closed, and an error stays for 20 seconds. F6 leads to the messages, from inside a window too.
- What is wrong in a form is said beside its field, and in a window inside it. A message at the foot of the screen is for things without a place.

## Words

Short, plain, in sentence case. Say what happened and what to do next. A "comment" is what someone leaves on the text, and a "suggestion" is an edit that waits for a decision. Together they are "notes". What people open, share and name is a "project". "Paper" is the thing that is read, compiled and submitted. What LaTeX calls a comment is a "LaTeX comment". No exclamation marks.
