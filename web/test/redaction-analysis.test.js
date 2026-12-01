import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { initSync } from '../.rust-candidate-build/local_pdf_size_analyzer.js';
import { createRedactionAnalyzerFromExports } from '../pdf-size-wasm-runtime.js';
import { findRedactionCandidates } from '../redaction-analysis-js.js';

const wasmPath = new URL('../.rust-candidate-build/local_pdf_size_analyzer_bg.wasm', import.meta.url);
const wasmBytes = await readFile(wasmPath);
const wasmExports = initSync({ module: wasmBytes });
const analyzeRust = createRedactionAnalyzerFromExports(wasmExports);

function assertParity(items) {
  const javascript = findRedactionCandidates(items);
  const rust = analyzeRust(items);
  assert.deepEqual(rust, javascript, JSON.stringify(items));
  return rust;
}

function deterministicDifferentialCorpus() {
  const candidates = [
    'ALICE+one@Example.com',
    'ABCDE1234F',
    '2345 6789 0123',
    '2345-6789-0123',
    '98765 43210',
    '+91-98765.43210',
    '1234567890123',
    '1234567890123456789',
    '12345678901234567890',
    '198765 98765 98765',
    '98765 43210 1234',
    '1234 5678 9012 3456',
  ];
  const adjacent = ['', 'x', '_', 'é', '😀', '\u200b'];
  const cases = [];
  for (const candidate of candidates) {
    for (const prefix of adjacent) {
      for (const suffix of adjacent) cases.push([prefix + candidate + suffix]);
    }
    const characters = Array.from(candidate);
    for (let split = 1; split < characters.length; split++) {
      const left = characters.slice(0, split).join('');
      const right = characters.slice(split).join('');
      cases.push(['😀' + left, right + 'é']);
      cases.push(['x' + left, right + 'x']);
    }
  }
  cases.push(
    ['😀ALICE+', 'one@Example.com · ABCDE', '1234F…'],
    ['Aadhaar 2345', '6789-0123', 'Phone +91-98765', '.43210', 'Long 98765', '43210 1234'],
    ['Numbers 12345678901234567890', ' 1234567890123'],
    ['xABCDE1234F', 'ABCDE1234Fx', '123456789012345678901'],
  );
  return cases;
}

test('redaction candidate matches all patterns and preserves split-item mappings', () => {
  assert.deepEqual(assertParity([
    'Reach ALICE+one@Example.com',
    'PAN ABCDE1234F',
    'Aadhaar 2345 6789 0123',
    'Phone +91 98765',
    '43210; Long 1234',
    '5678 9012 3456',
  ]), {
    matchCount: 6,
    itemIndices: [0, 1, 2, 5, 3, 4],
  });
});

test('redaction candidate preserves word and digit boundaries', () => {
  assert.deepEqual(assertParity([
    'xABCDE1234F',
    'ABCDE1234Fx',
    'x2345 6789 0123',
    '2345 6789 0123x',
    '12345678901234567890',
    '9123456789',
  ]), {
    matchCount: 3,
    itemIndices: [2, 3, 5],
  });
});

test('redaction candidate maps Unicode prefixes and handles empty lines', () => {
  assert.deepEqual(assertParity(['😀', 'ABCDE1234F']), {
    matchCount: 1,
    itemIndices: [1],
  });
  assert.deepEqual(assertParity([]), { matchCount: 0, itemIndices: [] });
});

test('redaction candidate retries matches after rejected numeric boundaries', () => {
  assert.deepEqual(assertParity([
    '198765 98765 98765',
    '12345678901234567890 1234567890123',
  ]), {
    matchCount: 3,
    itemIndices: [0, 1],
  });
});

test('long number candidate retains the existing 13–19 digit range', () => {
  assert.deepEqual(assertParity([
    '1234567890123',
    '1234567890123456789',
    '12345678901234567890',
  ]), {
    matchCount: 2,
    itemIndices: [0, 1],
  });
});

test('deterministic mixed-item corpus matches the legacy JavaScript matcher', () => {
  for (const items of deterministicDifferentialCorpus()) assertParity(items);
});

test('redaction ABI rejects malformed and truncated inputs without writing a result', () => {
  const malformedInputs = [
    new Uint8Array(),
    Uint8Array.of(1, 0, 0),
    Uint8Array.of(1, 0, 0, 0),
    Uint8Array.of(1, 0, 0, 0, 3, 0, 0, 0, 65),
    Uint8Array.of(1, 0, 0, 0, 1, 0, 0, 0, 255),
    Uint8Array.of(0, 0, 0, 0, 1),
    Uint8Array.of(255, 255, 255, 255),
  ];
  const { memory, redaction_analyzer_alloc: allocate, redaction_analyzer_dealloc: deallocate, redaction_analyzer_run: run } = wasmExports;
  for (const bytes of malformedInputs) {
    const inputLength = bytes.length;
    const allocationLength = Math.max(inputLength, 1);
    const input = allocate(allocationLength);
    const result = allocate(12);
    try {
      new Uint8Array(memory.buffer, input, allocationLength).fill(0);
      new Uint8Array(memory.buffer, input, inputLength).set(bytes);
      const resultBytes = new Uint8Array(memory.buffer, result, 12);
      resultBytes.fill(0xa5);
      const expectedResult = [...resultBytes];
      assert.equal(run(input, inputLength, result), 1);
      assert.deepEqual([...new Uint8Array(memory.buffer, result, 12)], expectedResult);
    } finally {
      deallocate(result, 12);
      deallocate(input, allocationLength);
    }
  }
});
