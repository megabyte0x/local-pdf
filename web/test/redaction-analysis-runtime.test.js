import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRedactionAnalyzerFromExports } from '../pdf-size-wasm-runtime.js';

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
      redaction_analyzer_alloc(length) {
        allocations++;
        if (allocations === failAllocation) return 0;
        const pointer = next;
        next += Math.max(length, 1);
        if (next > memory.buffer.byteLength) return 0;
        live.set(pointer, length);
        return pointer;
      },
      redaction_analyzer_dealloc(pointer, length) {
        assert.equal(live.get(pointer), length);
        live.delete(pointer);
        deallocations++;
      },
      redaction_analyzer_run(input, inputLength, output) {
        return run({ memory, input, inputLength, output });
      },
    },
  };
}

test('redaction wrapper releases acquired buffers after allocation failures', () => {
  for (const [failAllocation, expectedDeallocations] of [[1, 0], [2, 1]]) {
    const mock = mockExports({ failAllocation });
    const analyze = createRedactionAnalyzerFromExports(mock.exports);
    assert.throws(() => analyze(['candidate']), /WASM memory allocation failed/);
    assert.equal(mock.live.size, 0);
    assert.equal(mock.deallocations, expectedDeallocations);
  }
});

test('redaction wrapper releases both buffers after run errors and traps', () => {
  for (const run of [
    () => 1,
    () => { throw new Error('WASM trap'); },
  ]) {
    const mock = mockExports({ run });
    const analyze = createRedactionAnalyzerFromExports(mock.exports);
    assert.throws(() => analyze(['candidate']), /Redaction candidate analysis failed|WASM trap/);
    assert.equal(mock.live.size, 0);
    assert.equal(mock.deallocations, 2);
  }
});

test('redaction wrapper rejects invalid result counts and indexes after cleanup', () => {
  for (const run of [
    ({ memory, output }) => {
      new DataView(memory.buffer).setUint32(output + 8, 2, true);
      return 0;
    },
    ({ memory, output }) => {
      const view = new DataView(memory.buffer);
      view.setUint32(output + 8, 1, true);
      view.setUint32(output + 12, 1, true);
      return 0;
    },
  ]) {
    const mock = mockExports({ run });
    const analyze = createRedactionAnalyzerFromExports(mock.exports);
    assert.throws(() => analyze(['candidate']), /Invalid redaction analyzer result/);
    assert.equal(mock.live.size, 0);
    assert.equal(mock.deallocations, 2);
  }
});

test('redaction wrapper decodes successful results and releases both buffers', () => {
  const mock = mockExports({
    run({ memory, output }) {
      const view = new DataView(memory.buffer);
      view.setBigUint64(output, 1n, true);
      view.setUint32(output + 8, 1, true);
      view.setUint32(output + 12, 0, true);
      return 0;
    },
  });
  const analyze = createRedactionAnalyzerFromExports(mock.exports);
  assert.deepEqual(analyze(['candidate']), { matchCount: 1, itemIndices: [0] });
  assert.equal(mock.live.size, 0);
  assert.equal(mock.deallocations, 2);
});
