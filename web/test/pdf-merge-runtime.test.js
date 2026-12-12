import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPdfMergerFromExports } from '../pdf-merge-wasm-runtime.js';

function mockExports({ failAllocation = 0, run = () => 1 } = {}) {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const live = new Map();
  let next = 16;
  let allocations = 0;
  let deallocations = 0;
  const allocate = length => {
    allocations++;
    if (allocations === failAllocation) return 0;
    const pointer = next;
    next += Math.max(length, 1);
    if (next > memory.buffer.byteLength) return 0;
    live.set(pointer, length);
    return pointer;
  };
  return {
    live,
    allocate,
    get deallocations() { return deallocations; },
    exports: {
      memory,
      pdf_merge_alloc: allocate,
      pdf_merge_dealloc(pointer, length) {
        assert.equal(live.get(pointer), length);
        live.delete(pointer);
        deallocations++;
      },
      pdf_merge_run: run,
    },
  };
}

test('null input allocation fails before allocating descriptor', () => {
  const mock = mockExports({ failAllocation: 1 });
  const merge = createPdfMergerFromExports(mock.exports);
  assert.throws(() => merge([new Uint8Array([1, 2])]), /WASM memory allocation failed/);
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 0);
});

test('null descriptor allocation releases input buffer', () => {
  const mock = mockExports({ failAllocation: 2 });
  const merge = createPdfMergerFromExports(mock.exports);
  assert.throws(() => merge([new Uint8Array([1, 2])]), /WASM memory allocation failed/);
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 1);
});

test('status 2 surfaces unsupported PDF error and releases buffers', () => {
  const mock = mockExports({ run: () => 2 });
  const merge = createPdfMergerFromExports(mock.exports);
  assert.throws(
    () => merge([new Uint8Array([1, 2])]),
    { message: 'This PDF variant is not supported by the Rust PDF merger.' },
  );
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 2);
});

test('repeated merge failures release allocations each time', () => {
  const mock = mockExports();
  const merge = createPdfMergerFromExports(mock.exports);
  for (let i = 0; i < 50; i++) {
    assert.throws(() => merge([new Uint8Array([1])]), /PDF merge failed/);
  }
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 100);
});

test('successful merge copies output bytes and releases input, descriptor, and output', () => {
  const expected = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  const mock = mockExports({
    run(_inputPtr, _inputLen, descriptorPtr) {
      const outPtr = mock.allocate(expected.length);
      new Uint8Array(mock.exports.memory.buffer, outPtr, expected.length).set(expected);
      const view = new DataView(mock.exports.memory.buffer, descriptorPtr, 8);
      view.setUint32(0, outPtr, true);
      view.setUint32(4, expected.length, true);
      return 0;
    },
  });
  const merge = createPdfMergerFromExports(mock.exports);
  const actual = merge([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]);
  assert.deepEqual(actual, expected);
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 3);
});

test('packed PDF lengths beyond wasm32 are rejected before allocating in WASM', () => {
    const mock = mockExports();
    const merge = createPdfMergerFromExports(mock.exports);
    const input = new Uint8Array(16 * 1024 * 1024);
    assert.throws(() => merge(Array(256).fill(input)), /WASM memory allocation failed/);
    assert.equal(mock.live.size, 0);
    assert.equal(mock.deallocations, 0);
});

test('a null output pointer with nonempty output releases only input and descriptor', () => {
    const mock = mockExports({
        run(_inputPtr, _inputLengthBytes, descriptorPtr) {
            const descriptor = new DataView(mock.exports.memory.buffer, descriptorPtr, 8);
            descriptor.setUint32(4, 1, true);
            return 0;
        },
    });
    const merge = createPdfMergerFromExports(mock.exports);
    assert.throws(() => merge([new Uint8Array([1])]), /WASM output buffer pointer was null/);
    assert.equal(mock.live.size, 0);
    assert.equal(mock.deallocations, 2);
});
