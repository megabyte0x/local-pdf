import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { analyzeSize } from '../pdf-operations.js';
import { analyzeSizeJavaScript, analyzeSizeJavaScriptRaw, formatSizeAnalysis } from '../pdf-size-js.js';
import { initSync } from '../.rust-candidate-build/local_pdf_size_analyzer.js';
import { createSizeAnalyzerFromExports } from '../pdf-size-wasm-runtime.js';
import { asPdfFile, createLargeSizeAnalyzerFixture, createSizeAnalyzerFixture } from './size-analyzer-fixtures.js';

const wasmPath = new URL('../.rust-candidate-build/local_pdf_size_analyzer_bg.wasm', import.meta.url);
const encryptedPath = new URL('../../build/encrypted-size-analyzer.pdf', import.meta.url);
const passwordRequiredPath = new URL('../../build/review-password-required.pdf', import.meta.url);
const wasmBytes = await readFile(wasmPath);
const analyzeSizeWasm = createSizeAnalyzerFromExports(initSync({ module: wasmBytes }));

async function assertParity(bytes) {
  const file = asPdfFile(bytes);
  const javascript = await analyzeSizeJavaScriptRaw(file);
  const wasm = await analyzeSizeWasm(new Uint8Array(await file.arrayBuffer()));
  assert.deepEqual(wasm, javascript);
  const expected = formatSizeAnalysis(file, javascript);
  assert.equal(formatSizeAnalysis(file, wasm), expected);
  assert.equal(await analyzeSize(file), expected);
  return javascript;
}

function damagedStartXref(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const marker = text.lastIndexOf('startxref');
  const start = marker + 'startxref'.length;
  let digits = start;
  while (/\s/.test(text[digits] ?? '')) digits++;
  let end = digits;
  while (/\d/.test(text[end] ?? '')) end++;
  assert.ok(end > digits, 'fixture has a startxref offset');
  assert.notEqual(text.slice(digits, end), '0');
  return Buffer.from(`${text.slice(0, digits)}0${text.slice(end)}`, 'latin1');
}

function damagedXrefEntry(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const xref = text.lastIndexOf('\nxref\n');
  assert.ok(xref >= 0, 'fixture uses a classic xref table');
  const subsectionEnd = text.indexOf('\n', xref + 6);
  const freeEntryEnd = text.indexOf('\n', subsectionEnd + 1);
  const entryStart = freeEntryEnd + 1;
  assert.match(text.slice(entryStart, entryStart + 10), /^\d{10}$/);
  return Buffer.from(`${text.slice(0, entryStart)}0000000000${text.slice(entryStart + 10)}`, 'latin1');
}

test('Rust candidate matches the current JavaScript analyzer across object-stream forms', async t => {
  for (const options of [
    { name: 'compressed objects and compressed streams', objectStreams: true, compression: true },
    { name: 'compressed objects and raw streams', objectStreams: true, compression: false },
    { name: 'plain objects and compressed streams', objectStreams: false, compression: true },
    { name: 'plain objects and raw streams', objectStreams: false, compression: false },
  ]) {
    await t.test(options.name, async () => {
      const bytes = await createSizeAnalyzerFixture(options);
      const analysis = await assertParity(bytes);
      for (const value of Object.values(analysis)) assert.ok(value > 0);
    });
  }
});

test('indirect Contents arrays and inherited page attributes retain existing classifications', async () => {
  const bytes = await createSizeAnalyzerFixture({
    objectStreams: true,
    compression: false,
    indirectContentsArray: true,
    inheritedPageTree: true,
  });
  await assertParity(bytes);
});

test('encrypted PDFs retain exact raw stream accounting', async () => {
  await assertParity(await readFile(encryptedPath));
});

test('password-required PDFs are explicitly unsupported by the Rust candidate', async () => {
  const bytes = await readFile(passwordRequiredPath);
  const javascript = await analyzeSizeJavaScriptRaw(asPdfFile(bytes));
  assert.deepEqual(javascript, {
    pages: 1,
    images: 768,
    fonts: 1536,
    pageContent: 9,
    metadata: 1024,
    otherStreams: 2048,
  });
  assert.throws(
    () => analyzeSizeWasm(new Uint8Array(bytes)),
    { message: 'This PDF variant is not supported by the Rust size analyzer.' },
  );
});

test('Rust candidate and JavaScript repair malformed-but-readable PDFs consistently', async t => {
  const bytes = await createSizeAnalyzerFixture({ objectStreams: false, compression: false });
  for (const [name, damaged] of [
    ['invalid startxref offset', damagedStartXref(bytes)],
    ['invalid xref object offset', damagedXrefEntry(bytes)],
    ['missing EOF marker', bytes.slice(0, -7)],
  ]) {
    await t.test(name, async () => { await assertParity(damaged); });
  }
});

test('large PDF output is identical to the JavaScript analyzer', async () => {
  await assertParity(await createLargeSizeAnalyzerFixture());
});

test('the shipping analyzer preserves malformed PDF errors', async () => {
  const file = asPdfFile(new TextEncoder().encode('not a PDF'));
  const message = async operation => {
    try { await operation(file); }
    catch (error) { return `${error.name}: ${error.message}`; }
    assert.fail('Expected the analyzer to reject malformed input.');
  };
  assert.equal(await message(analyzeSize), await message(analyzeSizeJavaScript));
});
