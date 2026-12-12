import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSizeAnalyzerFromExports } from '../pdf-size-wasm-runtime.js';

function mockExports({ failAllocation = 0, run = () => 1 } = {}) {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const live = new Map();
  let next = 8;
  let allocations = 0;
  let deallocations = 0;
  return {
    live,
    get deallocations() { return deallocations; },
    exports: {
      memory,
      size_analyzer_alloc(length) {
        allocations++;
        if (allocations === failAllocation) return 0;
        const pointer = next;
        next += Math.max(length, 1);
        if (next > memory.buffer.byteLength) return 0;
        live.set(pointer, length);
        return pointer;
      },
      size_analyzer_dealloc(pointer, length) {
        assert.equal(live.get(pointer), length);
        live.delete(pointer);
        deallocations++;
      },
      size_analyzer_run: run,
    },
  };
}

test('null input allocation fails before allocating the result', () => {
  const mock = mockExports({ failAllocation: 1 });
  const analyze = createSizeAnalyzerFromExports(mock.exports);
  assert.throws(() => analyze(new Uint8Array([1])), /WASM memory allocation failed/);
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 0);
});

test('null result allocation releases the already allocated input', () => {
  const mock = mockExports({ failAllocation: 2 });
  const analyze = createSizeAnalyzerFromExports(mock.exports);
  assert.throws(() => analyze(new Uint8Array([1])), /WASM memory allocation failed/);
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 1);
});

test('repeated parser failures release both allocations each time', () => {
  const mock = mockExports();
  const analyze = createSizeAnalyzerFromExports(mock.exports);
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.throws(() => analyze(new Uint8Array([1])), /PDF parsing failed/);
  }
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 200);
});

test('successful results release both allocations', () => {
  const mock = mockExports({
    run(_input, _length, output) {
      mock.exports.memory.grow(1);
      const view = new DataView(mock.exports.memory.buffer);
      [2, 768, 1536, 9, 1024, 2048].forEach((value, index) => view.setBigUint64(output + index * 8, BigInt(value), true));
      return 0;
    },
  });
  const analyze = createSizeAnalyzerFromExports(mock.exports);
  assert.deepEqual(analyze(new Uint8Array([1])), {
    pages: 2,
    images: 768,
    fonts: 1536,
    pageContent: 9,
    metadata: 1024,
    otherStreams: 2048,
  });
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 2);
});
