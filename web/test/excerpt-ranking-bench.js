import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { createExcerptRanker } from '../excerpt-ranking-candidate.js';
import { excerpts } from '../pdf-operations.js';

const wasmPath = new URL('../../build/excerpt-ranker-candidate/wasm32-unknown-unknown/release/local_pdf_excerpt_ranker.wasm', import.meta.url);
const scenarios = [
  {
    name: 'small-summary',
    pages: Array.from({ length: 4 }, (_, page) => Array.from({ length: 8 }, (_, line) =>
      `Page ${page} discusses payment terms and local security review number ${line + 1}.`).join('\n')),
    query: undefined,
  },
  {
    name: 'large-query',
    pages: Array.from({ length: 32 }, (_, page) => Array.from({ length: 32 }, (_, line) =>
      `Page ${page} clause ${line} explains payment, renewal, security, and retention obligations for the agreement.`).join('\n')),
    query: 'payment renewal security retention',
  },
];

function median(values) {
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.floor(ordered.length / 2)];
}

function batchTime(operation, expected) {
  const start = performance.now();
  let result;
  for (let iteration = 0; iteration < 10; iteration++) result = operation();
  assertParity(result, expected);
  return (performance.now() - start) / 10;
}

function assertParity(actual, expected) {
  if (actual !== expected) throw new Error('Rust and JavaScript excerpt outputs differ.');
}

if (process.argv[2] === '--cold-js' || process.argv[2] === '--cold-wasm') {
  const mode = process.argv[2];
  const scenario = scenarios.find(({ name }) => name === process.argv[3]);
  if (!scenario) throw new Error(`Unknown benchmark scenario: ${process.argv[3]}`);
  if (mode === '--cold-js') {
    const start = performance.now();
    const result = excerpts(scenario.pages, scenario.query);
    console.log(JSON.stringify({ coldMs: performance.now() - start, result }));
  } else {
    const start = performance.now();
    const wasmBytes = await readFile(wasmPath);
    const rank = await createExcerptRanker(wasmBytes);
    const result = rank(scenario.pages, scenario.query);
    console.log(JSON.stringify({ coldMs: performance.now() - start, result }));
  }
} else {
  const coldResults = new Map();
  for (const scenario of scenarios) {
    const script = fileURLToPath(import.meta.url);
    const javascriptCold = JSON.parse(execFileSync(process.execPath, [script, '--cold-js', scenario.name], { encoding: 'utf8' }));
    const wasmCold = JSON.parse(execFileSync(process.execPath, [script, '--cold-wasm', scenario.name], { encoding: 'utf8' }));
    assertParity(wasmCold.result, javascriptCold.result);
    coldResults.set(scenario.name, { javascriptColdMs: javascriptCold.coldMs, wasmColdMs: wasmCold.coldMs });
  }

  const wasmBytes = await readFile(wasmPath);
  const rank = await createExcerptRanker(wasmBytes);
  for (const scenario of scenarios) {
    const cold = coldResults.get(scenario.name);
    const javascript = excerpts(scenario.pages, scenario.query);
    assertParity(rank(scenario.pages, scenario.query), javascript);

    const javascriptWarm = [];
    const rustWarm = [];
    for (let sample = 0; sample < 7; sample++) {
      javascriptWarm.push(batchTime(() => excerpts(scenario.pages, scenario.query), javascript));
      rustWarm.push(batchTime(() => rank(scenario.pages, scenario.query), javascript));
    }

    console.log(JSON.stringify({
      scenario: scenario.name,
      pages: scenario.pages.length,
      passages: scenario.pages.reduce((total, page) => total + page.split('\n').length, 0),
      wasmColdMs: Number(cold.wasmColdMs.toFixed(3)),
      javascriptColdMs: Number(cold.javascriptColdMs.toFixed(3)),
      wasmWarmMedianMs: Number(median(rustWarm).toFixed(3)),
      javascriptWarmMedianMs: Number(median(javascriptWarm).toFixed(3)),
    }));
  }

  const adapterBytes = await readFile(new URL('../excerpt-ranking-candidate.js', import.meta.url));
  console.log(JSON.stringify({
    wasmBytes: wasmBytes.length,
    wasmGzipBytes: gzipSync(wasmBytes).length,
    adapterBytes: adapterBytes.length,
    adapterGzipBytes: gzipSync(adapterBytes).length,
  }));
}
