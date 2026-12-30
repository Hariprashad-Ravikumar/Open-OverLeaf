/** The language of the spelling check. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { documentLanguage, readSpelling } from '../shared/spelling.js';
import { startServer, signedIn, client, type Client } from './helpers.js';
import { openApp } from './ui-page.js';

test('the language comes from babel, polyglossia or the class', () => {
  const cases: [string, string | null][] = [
    ['\\documentclass{article}', null],
    ['\\documentclass{article}\\usepackage[english]{babel}', 'en-US'],
    ['\\documentclass{article}\\usepackage[english,ngerman]{babel}', 'de-DE'],
    ['\\documentclass{article}\\usepackage[main=british,french]{babel}', 'en-GB'],
    ['\\documentclass[a4paper,french]{article}\\usepackage{babel}', 'fr-FR'],
    ['\\documentclass[ngerman]{scrbook}\\usepackage[english]{babel}', 'en-US'],
    ['\\documentclass[12pt,brazil]{abntex2}', 'pt-BR'],
    ['\\usepackage{polyglossia}\\setmainlanguage{german}', 'de-DE'],
    ['\\setdefaultlanguage[variant=british]{english}', 'en-GB'],
    ['\\setmainlanguage[variant=uk]{english}', 'en-GB'],
    ['\\usepackage[english]{babel}\\babelprovide[import,main]{telugu}', 'te'],
    ['%\\usepackage[ngerman]{babel}\n\\usepackage[spanish]{babel}', 'es-ES'],
    ['\\usepackage[klingon]{babel}', null],
  ];
  for (const [tex, want] of cases) assert.equal(documentLanguage(tex), want, tex);
  assert.deepEqual([readSpelling('de-DE'), readSpelling('off'), readSpelling(''), readSpelling(null)], ['de-DE', 'off', null, null]);
  for (const bad of ['de', '"><b>', 7, {}, 'xx-XX']) assert.equal(readSpelling(bad), undefined);
});

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
});
after(() => srv.stop());

test('the text is checked in the language of the document, until someone picks another or turns it off', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Arbeit', template: 'blank' });
  await ada.call(
    'PUT',
    `/api/projects/${id}/upload?path=main.tex`,
    '\\documentclass{article}\\usepackage[ngerman]{babel}\\begin{document}Hallo\\end{document}',
    true,
  );
  const page = await openApp(srv.base, ada.cookie, `/project/${id}`);
  try {
    const text = await page.until(() => page.$('.cm-content'), 'the text');
    assert.deepEqual([text.getAttribute('lang'), text.getAttribute('spellcheck')], ['de-DE', 'true']);
    await page.press('.left-column button', 'Settings');
    const pick = await page.until(() => page.field('Language of the spelling check'), 'the setting');
    assert.equal(page.text(pick.querySelector('option')), 'As in the document: German');
    page.choose(pick, 'off');
    await page.until(() => text.getAttribute('spellcheck') === 'false' && !text.hasAttribute('lang'), 'no check');
    page.choose(pick, 'en-GB');
    await page.until(() => text.getAttribute('lang') === 'en-GB', 'the other language');
    assert.deepEqual(page.errors, []);
  } finally {
    page.close();
  }
  assert.equal((await ada.call('GET', `/api/projects/${id}`)).spelling, 'en-GB');
  await assert.rejects(ada.call('PATCH', `/api/projects/${id}`, { spelling: 'klingon' }), /Unknown language/);

  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  const bob = client(srv.base);
  await bob.call('POST', '/api/login', { username: 'bob', password: 'correct horse' });
  const { token } = await ada.call('POST', `/api/projects/${id}/share-links`, { role: 'reviewer' });
  await bob.call('POST', `/api/join/${token}`);
  await assert.rejects(bob.call('PATCH', `/api/projects/${id}`, { spelling: 'off' }), /403/);
});
