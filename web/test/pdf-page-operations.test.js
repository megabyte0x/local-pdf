import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PDFDocument, degrees } from 'pdf-lib';
import { initSync } from '../.rust-candidate-build/local_pdf_page_operations.js';
import { createPdfPageOperationsFromExports } from '../pdf-page-operations-runtime.js';
import {
  annotatedPagePdf,
  damagedStartXref,
  incrementalPdf,
  nestedPageTreePdf,
  resourceHeavyPdf,
} from './pdf-page-operation-fixtures.js';

const wasmPath = new URL('../.rust-candidate-build/local_pdf_page_operations_bg.wasm', import.meta.url);
const wasmExports = initSync({ module: await readFile(wasmPath) });
const operations = createPdfPageOperationsFromExports(wasmExports);

function pageXObjectNames(page) {
  const xobjects = page.node.Resources().entries().find(([name]) => name.toString() === '/XObject')[1];
  return page.node.context.lookup(xobjects).keys().map(name => name.toString());
}

test('Rust split output loads and retains selected page order and geometry', async () => {
  const source = resourceHeavyPdf(5, 8);
  const output = operations.splitPages(source, [3, 0, 2]);
  const document = await PDFDocument.load(output);

  assert.equal(document.getPageCount(), 3);
  assert.deepEqual(
    document.getPages().map(page => Math.round(page.getWidth())),
    [103, 100, 102]
  );
  assert.deepEqual(
    document.getPages().map(pageXObjectNames),
    [['/Im3'], ['/Im0'], ['/Im2']]
  );
});

test('single-page splits remain valid when another page-tree branch becomes empty', async () => {
  const output = operations.splitPages(nestedPageTreePdf(), [2]);
  const document = await PDFDocument.load(output);

  assert.equal(document.getPageCount(), 1);
  assert.equal(Math.round(document.getPage(0).getWidth()), 200);
});

test('Rust rotation retains page content, geometry, and existing page rotation', async () => {
  const sourceDoc = await PDFDocument.load(resourceHeavyPdf(4, 8));
  sourceDoc.getPage(1).setRotation(degrees(90));
  const source = await sourceDoc.save({ useObjectStreams: false });
  const output = operations.rotatePages(new Uint8Array(source), [90, -90, 180]);
  const rotated = await PDFDocument.load(output);

  assert.equal(rotated.getPageCount(), 4);
  assert.deepEqual(
    rotated.getPages().map(page => page.getRotation().angle),
    [90, 0, 180, 0]
  );
  assert.deepEqual(
    rotated.getPages().map(page => Math.round(page.getWidth())),
    [100, 101, 102, 103]
  );
});

test('Rust rotation supports arbitrary angles with transformed page content', async () => {
  const sourceDoc = await PDFDocument.load(resourceHeavyPdf(4, 8));
  sourceDoc.getPage(1).setRotation(degrees(90));
  const source = new Uint8Array(await sourceDoc.save({ useObjectStreams: false }));
  const output = operations.rotatePages(source, [45, -45]);
  const rotated = await PDFDocument.load(output);

  assert.deepEqual(
    rotated.getPages().map(page => page.getRotation().angle),
    [0, 0, 0, 0]
  );
  assert.ok(Math.abs(rotated.getPage(0).getWidth() - 300 / Math.SQRT2) < 0.01);
  assert.ok(Math.abs(rotated.getPage(1).getWidth() - 301 / Math.SQRT2) < 0.01);
});

test('arbitrary-angle rotation rejects annotated pages and right angles preserve annotations', async () => {
  const source = annotatedPagePdf();
  assert.throws(() => operations.rotatePages(source, [45]), /PDF operation failed/);

  const output = await PDFDocument.load(operations.rotatePages(source, [90]));
  assert.equal(output.getPage(0).node.Annots().size(), 1);
});

test('Rust page operations reject encrypted, incremental, and recovered PDFs', async () => {
  const encryptedPaths = [
    new URL('../../build/review-password-required.pdf', import.meta.url),
    new URL('../../build/review-aes-empty-password.pdf', import.meta.url),
  ];
  const encryptedInputs = await Promise.all(encryptedPaths.map(path => readFile(path)));
  const source = resourceHeavyPdf(2, 8);
  const unsupportedInputs = [
    ...encryptedInputs,
    incrementalPdf(source),
    damagedStartXref(source),
  ];

  for (const bytes of unsupportedInputs) {
    assert.throws(() => operations.splitPages(bytes, [0]), /PDF operation failed/);
    assert.throws(() => operations.rotatePages(bytes, [90]), /PDF operation failed/);
  }
});

test('Rust page operations reject malformed input and invalid requests', () => {
  const source = resourceHeavyPdf(2, 4);

  assert.throws(() => operations.splitPages(source, []), /PDF operation failed/);
  assert.throws(() => operations.splitPages(source, [2]), /PDF operation failed/);
  assert.throws(() => operations.splitPages(source, [0, 0]), /PDF operation failed/);
  assert.throws(
    () => operations.splitPages(new Uint8Array([1, 2, 3]), [0]),
    /PDF operation failed/
  );
  assert.throws(
    () => operations.rotatePages(new Uint8Array([1, 2, 3]), [45]),
    /PDF operation failed/
  );
});

test('failed operations release all temporary WASM allocations', () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const allocations = new Map();
  let nextPointer = 16;
  const exports = {
    memory,
    page_ops_alloc(length) {
      const pointer = nextPointer;
      nextPointer += Math.max(length, 1);
      allocations.set(pointer, length);
      return pointer;
    },
    page_ops_dealloc(pointer, length) {
      assert.equal(allocations.get(pointer), length);
      allocations.delete(pointer);
    },
    page_ops_split_run: () => 2,
    page_ops_rotate_run: () => 2,
  };

  const mockOperations = createPdfPageOperationsFromExports(exports);
  assert.throws(
    () => mockOperations.splitPages(new Uint8Array([1]), [0]),
    /PDF operation failed/
  );
  assert.equal(allocations.size, 0);
});

test('invalid indices and rotations are rejected before WASM allocation', () => {
  let allocationCount = 0;
  const exports = {
    memory: new WebAssembly.Memory({ initial: 1 }),
    page_ops_alloc() {
      allocationCount++;
      return 16;
    },
    page_ops_dealloc() {},
    page_ops_split_run() {
      return 0;
    },
    page_ops_rotate_run() {
      return 0;
    },
  };
  const mockOperations = createPdfPageOperationsFromExports(exports);
  const bytes = new Uint8Array([1]);

  for (const indices of [[0.5], [-1], [0x1_0000_0000]]) {
    assert.throws(() => mockOperations.splitPages(bytes, indices), RangeError);
  }
  for (const rotations of [[90.5], [-0x8000_0001], [0x8000_0000]]) {
    assert.throws(() => mockOperations.rotatePages(bytes, rotations), RangeError);
  }
  assert.equal(allocationCount, 0);
});
