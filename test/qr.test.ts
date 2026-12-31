/** The small code that takes a phone to an address. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { correction, qrCode, qrPath } from '../client/src/qr.js';

/** Made with the LaTeX package qrcode, which was written by other people: the text, its version, and all squares or their SHA-256. */
const KNOWN: [text: string, version: number, squares: string][] = [
  ['Papers at home', 1, 'fe8bfc11106e8ebb7515dbacaec17507faafe010008bdfcd4735bbe124b04b00a905807157fa87504901ba9405d03fee8021042a0fea448'],
  [
    'https://papers.example.org/same/Zk3v9Q-_aB1cD2eF3gH4iJ5kL6mN7oP8',
    5,
    'fecc9f63fc17a3ae106eb8e5d8bb7409da95dbaf0944aec10a819507faaaaaafe0095d6b009fba0764bcafe507e7a5966ecdb3c001b30d7b2a5838a0f4874a9864' +
      'b98ce2dbe7a492e76ec26776f2b8aa82392918d4a43d9293fb76ad9eb10f1a7c7a45acda51f8c615553d35e5277d83b65f9b1d616395d63eab48bcaf6b2d2105d8' +
      'e13dadfd805f2f3c53fbbdc62a7055528b10bad0ad7f8dd4205cf36e8519693b042a83297fe8ab99d08',
  ],
  [
    'https://papers.example.org/same/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-0123456789-bbbbbbbbbbbbbbbbbbbbbbbb',
    7,
    '1ca02d83bed2532e6596f42d2bdba3ac65fa01f69bfc2929ec8650a7224d95cb',
  ],
  [`https://papers.example.org/same/${'q'.repeat(170)}-end`, 10, 'ca171837bfc6857a7b18d104af6d680e4dae7aa147dca4d2f80b0b17fd1d8d9e'],
  [`https://papers.example.org/same/${'x'.repeat(230)}-z`, 12, 'b01285f15447e9eb695d9e44a826a5d4b9f94ab029cd661111db1fb71af59806'],
];

test('the correction codewords are the ones in the standard', () => {
  // The example of ISO 18004, annex I: "01234567" in version 1-M.
  const data = [0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11];
  assert.deepEqual(correction(data, 10), [0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
});

test('codes are the same, square for square, as another program makes them', () => {
  for (const [text, version, squares] of KNOWN) {
    const bits = (mask?: number) => qrCode(text, mask)!.flat().map(Number).join('');
    assert.equal(qrCode(text)!.length, 17 + 4 * version);
    const hex = (b: string) => b.replace(/.{1,4}/g, (x) => parseInt(x.padEnd(4, '0'), 2).toString(16));
    const seen = Array.from({ length: 8 }, (_, mask) => (squares.length === 64 ? createHash('sha256').update(bits(mask)).digest('hex') : hex(bits(mask))));
    assert.ok(seen.includes(squares), `version ${version}`);
    assert.ok(Array.from({ length: 8 }, (_, mask) => bits(mask)).includes(bits()), 'the best of the eight patterns is one of them');
  }
});

test('a text that is too long gives no code, and a code can be drawn', () => {
  assert.equal(qrCode('x'.repeat(288)), null);
  assert.equal(qrCode('x'.repeat(287))!.length, 65);
  const code = qrCode('Papers at home')!;
  assert.equal(qrPath(code).split('M').length - 1, code.flat().filter(Boolean).length);
});
