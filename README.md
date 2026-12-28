# Open-OverLeaf

Open-OverLeaf is an open-source alternative to Overleaf™: a LaTeX editor that you run yourself. It has a live PDF preview, real-time co-editing, comments, chat and a full version history, and every project can sync with a GitHub repository. Co-authors can each run their own copy (or use plain git) and meet in the repository: Open-OverLeaf commits under your name, pulls what they pushed, merges it and pushes the result.

It is free and open source under the MIT license. Nothing is paid or locked.

> Open-OverLeaf is an independent project. It is not affiliated with or endorsed by Overleaf. Overleaf is a trademark of its owner, and the name is used here only to say what this project is an alternative to. Open-OverLeaf shares no code with Overleaf.

![Two people edit the same LaTeX paper in Open-OverLeaf, then compile it and the PDF updates](docs/screenshots/demo.gif)

## Try it

With Docker, which brings its own TeX Live (the image is about 3 GB):

```bash
docker run -d --name open-overleaf -p 127.0.0.1:3210:3210 -v ool-data:/data ghcr.io/hariprashad-ravikumar/open-overleaf
```

Then open <http://localhost:3210> and create the first account.

Or, if you already have Node.js 22.13 or newer and TeX on your computer, start it with one command and no account:

```bash
npx --yes https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/releases/download/v0.1.0/open-overleaf-0.1.0.tgz --single-user --open
```

To bring a paper over from Overleaf or another editor, download its source as a .zip and choose **Upload a .zip** on the projects page.

## Features

**Writing**

- Code editor with LaTeX highlighting, bracket matching, folding, search and replace, and Vim keys if you want them
- Autocomplete for commands, environments, your `\label`s in `\ref`, your BibTeX keys in `\cite` (with titles), and file names in `\includegraphics` and `\input`
- Document outline that follows the cursor
- Browser spell check, word count across `\input` and `\include` files, light and dark themes

**Compiling**

- pdfLaTeX, XeLaTeX and LuaLaTeX through latexmk, so BibTeX, Biber and repeated runs happen on their own
- Compile with Ctrl+Enter, or as you type
- PDF preview with zoom, page jump, text selection and a dark mode
- SyncTeX both ways: double-click the PDF to jump to the source, or send the cursor line to the PDF
- Errors and warnings with file, line, the log context and a plain hint (for example, which package to install), shown in the editor gutter too

**Working together**

- Real-time co-editing with everyone's cursor, built on Yjs
- Share by username or by invite link, with edit or view-only access
- Comments anchored to text that stay attached while the text around them changes, with replies and resolve
- Project chat

![Compile errors listed with file, line and a plain hint](docs/screenshots/errors.png)

**Keeping your work**

- Unlimited history: Open-OverLeaf saves a version every few minutes while people edit, and you can compare any version with now or restore one file or the whole project
- Download the source as a .zip or the PDF, upload a .zip to start a project, five templates (blank, article, thesis, slides, letter)

**GitHub sync**

- Link a project to a new or existing repository, or import a repository as a new project
- One button commits your changes, merges your co-authors' commits and pushes
- When two people changed the same lines, Open-OverLeaf stops and shows each file: keep yours, keep theirs, or open it and combine both by hand
- Works with any git host over HTTPS or SSH, not only GitHub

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
| Track changes        | No            | No                         |
| License              | MIT           | AGPL-3.0                   |
| Open source since    | December 2026 | 2014                       |

Choose Overleaf if you want the established project or a hosted service. Open-OverLeaf fits best when you and your co-authors already keep papers in git.

## Install

### Docker (recommended)

The [published image](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/pkgs/container/open-overleaf) runs on Intel, AMD and 64-bit ARM machines, including Macs with Apple silicon. The command under [Try it](#try-it) is all you need. To build the image yourself:

```bash
git clone https://github.com/Hariprashad-Ravikumar/Open-OverLeaf.git
cd Open-OverLeaf
docker compose up -d
```

Open <http://localhost:3210> and create the first account. It becomes the admin. To update, pull the new image and start a new container with the same `ool-data` volume.

Without Compose:

```bash
docker build -t open-overleaf .
docker run -d -p 127.0.0.1:3210:3210 -v ool-data:/data open-overleaf
```

The default image has a broad TeX Live selection (the image is about 3 GB). For every TeX package, build with `--build-arg TEXLIVE=texlive-full` (about 6 GB).

### From source

You need Node.js 22.13 or newer, git, and a TeX distribution with latexmk (TeX Live on Linux and macOS, or MiKTeX on Windows).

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
- **On different machines:** one person links the project to a repository (the GitHub button, then Create a new GitHub repository). The other imports the repository from the projects page. From then on, each of you presses **Commit, pull and push** when you want to exchange work. A co-author who prefers their own editor can use plain git on the same repository.

## Configuration

Set these as environment variables (or the matching `bin/open-overleaf.js` flags).

| Variable                         | Default            | What it does                                                                       |
| -------------------------------- | ------------------ | ---------------------------------------------------------------------------------- |
| `OPEN_OVERLEAF_PORT`             | `3210`             | Port to listen on (`--port`)                                                       |
| `OPEN_OVERLEAF_HOST`             | `127.0.0.1`        | Address to bind; `0.0.0.0` to serve a network (`--host`)                           |
| `OPEN_OVERLEAF_DATA_DIR`         | `~/.open-overleaf` | Projects, history, database and keys (`--data`)                                    |
| `OPEN_OVERLEAF_SINGLE_USER`      | `false`            | No sign-in, one local account (`--single-user`)                                    |
| `OPEN_OVERLEAF_ALLOW_SIGNUP`     | `false`            | Let anyone who reaches the server create an account; the admin can change it later |
| `OPEN_OVERLEAF_COMPILE_TIMEOUT`  | `120`              | Seconds before a compile is stopped                                                |
| `OPEN_OVERLEAF_MAX_UPLOAD_MB`    | `50`               | Largest file upload                                                                |
| `OPEN_OVERLEAF_SNAPSHOT_MINUTES` | `5`                | How often history saves a version while people edit                                |
| `OPEN_OVERLEAF_SHELL_ESCAPE`     | `false`            | Allow `\write18` and project `latexmkrc` files. Only for trusted users             |
| `OPEN_OVERLEAF_SECURE_COOKIES`   | `false`            | Set when Open-OverLeaf runs behind HTTPS                                           |

To put Open-OverLeaf on the internet, run it behind a reverse proxy with HTTPS (Caddy, nginx, Traefik), set `OPEN_OVERLEAF_SECURE_COOKIES=true`, and forward websockets on `/ws/`.

## Security

Open-OverLeaf is built for people who trust each other enough to share a server, such as a research group or a small lab.

- Documents compile with shell escape off and project `latexmkrc` files ignored, so a document can't run programs.
- TeX runs in paranoid file mode: a document can't read or write files by absolute path or through `..`, so it can't read the server's database or keys.
- Git never creates symbolic links from what co-authors push, and the editor refuses symlinks inside a project.
- Every state-changing request needs a custom header, which blocks cross-site request forgery, and websockets check the page origin.
- Passwords are hashed with scrypt, and login attempts are rate limited.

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
+-------------------------------+         | latexmk + SyncTeX      git (system binary) |
                                          | SQLite (node:sqlite) for users and sharing |
                                          +--------------------------------------------+
```

Data layout under `OPEN_OVERLEAF_DATA_DIR`:

- `projects/<id>/` the project's files; also a normal git working tree
- `state/<id>/ydocs/` saved Yjs state for each open text file
- `builds/<id>/` compile output, outside the project so it never gets committed
- `ool.db` accounts, membership, share links, comments, chat
- `secret.key` the key that encrypts GitHub tokens

## Development

```bash
npm install
npm run dev        # API on :3210 with reload, Vite on :5173
npm test           # 37 tests: compile, SyncTeX, co-editing, restarts, history, two-machine GitHub sync, the browser app
npm run typecheck
npm run format
```

`scripts/screenshots.mjs` and `scripts/demo.mjs` make the pictures in this README from a running server.

The tests need TeX Live with latexmk and git on the PATH. The sync tests run two separate Open-OverLeaf servers against one bare repository, the way two co-authors would. The UI tests run the real browser bundle in jsdom against a live server.

## Limitations

- There is no rich-text (visual) editing mode; you edit the LaTeX source.
- Tracked changes are not built in. Comments, history and git cover most review needs.
- The Docker image has TeX Live 2025. One TeX installation serves every project on a server, so per-project TeX Live versions are not possible.
- It has been tested on Linux. macOS should work the same way; Windows has not been tested.

## License

MIT. See [LICENSE](LICENSE).
