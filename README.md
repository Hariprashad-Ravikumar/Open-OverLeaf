# Open-OverLeaf

[![CI](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Hariprashad-Ravikumar/Open-OverLeaf)](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/releases/latest)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Pull requests welcome](https://img.shields.io/badge/pull_requests-welcome-brightgreen)](CONTRIBUTING.md)

Open-OverLeaf is an open-source alternative to Overleaf™: a LaTeX editor that you run yourself. People pay Overleaf for more co-authors, tracked changes, the full history, longer compiles and git or GitHub sync. Open-OverLeaf has all of these for free. The price is that you host it: on your laptop, on a lab server or on a small rented machine.

It is open source under the MIT license. Nothing is paid or locked.

> Open-OverLeaf is an independent project. It is not affiliated with or endorsed by Overleaf. Overleaf is a trademark of its owner, and the name is used here only to say what this project is an alternative to. Open-OverLeaf shares no code with Overleaf.

![A reviewer suggests an edit while the author types, the author accepts it, compiles the paper and switches to the visual editor](docs/screenshots/demo.gif)

## Two projects, now in one

Open-OverLeaf now combines two other projects of mine, [OpenGrammar](https://github.com/Hariprashad-Ravikumar/OpenGrammar) and [AI Research Auditor](https://github.com/Hariprashad-Ravikumar/AI-Research-Auditor), with a LaTeX editor in one final product. Both still exist on their own.

**A writing checker, from OpenGrammar.** OpenGrammar is my writing assistant for Chrome. Open-OverLeaf adapts its rules for wordy phrases, passive voice and long sentences to LaTeX papers, and uses [Harper](https://writewithharper.com) for grammar and spelling. It runs in your browser, needs no extension or server, and is off until you turn it on. [What it checks](#features).

![The writing checker lists spelling, grammar and clarity suggestions beside the LaTeX source and the PDF](docs/screenshots/writing.png)

**A check of your numbers, from AI Research Auditor.** The auditor checks answers about physics papers against their sources. Its number checks are now part of Submit: the results in your abstract and conclusion are compared with the rest of the paper and with the papers you cite. It compares numbers and can't tell whether a claim is right. [How far to trust it](#features).

![The Claims check shows 9.81 in the abstract beside 9.18 in the text, with their line numbers](docs/screenshots/claims.png)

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

Or get the app for macOS, Windows or Linux from the [release page](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/releases/latest). It needs TeX on your computer to compile. The first time, your system will warn you about it, and [Desktop app](#desktop-app) says why and what to press.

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
| Git sync                           | GitHub, GitLab, Codeberg, any git host        | No                  | Yes                                                                  |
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

**Checking your writing**

- Turn on the writing checker, and it marks grammar, spelling, wordy phrases, long sentences, abbreviations that nobody explained, and US and UK spelling side by side while you write. Point at a mark to see the fix.
- It reads the words of a paper and leaves out formulas, commands, citations, tables and code. Names and addresses on the title page are left out too.
- It runs in your browser, in both editions, and sends your text nowhere. It downloads once, about 8 MB, and then needs no connection. The desktop app has it already. Only the button “Rewrite this sentence”, which is there when you set up a model, gives that sentence to the model.
- It reads US, UK, Australian and Canadian English. It knows many words of the sciences, and it takes an unknown word that a paper writes three times for a term. One press puts a mark away or adds the word to your own list.
- Grammar and spelling come from [Harper](https://writewithharper.com), copyright 2024 Automattic Inc., under the [Apache license 2.0](client/public/licenses/harper.txt). The rules for papers are part of Open-OverLeaf. Those for wordy phrases, passive voice and long sentences are adapted from [OpenGrammar](https://github.com/Hariprashad-Ravikumar/OpenGrammar).

**Checking your numbers**

- Open **Submit**, then **Claims**, and every result in the abstract and the conclusion that has an error, or a unit that it knows, is compared with the rest of the paper. You see both sentences, and one press opens either in the source.
- Mostly it asks you to look. It says that two numbers agree or differ only when both are written in one of a few plain ways that it reads for sure. Everything else is listed as worth a look, with the words of your source and a hint like "Compare the units", and most of that turns out to be fine. The ones that seem to say the same come last, under "Maybe the same".
- The plain ways are:
  - A number with its unit right behind it in a sentence: `the gap is 1.24(3) eV`, `$E_g = 1.24 \pm 0.03$ eV`, `$1.52(3)\times10^{-4}$ m/s`. The units are the common ones of the SI and a few more.
  - A limit without "not" or "excluded" in its sentence: `is below 4.5\%`, `$m > 4.5$ TeV`.
  - A cell of a simple table: one row of heads, nothing across several columns, only numbers below, its own caption that says nothing about their size or sign, and nothing written above the table that could. A head is a name, or a name with a unit and maybe a power of ten in brackets, like `n ($10^{19}$ cm$^{-3}$)`. The unit can stand in the name of the row or in a column "Unit" instead.
- Rounded values, other units and errors added in squares agree there: `0.938 GeV` and `938.3(4) MeV`, `W/(m K)` and `W m$^{-1}$ K$^{-1}$`. So do two places that give the same name, number and unit letter for letter.
- It says "differs" only when, on top of that, the words around both numbers are the same and nothing sets them apart, like the title of a section, the sentence before, or a sentence behind that goes back to the number. When one of the two also stands somewhere else in the paper, it is a look. `$g_A = 1.246(28)$` in the text and `$g_A = 1.246(82)$` in the abstract is a difference. Sample A and sample B, or 5 K and 300 K, are a look at most. So it rarely says that two numbers differ.
- A number with neither an error nor a unit, like an AUC of 0.87 or 1204 pictures, is mostly passed over. The page says how many were not compared.
- A number in a sentence with a citation is looked up in the paper that it cites. There it never says that two numbers differ, only that they are worth a look, because the other paper has samples and signs of its own. On a server, one press gets those papers from arXiv. In both editions you can also choose a PDF, which your browser reads and doesn't upload. The server keeps only its text, beside the project and not in it.
- A PDF only says where its letters stand, so what is raised or lowered in it is worked out from their places and can come out wrong. So look at the page itself.
- If you have set up [your own model](#ai-help-with-your-own-model), it can look for the passage behind sentences without a number. It has to quote words that stand in the cited paper, or its answer is left out.
- This compares numbers. It can't tell whether a claim is right, and it can't say which of two numbers to trust.
- How much it asks of you depends on how a paper is written. I measured it in three ways, on correct numbers and on mistakes that were planted one at a time, like two digits that changed places, a lost minus sign or MeV for GeV:

|                                                  | Correct numbers listed as worth a look | Planted mistakes shown |
| ------------------------------------------------ | -------------------------------------- | ---------------------- |
| 4 short papers written in the plain ways         | 8 of 31                                | 29 of 29               |
| 12 short papers written to find its faults       | 71 of 128                              | 85 of 86               |
| The abstracts of 20 published lattice QCD papers | 68 of 98                               | 314 of 316             |

- None of the correct numbers was called a difference, and none of the planted mistakes either. The ones that were shown came up as worth a look. A mistake in a number that was on the list anyway counts as shown. In the published abstracts that was the case for 222 of the 316. The other 94 were all shown.
- The tests leave a lot out. The 16 short papers are made up, and they stand in `test/fixtures/claims-papers.json`. The published ones start from text that was already read, so they say nothing about reading LaTeX, and none of their tables counts as a simple one. All 20 are from one field, and I used them while I built this. The comparison with cited papers isn't in these figures. `scripts/claims-bench.ts` runs the last row again.
- It misses numbers in pictures, a right number tied to the wrong thing (the value of another quark, for example), and changes to short numbers like 2 GeV, because those often stand somewhere else too.
- Suggestions that nobody has decided yet are read as if they were accepted, and the page says how many there are.
- The number checks come from [AI Research Auditor](https://github.com/Hariprashad-Ravikumar/AI-Research-Auditor). It knows the names of quantities in lattice QCD and uses them only in papers of that field. In others it goes by values, errors, units and symbols.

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

- Sync with a new or existing repository on GitHub, GitLab, Codeberg or your own GitLab, Forgejo or Gitea, or with any git address over HTTPS or SSH. One button commits, merges and pushes. A git server on your own network has to be named in `OPEN_OVERLEAF_GIT_HOSTS`.
- `git clone` a project from Open-OverLeaf and push back to it. People who have the file open see your push merge into their editor.
- Keep a project in step with a folder on disk, and work on the same files in VS Code, Vim or any other editor. If Dropbox, Nextcloud, Syncthing or iCloud syncs that folder, the project is on all your computers. See [Folder sync](#folder-sync-and-dropbox).
- Let an AI assistant that speaks MCP read a project, compile it, comment and suggest edits. See [AI assistants](#ai-assistants).

**Optional AI help**

- Point Open-OverLeaf at a model on your own machine (Ollama, for example) or at any service with an OpenAI-style API. It can rewrite a selection, draft a passage, explain a compile error and fix it, and look up what a cited paper says.
- Whatever it writes arrives as a suggestion that you accept or reject. With no model set, these buttons don't appear and nothing is sent anywhere.

## Without a server

The browser edition is a folder of plain files. LaTeX itself runs in the page: pdfTeX, BibTeX and makeindex compiled to WebAssembly, with about 55,000 files of TeX Live 2023 that the page fetches as a paper needs them. Put the folder on any web host, or open it from your own computer as in [Try it](#try-it).

- Projects stay in that browser, on that device. Nothing you write is sent anywhere, unless you share a project, or set up a model of your own and ask it. Clearing the site's data deletes them, so there is a button that backs up every project into one .zip.
- After the first compile it works without a connection.
- It has the editor, the visual editor, suggestions, comments, search and replace, history, the check before you submit and all the templates.
- In Chrome, Edge and Opera on a computer it can keep a project in step with a folder. See [Folder sync](#folder-sync-and-dropbox).
- A project can be shared live with a link, without accounts. You bring the relay. See [Writing together in the browser edition](#writing-together-in-the-browser-edition).
- It compares your numbers too, and reads the papers you cite from PDFs. It can't get them from arXiv, which doesn't let other pages read its files.
- AI help works with your own model, which the page asks itself.
- It has no chat, no co-authors who can only suggest, no git sync, XeLaTeX, LuaLaTeX, Biber or Word files. Those need a server. A project's .zip moves it from one to the other.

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

## How the git sync works

![A merge conflict in the git sync window, with buttons to keep mine, keep theirs, edit or mark fixed](docs/screenshots/conflict.png)

Every Open-OverLeaf project is a git repository on the server. The sync button runs the same steps a careful person would run by hand:

1. Commit the edits in the project under your name and email.
2. Fetch the branch from the remote.
3. Merge what your co-authors pushed. If git can merge on its own, it does. If not, the merge stays open and Open-OverLeaf lists the conflicted files. What people write while it is open is saved as a version in History before a choice, or cancelling, takes it away.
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

### Desktop app

The app is Open-OverLeaf for one person on one computer. Download the file for your system from the [release page](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/releases/latest):

| System                      | File                                                                 |
| --------------------------- | -------------------------------------------------------------------- |
| Mac with an Apple chip      | `Open-OverLeaf-0.3.0-mac-arm64.dmg`                                  |
| Mac with an Intel processor | `Open-OverLeaf-0.3.0-mac-x64.dmg`                                    |
| Windows                     | `Open-OverLeaf-0.3.0-win-x64.exe`                                    |
| Ubuntu and Debian           | `Open-OverLeaf-0.3.0-linux-amd64.deb`, or `arm64` for ARM machines   |
| Other Linux systems         | `Open-OverLeaf-0.3.0-linux-x86_64.AppImage`, or `arm64` for ARM ones |

The apps are not signed, because a signature costs money every year. If you'd rather not run an unsigned app, use the browser edition or npm. Your system will warn you the first time:

- **macOS:** drag the app to Applications and open it once. A message says that it can't be opened. Press **Done** there, and not **Move to Trash**. Then go to **System Settings**, **Privacy & Security**, scroll down, press **Open Anyway**, and confirm it. Apple describes this on [its support page](https://support.apple.com/en-us/102445).
- **Windows:** if the browser holds the download back, choose to keep it. When Windows then says "Windows protected your PC", press **More info** and then **Run anyway**.

To check that you have the file that GitHub's machines built, compare its SHA-256 sum with the one in `SHA256SUMS.txt` on the release page:

```bash
shasum -a 256 Open-OverLeaf-0.3.0-mac-arm64.dmg            # macOS
sha256sum Open-OverLeaf-0.3.0-linux-amd64.deb              # Linux
certutil -hashfile Open-OverLeaf-0.3.0-win-x64.exe SHA256  # Windows
```

On Ubuntu install the .deb with `sudo apt install ./Open-OverLeaf-0.3.0-linux-amd64.deb`. This also installs LaTeX from Ubuntu, about 400 MB to download and 1.2 GB on the disk. If you have TeX Live from somewhere else, leave Ubuntu's out:

```bash
sudo apt install --no-install-recommends ./Open-OverLeaf-0.3.0-linux-amd64.deb
```

An AppImage has to be allowed to run before you open it: `chmod +x Open-OverLeaf-0.3.0-linux-x86_64.AppImage`, or tick that in the file's properties. Ubuntu 24.04 and later don't let an AppImage use the browser's sandbox, so the AppImage says so there and closes. The .deb brings the rule that allows it.

What to know about it:

- **LaTeX** is not in the app, because TeX Live takes several GB. Only the .deb brings one, from Ubuntu or Debian. The app looks for MacTeX, TeX Live, MiKTeX and TinyTeX where their installers put them. MiKTeX also needs Perl for latexmk. Without LaTeX everything works except compiling. Git is in the app.
- **Your projects** are in the app's data folder, which **File**, **Open the Data Folder** shows. If you have run Open-OverLeaf on this computer before, the app asks once whether to use those projects. Removing the app leaves them where they are.
- **Folder sync** works with any folder that you choose.
- **Sharing by link doesn't work from the app**, since its server answers only on your computer. Write with others through git or a shared folder, put the project on a server, or open its .zip in the browser edition and [share it from there](#writing-together-in-the-browser-edition).
- **The app's server answers only the app's window.** The two talk inside the app and not over the network. Other programs and web pages get no answer, also while the server is starting again. For git or an AI assistant you make an access token, as on a server. The projects themselves are ordinary files in the data folder, so any program that runs under your name can read them, as it can your other files.
- **A git server with a certificate from your university or company** works once your system trusts that certificate. If the app says that it doesn't, ask for the certificate file, add it, and start the app again:
  - **Windows:** open the file, then **Install Certificate** and **Place all certificates in the following store**, and choose **Trusted Root Certification Authorities**.
  - **macOS:** open the file, which adds it to Keychain Access. Open it there, and under **Trust** choose **Always Trust**.
  - **Ubuntu and Debian:** the name has to end in `.crt`. `sudo cp name.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates`.
- **It connects to two places by itself.** Once a day it asks GitHub whether there is a newer version, and shows a line if so. You can turn that off in the Help menu. On Windows and Linux it also downloads the dictionary for the spell check from Google's server, as Chrome does. It never updates itself.

On every change to the code, GitHub's test machines build the app for macOS (Apple chip and Intel), Windows and Ubuntu (Intel and ARM), install it, and make, compile and import a project in it. I haven't tried the installers on computers outside GitHub yet.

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

Single-user mode has no login at all, so keep the server on 127.0.0.1 (the default), on a computer that is yours alone.

## Connecting GitHub, GitLab, Codeberg or your own server

1. In Open-OverLeaf, open your name in the top right, then **Account and Git**.
2. Set your name and the email for commits. To have commits count on your GitHub profile, use an email on your GitHub account or your GitHub no-reply address. Open-OverLeaf fills in the no-reply address when you connect, if the field is empty.
3. Under **Git hosts**, choose where your repositories are and follow the steps there to a token:
   - **GitHub:** a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for the repositories Open-OverLeaf may use, with **Contents: Read and write**. To create new repositories from Open-OverLeaf, use a classic token with the `repo` scope instead.
   - **GitLab:** a personal access token with the scope `api`. Without new repositories, `read_api` and `write_repository` are enough.
   - **Codeberg, Forgejo and Gitea:** an access token with read and write for **repository** and **user**. Without new repositories, **user** needs only read.
   - **Another server:** the same tokens, and the address of the server. It has to start with `https://`.
4. Paste the token into Open-OverLeaf. It is encrypted on the server (AES-256-GCM) and used only for your own syncs with that host.

You can connect several hosts and choose one when you create, link or import a repository.

If your git server is on your own network, name it in `OPEN_OVERLEAF_GIT_HOSTS` (see [Configuration](#configuration)). If it has a certificate that you made yourself, start Open-OverLeaf with `NODE_EXTRA_CA_CERTS` and `GIT_SSL_CAINFO` set to a file with that certificate. For `GIT_SSL_CAINFO` the file also needs the certificates of the other hosts you use, because git then trusts only what is in it.

The sync with Forgejo is tested against a real server on every change. GitLab is tested against a stand-in that I wrote from its documentation, so if something is off there, [open an issue](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/issues/new/choose).

`owner/repo` on its own always means a repository on GitHub. For any other host, enter the whole address or pick from the list. The list has up to 500 repositories, or 250 on Codeberg, Forgejo and Gitea, and says so when there are more.

Public repositories can be imported without a token. SSH URLs (`git@github.com:owner/repo.git`) use the SSH keys of the account Open-OverLeaf runs under.

### Writing with a co-author

- **On the same Open-OverLeaf server:** share the project. You edit together live.
- **Without an account:** under Share, make a link to read, to suggest or to edit and choose **Anyone, with just a name**. Whoever opens it gives a name and is in. Turning the link off ends their access at once. A guest who wants to stay can make an account, or gets one from the admin if sign-up is closed, and keeps their comments.
- **In their own editor:** a co-author with an account on your server can clone the project with git. See [Git access](#git-access).
- **On different servers:** one person links the project to a repository (the Git button, then **Create a new one**). The other imports the repository from the projects page. From then on, each of you presses **Commit, pull and push** when you want to exchange work. A co-author who prefers their own editor can use plain git on the same repository.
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
- Two people can strike, accept, reject or undo the same words at the same moment. See [what happens to those words](#limitations). The versions in History have the text from before. Each browser makes its own PDF and keeps its own history. The answers to reviewers stay in the browser where they were written.
- Sharing needs Chrome or Edge 137, Firefox 129 or Safari 17, or newer.

## Git access

Open the menu on the project's name and choose **Work in your own tools**. It shows a `git clone` address. Git asks for a password: use your username and an access token, which you make in the same window or under **Account and Git**.

A push merges into the live documents, so people who are typing keep their text. A push is only taken when it has everything that is in the project, so it can be refused while somebody types. Pull and push again then, best when nobody is typing. Viewers can clone and can't push. Reviewers can't push either, because a push can't arrive as suggestions.

## AI assistants

Open-OverLeaf speaks MCP, the protocol that assistants such as Claude Code and Cursor use to reach other tools. **Work in your own tools** in a project's menu shows the address and makes the access token. For Claude Code, for example:

```bash
claude mcp add --transport http open-overleaf http://localhost:3210/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

The assistant can list and read files, search, compile and read the errors, run the check before you submit, comment, and suggest edits. It works with your own access to each project, and its edits arrive as suggestions that a person accepts or rejects. The same token also opens your projects over git, so give it only to an assistant you trust. What the assistant reads goes to whoever runs it.

![Work in your own tools, with the address for git, the address for assistants and a button for each token](docs/screenshots/tools.png)

## Folder sync, and Dropbox

A project can be kept in step with an ordinary folder, in both directions. Edit the files in VS Code or Vim, or put the folder inside Dropbox. Open-OverLeaf looks at both sides every two seconds. You turn it on in the project's menu, under **Work in your own tools**. Which folder it can be depends on how you run Open-OverLeaf:

| How you run it                                              | The folder                                                                                                |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| On your own computer, in single-user mode on `127.0.0.1`    | Any folder. You type its path, in a browser on that computer.                                             |
| The desktop app                                             | Any folder that you choose in the system's window                                                         |
| On a server for several people                              | The admin sets `OPEN_OVERLEAF_SYNC_DIR` to one folder, and each project gets a folder of its own in there |
| The browser edition, in Chrome, Edge or Opera on a computer | Any folder that you choose in the browser's window. Firefox and Safari can't open folders.                |

In the browser edition the sync runs while the page is in front, and once more when you switch to another program. After you close the page, the browser may ask for the folder again. A line over the editor says so, with a button to reconnect.

What happens to a file:

- **Changed on one side:** it is copied to the other. Text that is open in the editor changes in place.
- **An older file comes back**, from a disk that had been away or from an editor that still had the old text open: the folder's text counts as the newer one and replaces the project's. What it takes away is saved as a version in History first, and a message says so when it had been written in Open-OverLeaf. If no version can be saved, nothing is replaced.
- **Changed on both sides, in different lines:** the lines are merged, nearly as git does it.
- **Changed on both sides, in the same lines or in lines right next to each other:** the project's version keeps the name. The folder's version is saved beside it, on both sides, with a name like `main (from folder 2026-12-30 19.05).tex`.
- **Deleted on one side:** it is deleted on the other. Before a file goes from the project, a version is saved in History. If the other side has changed the file in the meantime, the file stays.
- **All files gone at once**, as with an unplugged disk: nothing is deleted from the project. The server writes them again into an empty folder, or waits when the disk itself is missing. When other files are in their place, it asks first. Another paper from the same template counts as other files, also with the same class, style and references. If one of its `.tex` files is the same as yours, or most of its figures are, it counts as the same folder: then what is missing there goes from the project, a message names it, and History has it. The browser edition always asks about an empty folder.
- **While a git merge is open** in the project, the folder waits, and a line over the editor says so. What you write in the folder until then comes in when you have finished or cancelled the merge.

If the folder has files in it when you start, they become part of the project. Where a file is on both sides and differs, you get both versions. What LaTeX, editors, sync apps and disks usually leave behind is left out, like `main.aux`, `_minted-main` or `.main.tex.swp`, and so are `.git`, `node_modules` and links. A PDF that you compile in the folder does come in. A file whose name a project cannot have, for example one with a backslash, stays where it is, and the dialog names it.

Any folder can only be chosen where the computer is yours alone. The server has to listen on `127.0.0.1` with no `OPEN_OVERLEAF_HOSTS`, and the browser has to run on the same computer, with no proxy in between. Single-user mode has no sign-in, so don't use it on a computer that several people sign in to, like the login node of a cluster: each of them can open `127.0.0.1` and act as you. Don't put a proxy or a tunnel in front of it either, because some don't say that a request came from outside.

A project that you share in the browser edition can have a folder too, and so can your co-authors' copies of it, but each copy needs a folder of its own, and not one inside the other. If two of them wrote to one Dropbox folder, the same words would come twice, once through the relay and once through the folder. So Open-OverLeaf leaves a small file in the folder, `.open-overleaf-folder.json`, and asks when another copy of the project is in step with it already. If you choose to use it all the same, the other copy stops. On a computer that Dropbox hasn't reached yet this can't be seen. With a link to read you can't choose a folder.

### What goes from a shared project to a folder

Others can write in a shared project, and editors, shells, git and build tools run some files by themselves. So only the files of a paper go from a shared project to a folder:

| Files                | Endings                                                                                                                                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text and styles      | `.tex`, `.ltx`, `.sty`, `.cls`, `.clo`, `.def`, `.dtx`, `.ins`, `.fd`, `.ldf`, `.lco`, `.inc`, `.tikz`, `.pgf`, `.pdf_tex` and its like, `.xmpdata`, and the `.cfg` files of common packages such as `biblatex.cfg` and `hyperref.cfg` |
| References and lists | `.bib`, `.bst`, `.bbx`, `.cbx`, `.dbx`, `.lbx`, `.bbl`, `.ist`, `.ind`, `.gls`, `.acr`, `.nls`                                                                                                                                         |
| Figures              | `.pdf`, `.png`, `.jpg`, `.jpeg`, `.jp2`, `.gif`, `.webp`, `.bmp`, `.tif`, `.tiff`, `.svg`, `.eps`, `.ps`, `.mps`                                                                                                                       |
| Data                 | `.txt`, `.csv`, `.tsv`, `.dat`                                                                                                                                                                                                         |
| Fonts and colors     | `.otf`, `.ttf`, `.ttc`, `.pfb`, `.pfm`, `.afm`, `.tfm`, `.vf`, `.enc`, `.map`, `.mf`, `.icc`                                                                                                                                           |
| Notes                | `README`, `NOTES`, `TODO`, `CHANGELOG`, `LICENSE`, with or without `.md`                                                                                                                                                               |

Everything else stays where it is: scripts such as `.py`, `.R`, `.lua` and `.sh`, `Makefile`, `latexmkrc`, `.json` and `.yml` files, R Markdown and `.Rnw`, hidden files and folders, and names with signs like `~`, `$`, `&`, `;`, `:` or `%`. Letters of any language, spaces, apostrophes, dashes, `#` and `°` are fine. `CMakeLists.txt` and `config.ps` stay too, because programs read them.

- This holds as soon as somebody else could write or suggest in the project. It goes on after the sharing ends, in copies of the project, and in a project that links a file from it. It is the same when you copy a project that somebody else let you only read, or link a file from it.
- New files of other kinds in your folder don't go to the project. Those that were in both before stay yours: what you change in the folder goes to the project, and what others change in the project doesn't go to your folder.
- The dialog lists what is held back on either side, and says so when only the name is the reason. If you want such a file in the folder, read it and save it there yourself.
- A .zip of the project, a clone and a sync with git have all files. Look at what others added before you open them in an editor. With an account on your server, or with git access to your repository, people can add any file.
- The list goes by names. What stands inside a `.tex` file is run by TeX, so don't turn on shell escape for a paper that others can edit.

On a server with Docker, mount the folder first:

```bash
docker run -d --name open-overleaf -p 127.0.0.1:3210:3210 -v ool-data:/data \
  -v ~/Dropbox/Papers:/sync -e OPEN_OVERLEAF_SYNC_DIR=/sync ghcr.io/hariprashad-ravikumar/open-overleaf
```

The container writes as user id 10001, so the folder has to be writable for that user. If that is a nuisance, run Open-OverLeaf without Docker on the computer that has Dropbox.

## AI help with your own model

Off until an admin sets it, under **Account and Git** or with the variables below. For a model on the same computer, start Ollama and use `http://127.0.0.1:11434/v1` as the address. From inside Docker, that computer is `http://host.docker.internal:11434/v1` (on Linux, add `--add-host host.docker.internal:host-gateway`).

If you use an outside service instead, the text you ask about is sent to that service.

In the browser edition, set the model under **This browser**. The page asks the address itself, so Ollama has to allow it: start it with `OLLAMA_ORIGINS` set to the address of the page. Safari may refuse an address without https. The key is kept in that browser, readable by anyone who uses it.

## Configuration

Set these as environment variables (or the matching `bin/open-overleaf.js` flags).

| Variable                                                                 | Default            | What it does                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPEN_OVERLEAF_PORT`                                                     | `3210`             | Port to listen on (`--port`)                                                                                                                                                                 |
| `OPEN_OVERLEAF_HOST`                                                     | `127.0.0.1`        | Address to bind; `0.0.0.0` to serve a network (`--host`)                                                                                                                                     |
| `OPEN_OVERLEAF_DATA_DIR`                                                 | `~/.open-overleaf` | Projects, history, database and keys (`--data`)                                                                                                                                              |
| `OPEN_OVERLEAF_SINGLE_USER`                                              | `false`            | No sign-in, one local account (`--single-user`)                                                                                                                                              |
| `OPEN_OVERLEAF_ALLOW_SIGNUP`                                             | `false`            | Let anyone who reaches the server create an account; the admin can change it later                                                                                                           |
| `OPEN_OVERLEAF_GUESTS`                                                   | `true`             | `0` turns off links that need no account; the admin can also do that in the app                                                                                                              |
| `OPEN_OVERLEAF_COMPILE_TIMEOUT`                                          | `240`              | Seconds before a compile is stopped                                                                                                                                                          |
| `OPEN_OVERLEAF_MAX_UPLOAD_MB`                                            | `50`               | Largest file upload                                                                                                                                                                          |
| `OPEN_OVERLEAF_MAX_IMPORT_MB`                                            | `500`              | Largest zip that becomes a project                                                                                                                                                           |
| `OPEN_OVERLEAF_SNAPSHOT_MINUTES`                                         | `5`                | How often history saves a version while people edit                                                                                                                                          |
| `OPEN_OVERLEAF_SHELL_ESCAPE`                                             | `false`            | Allow `\write18` and project `latexmkrc` files. Only for trusted users                                                                                                                       |
| `OPEN_OVERLEAF_SECURE_COOKIES`                                           | `false`            | Set when Open-OverLeaf runs behind HTTPS                                                                                                                                                     |
| `OPEN_OVERLEAF_SYNC_DIR`                                                 | none               | Folder that projects can sync with                                                                                                                                                           |
| `OPEN_OVERLEAF_AI_URL`, `OPEN_OVERLEAF_AI_MODEL`, `OPEN_OVERLEAF_AI_KEY` | none               | Address, model name and key for the AI help                                                                                                                                                  |
| `OPEN_OVERLEAF_SANDBOX`                                                  | `auto`             | `off` stops confining compiles to their own project                                                                                                                                          |
| `OPEN_OVERLEAF_PRIVATE_URLS`                                             | `false`            | Let .bib addresses, linked files and git remotes point at your own network (on in single-user mode)                                                                                          |
| `OPEN_OVERLEAF_GIT_HOSTS`                                                | none               | Git servers on your own network that projects may sync with, for example `git.lab.example,10.0.0.5`                                                                                          |
| `OPEN_OVERLEAF_LOCAL_GIT`                                                | `false`            | Let people import from and sync with git folders on the server itself. Only for trusted users. In single-user mode on `127.0.0.1` the person at that computer can do it without this setting |
| `OPEN_OVERLEAF_ANY_FOLDER`                                               | `true`             | `0` stops [folder sync](#folder-sync-and-dropbox) from using any folder in single-user mode on `127.0.0.1`                                                                                   |
| `OPEN_OVERLEAF_RELAY`                                                    | `false`            | `1` makes this server a relay for shared projects of the browser edition                                                                                                                     |
| `OPEN_OVERLEAF_TRUST_PROXY`                                              | none               | Reverse proxies that are not on this machine, each as an address or a range such as `172.16.0.0/12`                                                                                          |
| `OPEN_OVERLEAF_RELAY_MB`                                                 | `2000`             | How much the relay keeps, for all shared projects together                                                                                                                                   |
| `OPEN_OVERLEAF_HOSTS`                                                    | none               | Host names that single-user mode answers to, besides localhost and IP addresses                                                                                                              |

To put Open-OverLeaf on the internet, run it behind a reverse proxy with HTTPS (Caddy, nginx, Traefik), set `OPEN_OVERLEAF_SECURE_COOKIES=true`, and forward websockets on `/ws/`, and on `/relay/` if this server is a relay.

Some limits count for each address that visitors come from. The proxy says which one that is, and Open-OverLeaf believes a proxy on the same machine. In Docker, even a proxy on the same machine has an address of Docker's network, so all visitors look like one person and share those limits. Name that network then, for example `OPEN_OVERLEAF_TRUST_PROXY=172.16.0.0/12`, but only if nobody can reach the server past the proxy. `docker network inspect` shows the network.

## Security

Open-OverLeaf is built for people who trust each other enough to share a server, such as a research group or a small lab.

- On Linux, each compile runs in a sandbox (Landlock, which also works inside Docker). A document can read its own project and the TeX installation, write to its own build folder, and nothing else. It has no TCP network access on Linux 6.7 or newer.
- Without the sandbox (macOS and Windows without Docker, or a kernel older than 5.13), a server with several accounts refuses LuaLaTeX, because Lua code can open any file. pdfLaTeX and XeLaTeX run in TeX's paranoid file mode.
- Documents compile with shell escape off and project `latexmkrc` files ignored, so a document can't run programs. The server's settings and keys are kept out of its environment.
- The server checks every edit against the person's role, so a viewer can't write and a reviewer can only suggest.
- Guests come in only through a link whose owner allowed it. They reach that one project and get no projects of their own, git access, tokens or AI help. If documents may run programs (shell escape), guests can only view. If compiles run without the sandbox, they can view or suggest.
- A link to edit without an account is off until the owner turns it on. Anyone with this link can change and delete files, add references and choose the main file. They can't change the other settings, restore a version, invite people, or link files from elsewhere. The versions from before stay in History. If the project syncs with GitHub or a folder, what a guest changes goes there with the next sync, like everybody's changes. A synced folder or git brings the project to other computers, where programs run some files by themselves. So guests can add, change, move and delete only the files of a paper, by [the same list as for folders](#what-goes-from-a-shared-project-to-a-folder). Scripts, `latexmkrc`, hidden files like `.vscode` and `.github/`, and the files of build services are closed to them. In the browser edition the same goes for whoever opens a link to edit. There somebody could change the app in their own browser to get around it, and then what keeps such a file off your disk is the rule for folders. All guests of a project together can add 300 MB a day.
- The relay for the browser edition is off until you turn it on. It then takes connections from any web page, because the keys in a link are the whole permission. It reads no cookie, touches no project or account, and keeps its data in a file of its own (`relay.db`). It allows 64 connections at a time and 10 new shared projects an hour for each address, and deletes what nobody opened for 30 days.
- Git never creates symbolic links from what co-authors push, and the editor refuses symlinks inside a project.
- Every state-changing request needs a custom header, which blocks cross-site request forgery. Websockets check the page origin, and a content security policy blocks outside scripts.
- .bib addresses can't point at the server itself or its network unless you allow it.
- Passwords are hashed with scrypt, access tokens with SHA-256, and login attempts, sign-ups and new guests are rate limited. Tokens for GitHub and other git hosts, Zotero keys and the AI key are encrypted.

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
- `relay.db` the sealed changes that a relay passes on, if this server is one

## Contributing

Open-OverLeaf is new, and the most useful thing you can do right now is try it on your own paper and report what breaks. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set it up, run the tests and add a template. The [good first issues](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22) each name the files to change and how to tell when it's done.

I built this with a lot of help from Claude, and AI-assisted pull requests are fine if you have run and read the code yourself.

## Development

```bash
npm install
npm run dev        # API on :3210 with reload, Vite on :5173
npm test           # against real servers, TeX and git
node scripts/e2e.mjs   # several people in real browsers (needs Playwright)
npm run typecheck
npm run format
npm run build:browser  # the edition without a server
```

The desktop app is in `desktop/`, with a `package.json` of its own, so that nobody else has to download Electron:

```bash
npm run build:client
cd desktop
npm ci --ignore-scripts && npm run fetch   # Electron and git
npm start                                  # the app from the source
npm run pack                               # the installers for your system, in desktop/out
```

`scripts/screenshots.mjs` and `scripts/demo.mjs` make the pictures in this README from a running server.

The tests need git and TeX Live with latexmk. [CONTRIBUTING.md](CONTRIBUTING.md#set-up) lists the packages. The sync tests run two separate Open-OverLeaf servers against one bare repository, the way two co-authors would. The UI tests run the real browser bundle in jsdom against a live server.

## Limitations

- You run it yourself. There is no hosted version.
- The desktop apps are not signed, and they don't update themselves.
- Word files lose page layout and most packages on the way in and out. Pandoc does the conversion, so check the result.
- Single sign-on, audit logs and managed accounts are not built in.
- There is no direct sign-in to Dropbox, Mendeley or ReadCube. Folder sync and .bib files cover those.
- A main document in a subfolder can use files beside it and files named from the top folder, but not `../` paths. Version 0.2.0 and older only find files named from the top folder.
- Two or three people can strike, accept, reject or undo the same words at the same moment, on a server and in shared browser projects, also when one of them has no connection for a while. In more than 400,000 random tests with many changes in one short line, no word that was in the paper was lost, doubled or put in another order. Your undo turns round only what you did, and leaves what somebody else has decided meanwhile.
- What you do without a connection can still come out differently from what you meant, when others work on the same words meanwhile. New words that you typed inside a passage stand in front of it when somebody else deleted or struck that passage and then brought it back. A word that you deleted is there again when somebody else struck it and took that back. And a reviewer's change can be turned down (in about 1 of 300 such tests). The file then opens again, and what they typed comes back as suggestions.
- When another program (git, a synced folder, an upload) writes over most of a suggested word, or writes inside a suggestion, what is left there counts as ordinary text and no longer as a suggestion. When it changes only a letter or two of the word, the new letters are ordinary text and stay if you reject the suggestion.
- Striking a very large part of a paper at once as a suggestion takes a while. For 100,000 letters in a long paper with many suggestions the window stood still for about 7 seconds in a test, and then all of it was there.
- When a reviewer undoes a change in words that somebody else struck and brought back, letters can stand in the wrong order in the reviewer's own window until the server answers. Without a connection that lasts until they are back. The file keeps the right order.
- Offline typing is kept only while the tab stays open.
- A GitLab server that lives under a path, like `https://example.org/gitlab`, can't be connected with a token. A token here belongs to a whole server, never to a part of one. SSH addresses work.
- Git LFS works in part, and only when it is set up for the account that runs the server. The repository says where its large files are fetched from, so on a shared server leave Git LFS off unless you trust everyone who has an account. Without it, a project gets the short text that stands in for such a file.
- A picture that you upload in the app to a repository that keeps pictures in Git LFS doesn't reach your co-authors through git. They get the short text, and so does History. The picture itself stays in the project. Send it to them another way, or push it with your own git.
- If the LFS server asks for a sign-in, an import fetches the files, but a later sync that brings a new one stops with a message. Nothing changes then on either side.
- With more than 250 repositories on Gitea, or on Forgejo before version 11, the list to pick from can miss the newest ones. Type the address instead.
- Lookups by DOI and arXiv number, getting papers from arXiv, and the Zotero link were tested against stand-in servers, not yet against the live services.
- The writing checker reads English only. It marks words and sentences, and doesn't rewrite paragraphs or judge the tone. With a model set up, it can suggest another wording for a sentence.
- The writing checker is wrong sometimes. On thirteen published papers that it was not tried on before, about one mark in six was wrong, most of them names and rare terms. It is better at spelling than at verbs, and it misses mistakes: a slip that makes another good word, a rare word that is far from every known one, and an unusual slip that the paper repeats three times. An environment for code or tables whose name doesn’t say what it is, and that isn’t defined in the paper, is read as text.
- One TeX installation serves every project on a server, so per-project TeX Live versions are not possible. The Docker image has TeX Live 2025.
- The server has been tested on Linux. For the desktop app the tests also run on Windows, and GitHub's machines compile a paper in it on macOS and Windows. Nobody has tried it on another Mac or Windows computer yet.

## License

MIT. See [LICENSE](LICENSE).
