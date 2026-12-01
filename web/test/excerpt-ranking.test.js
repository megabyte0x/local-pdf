import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { createExcerptRankerFromExports } from '../excerpt-ranking-candidate.js';
import { excerpts, pieces } from '../pdf-operations.js';

let rank;
let wasmExports;

before(async () => {
  const wasm = await readFile(new URL('../../build/excerpt-ranker-candidate/wasm32-unknown-unknown/release/local_pdf_excerpt_ranker.wasm', import.meta.url));
  const { instance } = await WebAssembly.instantiate(wasm, { env: { math_log: Math.log } });
  wasmExports = instance.exports;
  rank = createExcerptRankerFromExports(wasmExports);
});

function makeAbiRequest(mode, lineTokenCounts, queryTokenCount, tokenPayload) {
  const headerLength = 12 + lineTokenCounts.length * 4;
  const bytes = new Uint8Array(headerLength + tokenPayload.length);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  view.setUint32(offset, mode, true);
  offset += 4;
  view.setUint32(offset, lineTokenCounts.length, true);
  offset += 4;
  for (const count of lineTokenCounts) {
    view.setUint32(offset, count, true);
    offset += 4;
  }
  view.setUint32(offset, queryTokenCount, true);
  offset += 4;
  bytes.set(tokenPayload, offset);
  return bytes;
}

function invokeAbi(request, outputLength = 28) {
  const { memory, excerpt_ranker_alloc: allocate, excerpt_ranker_dealloc: deallocate, excerpt_ranker_run: run } = wasmExports;
  const inputPointer = allocate(request.length) >>> 0;
  if (!inputPointer) throw new Error('WASM memory allocation failed in ABI test.');
  let outputPointer;
  const outputAllocationLength = Math.max(outputLength, 1);
  try {
    outputPointer = allocate(outputAllocationLength) >>> 0;
    if (!outputPointer) throw new Error('WASM memory allocation failed in ABI test.');
    new Uint8Array(memory.buffer, inputPointer, request.length).set(request);
    const resultCount = run(inputPointer, request.length, outputPointer, outputLength);
    const resultIndices = resultCount > 0
      ? Array.from({ length: resultCount }, (_, index) => new DataView(memory.buffer, outputPointer, resultCount * 4).getUint32(index * 4, true))
      : [];
    return { resultCount, resultIndices };
  } finally {
    if (outputPointer) deallocate(outputPointer, outputAllocationLength);
    deallocate(inputPointer, request.length);
  }
}

test('candidate matches JavaScript for query and summary ranking', () => {
  const pages = [
    'Payment and renewal terms are clearly stated. The agreement ends after written notice.',
    'Renewal follows annual review. Security duties remain active during the entire agreement.',
    'Payment history can change the final renewal schedule for each account.',
  ];
  for (const query of [undefined, '', 'renewal agreement payment payment', 'security duties', 'unknown vocabulary']) {
    assert.equal(rank(pages, query), excerpts(pages, query));
  }
});

test('Unicode letters and sentence boundaries match the JavaScript implementation', () => {
  const pages = [
    'ÉCOLE française déjà validée. Δοκιμή προσώπου σελίδας με αριθμό 12345.',
    '東京語とUnicodeの文章を検索します。Résumé résumé, then Überprüfung follows.',
  ];
  const query = 'école 東京語 12345 résumé';
  assert.equal(rank(pages, query), excerpts(pages, query));
  assert.equal(rank(pages), excerpts(pages));
});

test('piece boundaries keep twelve-character lines and discard shorter lines', () => {
  const text = '12345678901\n123456789012\nA sufficiently long sentence. Élan begins here.';
  assert.deepEqual(pieces(text), [
    '123456789012',
    'A sufficiently long sentence.',
    'Élan begins here.',
  ]);
  assert.equal(rank([text]), excerpts([text]));
});

test('query ties preserve source order at the five-passage limit', () => {
  const pages = Array.from({ length: 8 }, () => 'The common evidence remains unchanged.');
  const expected = Array.from({ length: 5 }, (_, index) => `Page ${index + 1} · The common evidence remains unchanged.`).join('\n\n');
  assert.equal(rank(pages, 'common'), expected);
  assert.equal(rank(pages, 'common'), excerpts(pages, 'common'));
});

test('summary ties preserve document order at the seven-passage limit', () => {
  const pages = Array.from({ length: 8 }, () => 'The common evidence remains unchanged.');
  const expected = Array.from({ length: 7 }, (_, index) => `Page ${index + 1} · The common evidence remains unchanged.`).join('\n\n');
  assert.equal(rank(pages), expected);
  assert.equal(rank(pages), excerpts(pages));
});

test('no-text errors and unmatched-query output are unchanged', () => {
  assert.throws(() => rank(['short text']), /No selectable text found\. Run OCR on scanned PDFs first\./);
  assert.equal(rank(['A sufficiently long passage explains the complete process.'], 'unmatched'), excerpts(['A sufficiently long passage explains the complete process.'], 'unmatched'));
  assert.equal(rank(['A sufficiently long passage explains the complete process.'], '   '), excerpts(['A sufficiently long passage explains the complete process.'], '   '));
});

test('deterministic varied corpus matches across frequencies, near ties, Unicode, and limits', () => {
  const pages = [
    [
      'Résumé renewal renewal remains in the signed contract.',
      '東京語 payment details follow the annual review.',
      'Payment payment and security terms are clearly recorded.',
      'The and for about from are still stop words here.',
      'Annual renewal scheduling remains subject to notice.',
      'Δοκιμή security responsibilities remain active today.',
    ].join('\n'),
    [
      'Payment history influences the final renewal schedule.',
      'Résumé archives include annual payment and retention notes.',
      'Security review is repeated annually for each account.',
      'The account has other legal rights not stated.',
      '東京語 renewal status is saved in the document.',
      'Repeated repeated repeated terms appear in this passage.',
      'Security duties continue after termination.',
    ].join('\n'),
    [
      'Summary frequency varies for renewal and security.',
      'Payment payment payment history changes renewal terms.',
      'Déjà vu résumé résumé résumé appears in a Unicode passage.',
      'The and for the from are common stop words only.',
      'Final review follows payment history and security update.',
      'Annual annual annual annual renewal notice arrives.',
      'Quarterly accounts update security controls and policies.',
      'No matching phrase appears in this passage.',
    ].join('\n'),
  ];
  const queries = [undefined, '', 'renewal security', 'payment payment résumé', 'the and for about', '東京語 Δοκιμή', 'annual annual annual'];
  for (const query of queries) assert.equal(rank(pages, query), excerpts(pages, query));
  assert.equal(rank(pages).split('\n\n').length, 7);
  assert.equal(rank(pages, 'payment renewal security').split('\n\n').length, 5);

  const nearTiePages = [
    'Alpha is the unique high-weight matching marker.',
    'Beta is the unique high-weight matching marker.',
  ];
  const nearTieQuery = `${Array(101).fill('alpha').join(' ')} ${Array(100).fill('beta').join(' ')}`;
  assert.equal(rank(nearTiePages, nearTieQuery), excerpts(nearTiePages, nearTieQuery));
  assert.match(rank(nearTiePages, nearTieQuery), /^Page 1 · Alpha/);
});

test('summary cutoff ties preserve JavaScript Math.log ordering', () => {
  const repeat = (word, count) => Array(count).fill(word).join(' ');
  const pages = Array.from({ length: 6 }, (_, index) => `${repeat(`higha${index}`, 20)} ${repeat(`highb${index}`, 20)}`);
  pages.push(`${repeat('lefttoken0', 112)} lefttoken1`);
  pages.push(`${repeat('righttoken0', 8)} ${repeat('righttoken1', 14)}`);

  const javascript = excerpts(pages);
  assert.equal(rank(pages), javascript);
  assert.match(javascript, /Page 7 ·/);
  assert.doesNotMatch(javascript, /Page 8 ·/);
});

test('WASM ABI rejects malformed requests and undersized output buffers', () => {
  const invalidMode = makeAbiRequest(2, [], 0, new Uint8Array());
  const invalidUtf8 = makeAbiRequest(1, [1], 0, Uint8Array.of(0xff, 0));
  const missingTerminator = makeAbiRequest(1, [1], 0, new TextEncoder().encode('alpha'));
  const emptyToken = makeAbiRequest(1, [1], 0, Uint8Array.of(0));
  const trailingData = makeAbiRequest(1, [1], 0, new TextEncoder().encode('alpha\0x'));
  for (const malformed of [invalidMode, invalidUtf8, missingTerminator, emptyToken, trailingData]) {
    assert.equal(invokeAbi(malformed).resultCount, -1);
  }

  const valid = makeAbiRequest(1, [1], 1, new TextEncoder().encode('alpha\0alpha\0'));
  assert.deepEqual(invokeAbi(valid, 4), { resultCount: 1, resultIndices: [0] });
  assert.equal(invokeAbi(valid, 3).resultCount, -2);
});
