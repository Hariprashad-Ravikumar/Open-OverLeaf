# Contributing to Open-OverLeaf

Bug reports, papers that won't compile, new templates and code are all welcome. You don't need to know the whole code base for any of them.

## Ways to help

- **Try it on a real paper** and [report what breaks](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/issues/new/choose). A small document that shows the problem is worth more than a long description.
- **Pick a starter issue.** Issues labeled [good first issue](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22) say which files to look at and how to tell when it's done. The ones labeled [help wanted](https://github.com/Hariprashad-Ravikumar/Open-OverLeaf/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22help%20wanted%22) are bigger, or need a machine or an account that I don't have.
- **Add a template** for a journal or a university. See [Adding a template](#adding-a-template).

Leave a comment on an issue before you start, so two people don't write the same thing. You don't have to wait for an answer. For something large that has no issue yet, open one first so we can agree on the approach.

## Set up

You need Node.js 22.13 or newer, git, and TeX Live with latexmk. On Debian or Ubuntu this installs the packages that the tests use:

```bash
sudo apt-get install --no-install-recommends latexmk latexdiff pandoc poppler-utils ghostscript python3-pygments lmodern texlive-latex-base \
  texlive-latex-recommended texlive-latex-extra texlive-bibtex-extra biber texlive-fonts-recommended texlive-xetex texlive-luatex texlive-publishers \
  texlive-science texlive-pictures texlive-plain-generic
```

Fork the repository on GitHub, then:

```bash
git clone https://github.com/YOUR-NAME/Open-OverLeaf.git
cd Open-OverLeaf
npm install
npm run dev
```

Open <http://localhost:5173>. The page and the server both reload when you save a file. Development uses the same data folder as a normal run (`~/.open-overleaf`). To keep your own papers out of it, start it with `OPEN_OVERLEAF_DATA_DIR=/tmp/ool npm run dev`.

## Check your change

```bash
npm run typecheck
npm run format
npm test
```

The tests start real servers and run real TeX and git, so the full set takes a minute or two. While you work, run one file:

```bash
node --test --import tsx test/compile.test.ts
```

Tests for a program that is not there are skipped and say so. If tests fail with `File 'siunitx.sty' not found` or something similar, a TeX package from the list above is missing.

CI runs the same checks on Node 22 and 24, then drives several people through the editor in Chromium and builds the Docker image.

## Where things are

| Folder             | What it holds                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/src`       | The API (`app.ts`), projects and files (`service.ts`), live editing (`collab.ts`), compiling (`compile.ts`, `sandbox.ts`, `preamble.ts`), git (`git.ts`, `githttp.ts`, `github.ts`)              |
| `client/src`       | The React app. `pages/` has the project list and account pages, and `editor/` has the screen of a project: `shell/` its frame, `notes/` comments and suggestions, `page/` the PDF and reading it |
| `shared`           | Code that more than one side uses: BibTeX, tracked changes, search, TeX's log and the checks before submitting                                                                                   |
| `client/src/local` | What takes the server's place in the browser edition: projects in the browser's database, and TeX in a web worker                                                                                |
| `browser`          | Builds that TeX: `engine/build.sh` compiles pdfTeX to WebAssembly, `pack.mjs` packs TeX Live, `serve.mjs` tries the result                                                                       |
| `templates`        | One folder for each template                                                                                                                                                                     |
| `test`             | Tests, run with Node's own test runner. `helpers.ts` starts a server and signs people in                                                                                                         |
| `scripts`          | Browser checks, screenshots and release checks                                                                                                                                                   |

The [Architecture](README.md#architecture) section of the README shows how the parts talk to each other.

## Adding a template

1. Make a folder in `templates/` with a `main.tex` and a `template.json` like the ones already there. `group` is the heading it stands under in the list. `{{TITLE}}` and `{{AUTHOR}}` are filled in when someone creates a project.
2. Write the sample text yourself. Use a document class that TeX Live already has, so no class file has to be copied into this repository.
3. Make its picture: `python3 scripts/template-pictures.py your-folder` (it needs Pillow and pdftoppm).
4. Run `node --test --import tsx test/compile.test.ts`. It compiles every folder in `templates/`.

## Pull requests

- Keep each one to a single change and link the issue it closes.
- If you change behavior, add a test that fails without your change.
- For anything people can see, attach a screenshot.
- Update the README when a feature or a setting changes.

## Using AI tools

Open-OverLeaf was built with a lot of help from Claude, so AI-assisted pull requests are fine. Run the code yourself, read every line before you send it, and be ready to answer questions about it in your own words. Say in the pull request that you used one.

## Security problems

Please don't open a public issue for a security hole. Write to me first through [my website](https://hariprashad-ravikumar.github.io/).

## License

By contributing you agree that your work is released under the [MIT license](LICENSE), like the rest of the project.
