import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { initSync } from '../.rust-candidate-build/local_pdf_size_analyzer.js';
import { createRedactionAnalyzerFromExports } from '../pdf-size-wasm-runtime.js';
import { findRedactionCandidates } from '../redaction-analysis-js.js';

const wasmPath = new URL('../.rust-candidate-build/local_pdf_size_analyzer_bg.wasm', import.meta.url);
const wasmBytes = await readFile(wasmPath);
const analyzeRust = createRedactionAnalyzerFromExports(initSync({ module: wasmBytes }));
const line = [
  'Contact ALICE+one@example.com',
  'PAN ABCDE1234F',
  'Aadhaar 2345 6789 0123',
  'Phone +91 98765 43210',
  'Long 1234 5678 9012 3456',
];
const lines = Array.from({ length: 250 }, (_, index) => [...line, 'Record ' + index]);

for (const items of lines) assert.deepEqual(analyzeRust(items), findRedactionCandidates(items));

function run(analyze) {
  let matches = 0;
  for (const items of lines) matches += analyze(items).matchCount;
  return matches;
}

const expected = lines.length * 6;
assert.equal(run(findRedactionCandidates), expected);
assert.equal(run(analyzeRust), expected);

function median(values) {
  return [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];
}

function measure(analyze) {
  const start = performance.now();
  run(analyze);
  return performance.now() - start;
}

measure(findRedactionCandidates);
measure(analyzeRust);
const javascript = median(Array.from({ length: 7 }, () => measure(findRedactionCandidates)));
const rust = median(Array.from({ length: 7 }, () => measure(analyzeRust)));

console.log('Redaction matcher parity: passed (' + lines.length + ' lines; ' + expected + ' matches)');
console.log('JavaScript matcher median: ' + javascript.toFixed(2) + ' ms');
console.log('Rust/WASM matcher median: ' + rust.toFixed(2) + ' ms');
console.log('Shared candidate WASM artifact: ' + wasmBytes.byteLength + ' bytes (not packaged)');
