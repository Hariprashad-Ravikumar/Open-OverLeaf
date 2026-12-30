import { chromium } from 'playwright';
import fs from 'node:fs';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
fs.mkdirSync('out', { recursive: true });
for (const f of fs.readdirSync('mocks').filter((x) => x.endsWith('.html'))) {
  await p.goto('file://' + process.cwd() + '/mocks/' + f);
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(300);
  await p.screenshot({ path: 'out/' + f.replace('.html', '.png') });
}
await b.close();
