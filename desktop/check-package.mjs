// Looks at the app as it was installed: node check-package.mjs <its resources folder>. Ends with 1 when something is in there that must not be.
import fs from 'node:fs';
import path from 'node:path';
import { isDotNet, leftOut } from './git-files.mjs';

const resources = process.argv[2];
const git = path.join(resources, 'git');
const windows = process.platform === 'win32';
const files = fs.readdirSync(git, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
const wrong = files
  .map((f) => path.join(f.parentPath, f.name))
  .filter((f) => leftOut(f, windows) || /credential-manager|coreclr|hostfxr/i.test(f) || isDotNet(f));
for (const f of wrong) console.log(`Not allowed in the app: ${path.relative(resources, f)}`);
for (const f of ['Git.txt', 'Electron.txt', 'Chromium.html', 'Packages.txt', 'Open-OverLeaf.txt'])
  if (!fs.existsSync(path.join(resources, 'licences', f))) wrong.push(f) && console.log(`Its licence is missing: ${f}`);
if (files.length < 50) wrong.push('git') && console.log(`Git has only ${files.length} files`);
console.log(`${files.length} files of git, ${wrong.length} things wrong`);
process.exitCode = wrong.length ? 1 : 0;
