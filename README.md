# Open-OverLeaf

[![CI](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Hariprashad-Ravikumar/Open-OverLeaf)](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/releases/latest)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Pull requests welcome](https://img.shields.io/badge/pull_requests-welcome-brightgreen)](CONTRIBUTING.md)

Open-OverLeaf is an open-source alternative to Overleaf™: a LaTeX editor that you run yourself. People pay Overleaf for more co-authors, tracked changes, the full history, longer compiles and git or GitHub sync. Open-OverLeaf has all of these for free. The price is that you host it: on your laptop, on a lab server or on a small rented machine.

It is open source under the MIT license. Nothing is paid or locked.

> Open-OverLeaf is an independent project. It is not affiliated with or endorsed by Overleaf. Overleaf is a trademark of its owner, and the name is used here only to say what this project is an alternative to. Open-OverLeaf shares no code with Overleaf.

![A reviewer suggests an edit while the author types, the author accepts it, compiles the paper and switches to the visual editor](docs/screenshots/demo.gif)

## Try it

With Docker, which brings its own TeX Live (the image is about 3 GB):

```bash
docker run -d --name open-overleaf -p 127.0.0.1:3210:3210 -v ool-data:/data ghcr.io/hariprashad-ravikumar/open-overleaf
```

Then open <http://localhost:3210> and create the first account.

Or, if you already have Node.js 22.13 or newer and TeX on your computer, start it with one command and no account:

```bash
npx --yes https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/releases/download/v0.3.0/open-overleaf-0.3.0.tgz --single-user --open
```

To bring a paper over from Overleaf or another editor, download its source as a .zip and choose **Upload a .zip** in the **New** menu. To bring everything over at once, choose **Move from Overleaf** there.

To try the editor with no server and no LaTeX installed, download `open-overleaf-browser-0.3.0.zip` (about 400 MB) from the [release page](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/releases/latest), unzip it, and run `node serve.mjs` or `python3 -m http.server 8080` in that folder. Then open <http://localhost:8080>. See [Without a server](#without-a-server) for what it can and cannot do.

If it breaks on your paper, [open an issue](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/issues/new/choose). If it works for you, a star helps other people find it.

## Next to Overleaf's plans

Limits and prices are from Overleaf's own [plans page](https://www.overleaf.com/user/subscription/plans) and [documentation](https://docs.overleaf.com), read on December 27, 2026.

|                                    | Open-OverLeaf                                 | Overleaf, free plan | Overleaf, paid plans                                                 |
| ---------------------------------- | --------------------------------------------- | ------------------- | -------------------------------------------------------------------- |
| Co-authors on a project            | No limit                                      | 1                   | 10 on Standard, no limit on Pro                                      |
| Tracked changes                    | Yes                                           | No                  | Yes                                                                  |
| Project history                    | All of it, with named versions                | Last 24 hours       | All of it                                                            |
| Longest compile                    | You decide (240 seconds unless you change it) | 10 seconds          | 240 seconds                                                          |
| GitHub sync                        | Yes, and any other git host                   | No                  | Yes                                                                  |
| Clone and push a project with git  | Yes                                           | No                  | Yes                                                                  |
| Dropbox                            | Through a folder that Dropbox syncs           | No                  | Yes                                                                  |
| Find references by author or title | Yes                                           | No                  | Yes                                                                  |
| Zotero                             | Yes                                           | No                  | Yes                                                                  |
| Mendeley and other managers        | Through a .bib address or file                | .bib file           | Mendeley and ReadCube built in                                       |
| Symbol palette                     | Yes                                           | No                  | Yes                                                                  |
| Compile one chapter                | Yes                                           | No                  | Overleaf compiles only the current page                              |
| Visual editor                      | Yes                                           | Yes                 | Yes                                                                  |
| AI writing help                    | Optional, with your own model or key          | 5 uses a day        | More uses                                                            |
| Single sign-on, managed accounts   | No                                            | No                  | On organization plans                                                |
| Who runs the server                | You                                           | Overleaf            | Overleaf                                                             |
| Price                              | Free                                          | Free                | From $8.25 a month for students and $16.75 for Standard, paid yearly |

Choose Overleaf if you don't want to run a server, or if you need single sign-on, support or its large template gallery.

## Features

**Reviewing**

- Switch from Editing to Suggesting, and your edits show up as insertions and struck-out text that a co-author accepts or rejects. The owner can turn this on for everyone.
- Four roles: owner, editor, reviewer and viewer. A reviewer can suggest and comment, and the server refuses any other edit they send.
- The PDF shows the text as it would read with the suggestions accepted
- Comments anchored to text that stay attached while the text around them changes, with replies and resolve
- Project chat
- Type @ in a comment, a reply or the chat to name someone. Mentions, replies, new suggestions and requests wait on that person's projects page until they are dealt with.
- Links that need no account, if the owner turns that on for a link: a supervisor opens it, types a name, and can read and comment, suggest, or edit. Their name always shows as "Emmy (guest)".
- Viewers and reviewers can ask for more access, and the owner answers with one press. The owner can also hand the project to someone else.

![Tracked changes from a reviewer, with accept and reject buttons, beside the compiled paper](docs/screenshots/review.png)

**Writing**

- Code editor with LaTeX highlighting, folding, search and replace, a document outline, and Vim keys if you want them
- A visual editor that shows headings, equations, figures and citations while the file stays plain LaTeX. Two people can work on the same file, one in each view.
- A symbol palette you can search by name
- Search every file in the project and replace in all of them, with regular expressions if you want. A reviewer's replacements arrive as suggestions.
- One box for files, headings and commands (Ctrl+K, or ⌘K on a Mac)
- Several files open in tabs
- The formula at the cursor is drawn while you type it
- Paste cells from a spreadsheet and get a LaTeX table. Paste or drop a picture and it is saved in the project with a figure around it.
- Autocomplete for commands, environments, your `\label`s in `\ref` and file names in `\includegraphics` and `\input`
- Sixteen templates: blank, article, RevTeX (APS journals), IEEE, ACM, Elsevier, Springer LNCS, thesis, book, slides, poster, homework, lab report, exam, letter and CV
- An example paper that shows how suggestions and remarks work
- Start from a Word, OpenDocument or Markdown file, and download a paper as Word, Markdown or a web page (needs [Pandoc](https://pandoc.org), which the Docker image has)
- Browser spell check, word count across `\input` and `\include` files, light and dark themes, and a layout for phones

![The visual editor shows a paper with its equations, beside the PDF](docs/screenshots/visual.png)

**References**

- Type an author, a year or words from the title inside `\cite{}` and pick the paper
- Check the bibliography: citations without an entry, entries nobody cites, the same paper twice, missing fields, broken DOIs and names in capitals, most of them with a button that fixes it. Asked to, it also looks every entry up at Crossref and says which papers were retracted or corrected.
- Search Crossref and arXiv from inside the project, or paste a DOI or an arXiv number, and add the paper
- Keep a library of your own and use its entries in every project. `\cite{}` offers them after the ones in the paper.
- Link a Zotero library or collection, or any address that serves a .bib file, and refresh it with one button

![Typing noether 19 in a cite command finds the 1918 paper](docs/screenshots/references.png)

**Compiling**

- pdfLaTeX, XeLaTeX and LuaLaTeX through latexmk, with BibTeX, Biber, indexes, glossaries and nomenclature
- EPS pictures go through Ghostscript and minted 3 colors your code, both inside the sandbox
- Compile with Ctrl+Enter, or as you type
- A first compile shows its pages before the references are settled, and later compiles skip reloading the packages
- Compile only the chapter you are in, with page numbers and references kept from the last full run
- SyncTeX both ways: double-click the PDF to jump to the source, or send the cursor line to the PDF
- Errors in plain words, on the line itself, above the PDF and in the log. The lines TeX adds when it gives up are left out.
- Find text in the PDF
- Before you submit: a check that compiles the paper from scratch, names what arXiv is known to refuse and what a screen reader would miss, and packs the source without comments and unused files

![The check before you submit, with what is fine and what is worth a look](docs/screenshots/check.png)

![A misspelled command is named on its line and above the PDF](docs/screenshots/errors.png)

**Keeping your work**

- Open-OverLeaf saves a version every few minutes while people edit. Name the ones that matter, compare any two with the changed words marked, in the text or on the page, and bring back one file or the whole project.
- Compare two versions as a PDF, with removed text struck and new text underlined (made with latexdiff)
- If the connection drops, keep typing. Your edits merge when it comes back, as long as the tab stays open.
- Download the source as a .zip or the PDF, and upload a .zip to start a project

**Working in your own tools**

- Sync with a new or existing GitHub repository, or any git host over HTTPS or SSH. One button commits, merges and pushes. A git server on your own network has to be named in `OPEN_OVERLEAF_GIT_HOSTS`.
- `git clone` a project from Open-OverLeaf and push back to it. People who have the file open see your push merge into their editor.
- Keep projects in step with a folder that Dropbox, Nextcloud, Syncthing or iCloud syncs
- Let an AI assistant that speaks MCP read a project, compile it, comment and suggest edits. See [AI assistants](#ai-assistants).

**Optional AI help**

- Point Open-OverLeaf at a model on your own machine (Ollama, for example) or at any service with an OpenAI-style API. It can rewrite a selection, draft a passage, and explain a compile error and fix it.
- Whatever it writes arrives as a suggestion that you accept or reject. With no model set, these buttons don't appear and nothing is sent anywhere.

## Without a server

The browser edition is a folder of plain files. LaTeX itself runs in the page: pdfTeX, BibTeX and makeindex compiled to WebAssembly, with about 55,000 files of TeX Live 2023 that the page fetches as a paper needs them. Put the folder on any web host, or open it from your own computer as in [Try it](#try-it).

- Projects stay in that browser, on that device. Nothing you write is sent anywhere, unless you share a project. Clearing the site's data deletes them, so there is a button that backs up every project into one .zip.
- After the first compile it works without a connection.
- It has the editor, the visual editor, suggestions, comments, search and replace, history, the check before you submit and all the templates.
- A project can be shared live with a link, without accounts. You bring the relay. See [Writing together in the browser edition](#writing-together-in-the-browser-edition).
- It has no chat, no co-authors who can only suggest, no GitHub sync, XeLaTeX, LuaLaTeX, Biber, AI help or Word files. Those need a server. A project's .zip moves it from one to the other.

I checked it in Chromium, Firefox and WebKit, the engine of Safari. On GitHub's test machines the first PDF took 2 to 6 seconds.

The programs in it have their own licenses, listed in [browser/NOTICE.txt](browser/NOTICE.txt). [browser/engine](browser/engine) has the script that builds them from TeX Live's source.

## How fast it is

Measured on a 4-core Linux machine with TeX Live 2023. Your numbers will depend on your machine and your packages.

| What                                                      | Time                                     |
| --------------------------------------------------------- | ---------------------------------------- |
| Small edit to a 24-page paper, until the new PDF is ready | 0.78 s (1.16 s in version 0.1.0)         |
| First compile of that paper                               | 4.4 s, with pages to read after 1.2 s    |
| Small edit to a 194-page thesis                           | 4.4 s, or 2.2 s for one chapter          |
| A keystroke reaching 10 co-authors                        | 1 ms median, 3 ms for the slowest 5%     |
| A keystroke reaching 50 co-authors                        | 101 ms median, 400 ms for the slowest 5% |

The co-editing times leave out the network, because the server and all the test clients ran on one machine.

## How the GitHub sync works

![A merge conflict in the GitHub sync window, with buttons to keep mine, keep theirs, edit or mark fixed](docs/screenshots/conflict.png)

Every Open-OverLeaf project is a git repository on the server. The sync button runs the same steps a careful person would run by hand:

1. Commit the edits in the project under your name and email.
2. Fetch the branch from the remote.
3. Merge what your co-authors pushed. If git can merge on its own, it does. If not, the merge stays open and Open-OverLeaf lists the conflicted files.
4. Push. If someone pushed in the meantime, Open-OverLeaf fetches, merges and tries again.

Live editors stay open during a sync. Before git touches the folder, Open-OverLeaf writes every open document to disk and pauses further writes. Afterwards it replays the file changes into the live documents as a Yjs update made from the state at the pause, so whatever people typed while the sync ran is merged in, not lost.

The automatic history snapshots are stored on their own git ref (`refs/open-overleaf/snapshots`), so they never appear in the branch you push. Your co-authors only see the commits you make on purpose.

## How it compares to Overleaf Community Edition

Overleaf has an open-source edition too, public [since 2014](https://www.overleaf.com/blog/sharelatex-is-now-open-source-2014-02-21). According to [Overleaf's own comparison](https://docs.overleaf.com/on-premises/welcome/server-pro-vs.-community-edition), Community Edition does not include comments, track changes or git integration. Those are in the paid Server Pro.

|                      | Open-OverLeaf | Overleaf Community Edition |
| -------------------- | ------------- | -------------------------- |
| Real-time co-editing | Yes           | Yes                        |
| Project history      | Yes           | Yes                        |
| Comments             | Yes           | No                         |
| Git and GitHub sync  | Yes           | No                         |
| Track changes        | Yes           | No                         |
| License              | MIT           | AGPL-3.0                   |
| Open source since    | December 2026 | 2014                       |

Community Edition is the established project, with years of use behind it. Open-OverLeaf is new, so keep a copy of anything important in git.

## Install

### Docker (recommended)

The [published image](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/pkgs/container/open-overleaf) runs on Intel, AMD and 64-bit ARM machines, including Macs with Apple silicon. The command under [Try it](#try-it) is all you need. Open <http://localhost:3210> and create the first account. It becomes the admin. To update, pull the new image and start a new container with the same `ool-data` volume.

With Compose, download [docker-compose.yml](docker-compose.yml) and run `docker compose up -d` next to it. To update, run `docker compose pull` and then `docker compose up -d`.

On Umbrel, open the menu in the top right of the App Store, choose **Community App Stores**, add `https://github.com/Hariprashad-Ravikumar/open-overleaf-apps` and install Open-OverLeaf from there. For Unraid, CasaOS and ZimaOS, there are ready-made files in [packaging](packaging).

To build the image yourself, clone the repository and run:

```bash
docker build -t open-overleaf .
docker run -d -p 127.0.0.1:3210:3210 -v ool-data:/data open-overleaf
```

The default image has a broad TeX Live selection (the image is about 3 GB). For every TeX package, build with `--build-arg TEXLIVE=texlive-full` (about 6 GB).

### From source

You need Node.js 22.13 or newer, git, and a TeX distribution with latexmk (TeX Live on Linux and macOS, or MiKTeX on Windows). Papers can also need Biber, Ghostscript for EPS pictures and Python with Pygments for minted, and the app uses latexdiff, Pandoc and Poppler. The account page tells an admin which of them are missing.

```bash
git clone https://github.com/Hariprashad-Ravikumar/Open-OverLeaf.git
cd Open-OverLeaf
npm install
npm run build
node bin/open-overleaf.js --open
```

For a laptop with one user, skip the sign-in screen:

```bash
node bin/open-overleaf.js --single-user --open
```

Single-user mode has no login at all, so keep the server on 127.0.0.1 (the default).

## Connecting GitHub

1. In Open-OverLeaf, open your name in the top right, then **Account and GitHub**.
2. Set your name and the email for commits. To have commits count on your GitHub profile, use an email on your GitHub account or your GitHub no-reply address. Open-OverLeaf fills in the no-reply address when you connect, if the field is empty.
3. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for the repositories Open-OverLeaf may use, with **Contents: Read and write**. To create new repositories from Open-OverLeaf, use a classic token with the `repo` scope instead.
4. Paste it into Open-OverLeaf. The token is encrypted on the server (AES-256-GCM) and used only for your own syncs.

Public repositories can be imported without a token. SSH URLs (`git@github.com:owner/repo.git`) use the SSH keys of the account Open-OverLeaf runs under.

### Writing with a co-author

- **On the same Open-OverLeaf server:** share the project. You edit together live.
- **Without an account:** under Share, make a link to read, to suggest or to edit and choose **Anyone, with just a name**. Whoever opens it gives a name and is in. Turning the link off ends their access at once. A guest who wants to stay can make an account, or gets one from the admin if sign-up is closed, and keeps their comments.
- **In their own editor:** a co-author with an account on your server can clone the project with git. See [Git access](#git-access).
- **On different servers:** one person links the project to a repository (the GitHub button, then Create a new GitHub repository). The other imports the repository from the projects page. From then on, each of you presses **Commit, pull and push** when you want to exchange work. A co-author who prefers their own editor can use plain git on the same repository.

- **Without any server, each in a browser:** see the next section.

### Writing together in the browser edition

Press **Share** in a project. The first time, it asks for the address of a relay: a small program that passes on what each of you types and keeps it for whoever is away. There is no relay that everybody uses, and this project runs none. Whoever shares brings one, which can be

- any Open-OverLeaf server with `OPEN_OVERLEAF_RELAY=1` that has an `https` address, or
- a Cloudflare Worker in an account of your own. The free plan is enough, and it stops when it is used up instead of sending a bill. The steps are in [`relay/`](relay/README.md).

You then get two links, one to edit and one to read. The people who open them need no account and set nothing up. Everybody sees the others type, with names and cursors, and can go on without a connection.

What to know before you send a link:

- **What is encrypted:** the text, the pictures, the comments, and the names of files and people. This happens in the browser (AES-GCM), with a key that is only in the link, after the `#`. Browsers don't send that part to any server.
- **What the relay still sees:** when something is sent and how large it is, the internet addresses, and how many people are there.
- **What a bad relay can do:** hold back changes, or send old ones again. It can't read them, and it can't make up new ones, because every change that is kept is signed with a key from the link to edit. A bad relay that somebody reaches through a changed link can also use their visit to put older changes in the place of what your own relay keeps. The copies in the browsers stay as they are.
- **Who can come in:** the relay sends nothing to anyone who doesn't show that they have a link. Knowing the address of the relay and the name of the project is not enough.
- **Whoever has a link has the paper.** Someone with the link to edit can change and delete everything, and can give any name. Names are what people typed. Someone with the link to read can't change anything and can't comment. You can't put out one person: stop sharing, share again and send the new link to the others.
- **What you trust besides:** the web page itself. Whoever hosts the page that you and the others open could change its code. Someone with the link to read can also show a false name or cursor while they are there, and they and the relay can show an old one again.
- **After 30 days** without a visit the relay deletes its copy. Everyone who opened the project still has theirs, and the next one who may edit sends it to the relay again.
- Files can have up to 50 MB, and 30 people can be there at once. A path can have 500 letters and be 30 folders deep. When two people change the same picture at the same time, one of the two stays, and the other is in the History of whoever made it.
- When two people strike, accept, reject or undo the same words at the same moment, the words are there once and in their place. In random tests with many changes in one short line, about 1 run in 100 without a connection still ended with the mark of a suggestion on a word beside it, or a suggested word without its mark. Look at what a suggestion covers before you reject it. The versions in History have the text from before. Each browser makes its own PDF and keeps its own history. The answers to reviewers stay in the browser where they were written.
- Sharing needs Chrome or Edge 137, Firefox 129 or Safari 17, or newer.

## Git access

Open the menu on the project's name and choose **Work in your own tools**. It shows a `git clone` address. Git asks for a password: use your username and an access token, which you make in the same window or under **Account and GitHub**.

A push merges into the live documents, so people who are typing keep their text. Viewers can clone and can't push. Reviewers can't push either, because a push can't arrive as suggestions.

## AI assistants

Open-OverLeaf speaks MCP, the protocol that assistants such as Claude Code and Cursor use to reach other tools. **Work in your own tools** in a project's menu shows the address and makes the access token. For Claude Code, for example:

```bash
claude mcp add --transport http open-overleaf http://localhost:3210/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

The assistant can list and read files, search, compile and read the errors, run the check before you submit, comment, and suggest edits. It works with your own access to each project, and its edits arrive as suggestions that a person accepts or rejects. The same token also opens your projects over git, so give it only to an assistant you trust. What the assistant reads goes to whoever runs it.

![Work in your own tools, with the address for git, the address for assistants and a button for each token](docs/screenshots/tools.png)

## Folder sync, and Dropbox

Set `OPEN_OVERLEAF_SYNC_DIR` to a folder on the server, for example one inside Dropbox. Each project's owner can then turn on folder sync for that project, and Open-OverLeaf keeps the two in step in both directions. When both sides change the same lines, it keeps both versions of the file.

With Docker, mount the folder first:

```bash
docker run -d --name open-overleaf -p 127.0.0.1:3210:3210 -v ool-data:/data \
  -v ~/Dropbox/Papers:/sync -e OPEN_OVERLEAF_SYNC_DIR=/sync ghcr.io/hariprashad-ravikumar/open-overleaf
```

The container writes as user id 10001, so the folder has to be writable for that user. If that is a nuisance, run Open-OverLeaf without Docker on the computer that has Dropbox.

## AI help with your own model

Off until an admin sets it, under **Account and GitHub** or with the variables below. For a model on the same computer, start Ollama and use `http://127.0.0.1:11434/v1` as the address. From inside Docker, that computer is `http://host.docker.internal:11434/v1` (on Linux, add `--add-host host.docker.internal:host-gateway`).

If you use an outside service instead, the text you ask about is sent to that service.

## Configuration

Set these as environment variables (or the matching `bin/open-overleaf.js` flags).

| Variable                                                                 | Default            | What it does                                                                                                                          |
| ------------------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `OPEN_OVERLEAF_PORT`                                                     | `3210`             | Port to listen on (`--port`)                                                                                                          |
| `OPEN_OVERLEAF_HOST`                                                     | `127.0.0.1`        | Address to bind; `0.0.0.0` to serve a network (`--host`)                                                                              |
| `OPEN_OVERLEAF_DATA_DIR`                                                 | `~/.open-overleaf` | Projects, history, database and keys (`--data`)                                                                                       |
| `OPEN_OVERLEAF_SINGLE_USER`                                              | `false`            | No sign-in, one local account (`--single-user`)                                                                                       |
| `OPEN_OVERLEAF_ALLOW_SIGNUP`                                             | `false`            | Let anyone who reaches the server create an account; the admin can change it later                                                    |
| `OPEN_OVERLEAF_GUESTS`                                                   | `true`             | `0` turns off links that need no account; the admin can also do that in the app                                                       |
| `OPEN_OVERLEAF_COMPILE_TIMEOUT`                                          | `240`              | Seconds before a compile is stopped                                                                                                   |
| `OPEN_OVERLEAF_MAX_UPLOAD_MB`                                            | `50`               | Largest file upload                                                                                                                   |
| `OPEN_OVERLEAF_MAX_IMPORT_MB`                                            | `500`              | Largest zip that becomes a project                                                                                                    |
| `OPEN_OVERLEAF_SNAPSHOT_MINUTES`                                         | `5`                | How often history saves a version while people edit                                                                                   |
| `OPEN_OVERLEAF_SHELL_ESCAPE`                                             | `false`            | Allow `\write18` and project `latexmkrc` files. Only for trusted users                                                                |
| `OPEN_OVERLEAF_SECURE_COOKIES`                                           | `false`            | Set when Open-OverLeaf runs behind HTTPS                                                                                              |
| `OPEN_OVERLEAF_SYNC_DIR`                                                 | none               | Folder that projects can sync with                                                                                                    |
| `OPEN_OVERLEAF_AI_URL`, `OPEN_OVERLEAF_AI_MODEL`, `OPEN_OVERLEAF_AI_KEY` | none               | Address, model name and key for the AI help                                                                                           |
| `OPEN_OVERLEAF_SANDBOX`                                                  | `auto`             | `off` stops confining compiles to their own project                                                                                   |
| `OPEN_OVERLEAF_PRIVATE_URLS`                                             | `false`            | Let .bib addresses, linked files and git remotes point at your own network (on in single-user mode)                                   |
| `OPEN_OVERLEAF_GIT_HOSTS`                                                | none               | Git servers on your own network that projects may sync with, for example `git.lab.example,10.0.0.5`                                   |
| `OPEN_OVERLEAF_LOCAL_GIT`                                                | `false`            | Let people import from and sync with git folders on the server itself. Only for trusted users (on in single-user mode on `127.0.0.1`) |
| `OPEN_OVERLEAF_RELAY`                                                    | `false`            | `1` makes this server a relay for shared projects of the browser edition                                                              |
| `OPEN_OVERLEAF_TRUST_PROXY`                                              | none               | Reverse proxies that are not on this machine, each as an address or a range such as `172.16.0.0/12`                                   |
| `OPEN_OVERLEAF_RELAY_MB`                                                 | `2000`             | How much the relay keeps, for all shared projects together                                                                            |
| `OPEN_OVERLEAF_HOSTS`                                                    | none               | Host names that single-user mode answers to, besides localhost and IP addresses                                                       |

To put Open-OverLeaf on the internet, run it behind a reverse proxy with HTTPS (Caddy, nginx, Traefik), set `OPEN_OVERLEAF_SECURE_COOKIES=true`, and forward websockets on `/ws/`, and on `/relay/` if this server is a relay.

Some limits count for each address that visitors come from. The proxy says which one that is, and Open-OverLeaf believes a proxy on the same machine. In Docker, even a proxy on the same machine has an address of Docker's network, so all visitors look like one person and share those limits. Name that network then, for example `OPEN_OVERLEAF_TRUST_PROXY=172.16.0.0/12`, but only if nobody can reach the server past the proxy. `docker network inspect` shows the network.

## Security

Open-OverLeaf is built for people who trust each other enough to share a server, such as a research group or a small lab.

- On Linux, each compile runs in a sandbox (Landlock, which also works inside Docker). A document can read its own project and the TeX installation, write to its own build folder, and nothing else. It has no TCP network access on Linux 6.7 or newer.
- Without the sandbox (macOS and Windows without Docker, or a kernel older than 5.13), a server with several accounts refuses LuaLaTeX, because Lua code can open any file. pdfLaTeX and XeLaTeX run in TeX's paranoid file mode.
- Documents compile with shell escape off and project `latexmkrc` files ignored, so a document can't run programs. The server's settings and keys are kept out of its environment.
- The server checks every edit against the person's role, so a viewer can't write and a reviewer can only suggest.
- Guests come in only through a link whose owner allowed it. They reach that one project and get no projects of their own, git access, tokens or AI help. If documents may run programs (shell escape), guests can only view. If compiles run without the sandbox, they can view or suggest.
- A link to edit without an account is off until the owner turns it on. Anyone with this link can change and delete files, add references and choose the main file. They can't change the other settings, restore a version, invite people, or link files from elsewhere. The versions from before stay in History. If the project syncs with GitHub or a folder, what a guest changes goes there with the next sync, like everybody's changes. The files that a git host runs by itself, such as the workflows under `.github/`, are closed to guests. All guests of a project together can add 300 MB a day.
- The relay for the browser edition is off until you turn it on. It then takes connections from any web page, because the keys in a link are the whole permission. It reads no cookie, touches no project or account, and keeps its data in a file of its own (`relay.db`). It allows 20 connections and 10 new shared projects an hour for each address, and deletes what nobody opened for 30 days.
- Git never creates symbolic links from what co-authors push, and the editor refuses symlinks inside a project.
- Every state-changing request needs a custom header, which blocks cross-site request forgery. Websockets check the page origin, and a content security policy blocks outside scripts.
- .bib addresses can't point at the server itself or its network unless you allow it.
- Passwords are hashed with scrypt, access tokens with SHA-256, and login attempts, sign-ups and new guests are rate limited. GitHub tokens, Zotero keys and the AI key are encrypted.

Version 0.1.0 had none of the compile sandbox: a LuaLaTeX document could read any file the server could. If you share a server, update to 0.2.0 or newer.

TeX itself is still a large program. If you let strangers sign up, run Open-OverLeaf in Docker (or another container) so a TeX bug can't reach the host.

## Architecture

```
browser                                   server (Node.js)
+-------------------------------+         +--------------------------------------------+
| React app                     |  HTTP   | Express API: accounts, projects, files,    |
|  CodeMirror 6 + y-codemirror  | <-----> |   compile, history, sync, comments, chat   |
|  pdf.js viewer                |         |                                            |
|  Yjs doc per open file        |  ws     | Yjs doc manager (y-websocket protocol)     |
|                               | <-----> |   writes text files to disk, keeps state   |
| project events (tree, compile,|  ws     | Event hub: presence, tree, compile, sync   |
|  presence, sync)              | <-----> |                                            |
+-------------------------------+         | sandboxed latexmk      git (system binary) |
                                          | SQLite (node:sqlite) for users and sharing |
                                          +--------------------------------------------+
```

Data layout under `OPEN_OVERLEAF_DATA_DIR`:

- `projects/<id>/` the project's files; also a normal git working tree
- `state/<id>/ydocs/` saved Yjs state for each open text file
- `builds/<id>/` compile output, outside the project so it never gets committed
- `ool.db` accounts, membership, share links, comments, chat, access tokens, what waits for each person
- `secret.key` the key that encrypts stored tokens and keys

## Contributing

Open-OverLeaf is new, and the most useful thing you can do right now is try it on your own paper and report what breaks. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set it up, run the tests and add a template. The [good first issues](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22) each name the files to change and how to tell when it's done.

I built this with a lot of help from Claude, and AI-assisted pull requests are fine if you have run and read the code yourself.

## Development

```bash
npm install
npm run dev        # API on :3210 with reload, Vite on :5173
npm test           # 183 tests against real servers, TeX and git
node scripts/e2e.mjs   # several people in real browsers (needs Playwright)
npm run typecheck
npm run format
npm run build:browser  # the edition without a server
```

`scripts/screenshots.mjs` and `scripts/demo.mjs` make the pictures in this README from a running server.

The tests need git and TeX Live with latexmk. [CONTRIBUTING.md](CONTRIBUTING.md#set-up) lists the packages. The sync tests run two separate Open-OverLeaf servers against one bare repository, the way two co-authors would. The UI tests run the real browser bundle in jsdom against a live server.

## Limitations

- You run it yourself. There is no hosted version.
- Word files lose page layout and most packages on the way in and out. Pandoc does the conversion, so check the result.
- Single sign-on, audit logs and managed accounts are not built in.
- There is no direct sign-in to Dropbox, Mendeley or ReadCube. Folder sync and .bib files cover those.
- A main document in a subfolder can use files beside it and files named from the top folder, but not `../` paths. Version 0.2.0 and older only find files named from the top folder.
- Offline typing is kept only while the tab stays open.
- Lookups by DOI and arXiv number and the Zotero link were tested against stand-in servers, not yet against the live services.
- One TeX installation serves every project on a server, so per-project TeX Live versions are not possible. The Docker image has TeX Live 2025.
- It has been tested on Linux. macOS should work the same way, and Windows has not been tested.

## License

MIT. See [LICENSE](LICENSE).
