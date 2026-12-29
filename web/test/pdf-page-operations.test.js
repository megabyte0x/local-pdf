import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PDFDocument, degrees } from 'pdf-lib';
import { initSync } from '../.rust-candidate-build/local_pdf_page_operations.js';
import { createPdfPageOperationsFromExports } from '../pdf-page-operations-runtime.js';

const wasmPath = new URL('../.rust-candidate-build/local_pdf_page_operations_bg.wasm', import.meta.url);
const wasmExports = initSync({ module: await readFile(wasmPath) });
const operations = createPdfPageOperationsFromExports(wasmExports);

async function ordinaryPdf() {
  const document = await PDFDocument.create();
  for (let index = 0; index < 3; index++) {
    const page = document.addPage([420 + index, 595]);
    page.drawText(`Ordinary page ${index + 1}`, { x: 40, y: 540 });
  }
  document.getPage(1).setRotation(degrees(90));
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

test('right-angle rotation preserves ordinary pages, dimensions, and existing rotations', async () => {
  const output = operations.rotatePages(await ordinaryPdf(), [90, -90, 180]);
  const rotated = await PDFDocument.load(output);
  assert.equal(rotated.getPageCount(), 3);
  assert.deepEqual(rotated.getPages().map(page => page.getRotation().angle), [90, 0, 180]);
  assert.deepEqual(rotated.getPages().map(page => Math.round(page.getWidth())), [420, 421, 422]);
});

test('non-right-angle requests are rejected before WASM allocation', () => {
  let allocations = 0;
  const mock = createPdfPageOperationsFromExports({
    memory: new WebAssembly.Memory({ initial: 1 }),
    page_ops_alloc() { allocations++; return 16; },
    page_ops_dealloc() {},
    page_ops_rotate_run() { return 0; },
  });
  assert.throws(() => mock.rotatePages(new Uint8Array([1]), [45]), RangeError);
  assert.equal(allocations, 0);
});

test('Rust page rotation rejects encrypted PDFs', async () => {
  const encryptedPaths = [
    new URL('../../build/review-password-required.pdf', import.meta.url),
    new URL('../../build/review-aes-empty-password.pdf', import.meta.url),
  ];
  const encryptedInputs = await Promise.all(encryptedPaths.map(path => readFile(path)));
  for (const bytes of encryptedInputs) {
    assert.throws(() => operations.rotatePages(bytes, [90]), /PDF operation failed/);
  }
});

test('failed operations release all temporary WASM allocations', async () => {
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
    page_ops_rotate_run: () => 2,
  };

  const mockOperations = createPdfPageOperationsFromExports(exports);
  const source = await ordinaryPdf();
  assert.throws(
    () => mockOperations.rotatePages(source, [90]),
    /PDF operation failed/
  );
  assert.equal(allocations.size, 0);
});

test('fractional and out-of-range rotations are rejected before WASM allocation', () => {
  let allocations = 0;
  const mock = createPdfPageOperationsFromExports({
    memory: new WebAssembly.Memory({ initial: 1 }),
    page_ops_alloc() { allocations++; return 16; },
    page_ops_dealloc() {},
    page_ops_rotate_run() { return 0; },
  });
  for (const rotations of [[90.5], [-0x8000_0001], [0x8000_0000]]) {
    assert.throws(() => mock.rotatePages(new Uint8Array([1]), rotations), RangeError);
  }
  assert.equal(allocations, 0);
});
