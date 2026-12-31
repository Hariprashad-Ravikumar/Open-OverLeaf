/**
 * For trying out the desktop app: a stand-in for a GitLab, with a certificate that nobody knows. It goes on until it is ended.
 * node --import tsx test/desktop-host.ts <folder>, which gets its certificate and its address.
 */
import fs from 'node:fs';
import path from 'node:path';
import { certificate, coAuthor, standIn } from './githost.js';

const to = process.argv[2];
fs.mkdirSync(to, { recursive: true });
const at = certificate();
const host = await standIn('gitlab', at);
const bare = host.add('group/paper');
coAuthor(bare).push('from-there.tex', 'A paper from there.\n');
fs.writeFileSync(path.join(to, 'host.crt'), at.cert);
fs.writeFileSync(path.join(to, 'origin.txt'), host.origin);
