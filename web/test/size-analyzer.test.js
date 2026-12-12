import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { analyzeSize } from '../pdf-operations.js';
import { analyzeSizeJavaScript, analyzeSizeJavaScriptRaw, formatSizeAnalysis } from '../pdf-size-js.js';
import { createSizeAnalyzerFromExports } from '../pdf-size-wasm-runtime.js';
import { asPdfFile, createLargeSizeAnalyzerFixture, createSizeAnalyzerFixture } from './size-analyzer-fixtures.js';

const wasmPath = new URL('../.rust-candidate-build/local_pdf_size_analyzer.wasm', import.meta.url);
const encryptedPath = new URL('../../build/encrypted-size-analyzer.pdf', import.meta.url);
const passwordRequiredPath = new URL('../../build/review-password-required.pdf', import.meta.url);
const aesEmptyPasswordPath = new URL('../../build/review-aes-empty-password.pdf', import.meta.url);
const wasmBytes = await readFile(wasmPath);
const { instance: sizeInstance } = await WebAssembly.instantiate(wasmBytes, {});
const analyzeSizeWasm = createSizeAnalyzerFromExports(sizeInstance.exports);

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
  assert.ok(marker >= 0, 'fixture contains a startxref marker');
  const start = marker + 'startxref'.length;
  let digits = start;
  for (; digits < text.length && /\s/.test(text[digits]); digits++) {}
  let end = digits;
  for (; end < text.length && /\d/.test(text[end]); end++) {}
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

async function createCrossReferenceReviewFixtures(bytes) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const target = pdf.context.enumerateIndirectObjects().find(([, object]) =>
    object instanceof PDFRawStream && object.dict.get(PDFName.of('Type'))?.toString() === '/EmbeddedFile');
  assert.ok(target, 'fixture has an embedded-file stream');
  const [reference] = target;
  const text = Buffer.from(bytes).toString('latin1');
  const startxref = [...text.matchAll(/startxref\s+(\d+)/g)].at(-1);
  assert.ok(startxref, 'fixture has a startxref offset');

  const xrefOffset = Number(startxref[1]);
  const trailerOffset = text.indexOf('trailer', xrefOffset);
  assert.ok(trailerOffset > xrefOffset, 'fixture has a trailer after xref');
  const xrefLines = text.slice(xrefOffset, trailerOffset).split('\n');
  let position = 1;
  let targetRow = -1;
  while (position < xrefLines.length) {
    const section = xrefLines[position].match(/^(\d+)\s+(\d+)$/);
    if (!section) {
      break;
    }
    const firstObject = Number(section[1]);
    const count = Number(section[2]);
    assert.ok(count < xrefLines.length - position, 'xref subsection fits the fixture');
    if (reference.objectNumber >= firstObject && reference.objectNumber < firstObject + count) {
      targetRow = position + 1 + reference.objectNumber - firstObject;
      break;
    }
    position += count + 1;
  }
  const entry = xrefLines[targetRow]?.trimEnd();
  assert.match(entry, /^\d{10}\s+\d{5}\s+n$/);
  const generation = entry.match(/^\d{10}\s+(\d{5})\s+n$/)[1];
  xrefLines[targetRow] = `9999999999 ${generation} n `;
  const badStreamOffset = Buffer.from(
    `${text.slice(0, xrefOffset)}${xrefLines.join('\n')}${text.slice(trailerOffset)}`,
    'latin1',
  );

  const previousXref = Number(startxref[1]);
  const prefix = Buffer.concat([Buffer.from(bytes), Buffer.from('\n')]);
  const appendedXref = prefix.length;
  const size = Math.max(...pdf.context.enumerateIndirectObjects().map(([ref]) => ref.objectNumber)) + 1;
  const incrementalFreedStream = Buffer.concat([
    prefix,
    Buffer.from(
      `xref\n${reference.objectNumber} 1\n0000000000 00001 f \ntrailer\n<< /Size ${size} /Root ${pdf.context.trailerInfo.Root} /Prev ${previousXref} >>\nstartxref\n${appendedXref}\n%%EOF\n`,
      'latin1',
    ),
  ]);

  return { incrementalFreedStream, badStreamOffset };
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

test('empty-password encrypted PDFs are explicitly unsupported by the Rust candidate', async () => {
  const bytes = await readFile(encryptedPath);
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

test('AES encryption with an empty password is rejected instead of counting decrypted bytes', async () => {
  const bytes = await readFile(aesEmptyPasswordPath);
  const javascript = await analyzeSizeJavaScriptRaw(asPdfFile(bytes));
  assert.deepEqual(javascript, {
    pages: 1,
    images: 800,
    fonts: 1568,
    pageContent: 32,
    metadata: 1056,
    otherStreams: 2080,
  });
  assert.throws(
    () => analyzeSizeWasm(new Uint8Array(bytes)),
    { message: 'This PDF variant is not supported by the Rust size analyzer.' },
  );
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
  await t.test('missing EOF marker is explicitly unsupported', async () => {
    assert.throws(
      () => analyzeSizeWasm(new Uint8Array(bytes.slice(0, -7))),
      { message: 'This PDF variant is not supported by the Rust size analyzer.' },
    );
  });
  await t.test('invalid startxref offset is explicitly unsupported', async () => {
    assert.throws(
      () => analyzeSizeWasm(new Uint8Array(damagedStartXref(bytes))),
      { message: 'This PDF variant is not supported by the Rust size analyzer.' },
    );
  });
  await t.test('invalid catalog xref offset retains matching totals', async () => {
    await assertParity(damagedXrefEntry(bytes));
  });
});

test('incremental freed streams and repaired stream offsets are explicitly unsupported', async () => {
  const base = await createSizeAnalyzerFixture({ objectStreams: false, compression: false });
  const { incrementalFreedStream, badStreamOffset } = await createCrossReferenceReviewFixtures(base);
  for (const bytes of [incrementalFreedStream, badStreamOffset]) {
    const javascript = await analyzeSizeJavaScriptRaw(asPdfFile(bytes));
    assert.deepEqual(javascript, {
      pages: 2,
      images: 768,
      fonts: 1536,
      pageContent: 128,
      metadata: 1024,
      otherStreams: 2175,
    });
    assert.throws(
      () => analyzeSizeWasm(new Uint8Array(bytes)),
      { message: 'This PDF variant is not supported by the Rust size analyzer.' },
    );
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
