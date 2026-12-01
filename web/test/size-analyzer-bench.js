import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { analyzeSizeJavaScript, formatSizeAnalysis } from '../pdf-size-js.js';
import { initSync } from '../.rust-candidate-build/local_pdf_size_analyzer.js';
import { createSizeAnalyzerFromExports } from '../pdf-size-wasm-runtime.js';
import { asPdfFile, createLargeSizeAnalyzerFixture, createSizeAnalyzerFixture } from './size-analyzer-fixtures.js';

const wasmPath = new URL('../.rust-candidate-build/local_pdf_size_analyzer_bg.wasm', import.meta.url);

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(3));
}

async function measure(run, file, iterations) {
  const warm = [];
  let output;
  let cold;
  for (let attempt = 0; attempt <= iterations; attempt++) {
    const start = performance.now();
    const measured = await run(file);
    const elapsed = performance.now() - start;
    if (attempt === 0) output = measured;
    else assert.equal(measured, output);
    if (attempt === 0) cold = elapsed;
    else warm.push(elapsed);
  }
  warm.sort((a, b) => a - b);
  return {
    cold_ms: Number(cold.toFixed(3)),
    warm_median_ms: Number(warm[Math.floor(warm.length / 2)].toFixed(3)),
    output,
  };
}

async function runChild(mode, fixturePath, iterations) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child', mode, fixturePath, String(iterations)], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    encoding: 'utf8',
    timeout: 120000,
  });
  if (child.status !== 0) throw new Error(child.stderr || child.stdout || `${mode} benchmark exited ${child.status}`);
  return JSON.parse(child.stdout.trim().split('\n').at(-1));
}

if (process.argv[2] === '--child') {
  const mode = process.argv[3];
  const blob = asPdfFile(await readFile(process.argv[4]));
  const arrayBufferTimes = [];
  const fixture = {
    size: blob.size,
    async arrayBuffer() {
      const start = performance.now();
      const bytes = await blob.arrayBuffer();
      arrayBufferTimes.push(performance.now() - start);
      return bytes;
    },
  };
  const iterations = Number(process.argv[5] ?? 7);
  let analyzer;
  let moduleReadAndInitMs;
  const wasmParseTimes = [];
  const formatTimes = [];
  const run = mode === 'javascript'
    ? analyzeSizeJavaScript
    : async file => {
      if (!analyzer) {
        const start = performance.now();
        const exports = initSync({ module: await readFile(wasmPath) });
        moduleReadAndInitMs = performance.now() - start;
        analyzer = createSizeAnalyzerFromExports({
          ...exports,
          size_analyzer_run(input, length, result) {
            const parseStart = performance.now();
            const status = exports.size_analyzer_run(input, length, result);
            wasmParseTimes.push(performance.now() - parseStart);
            return status;
          },
        });
      }
      const analysis = analyzer(new Uint8Array(await file.arrayBuffer()));
      const formatStart = performance.now();
      const output = formatSizeAnalysis(file, analysis);
      formatTimes.push(performance.now() - formatStart);
      return output;
    };
  const timings = await measure(run, fixture, iterations);
  console.log(JSON.stringify({
    mode,
    ...timings,
    file_array_buffer_cold_ms: Number(arrayBufferTimes[0].toFixed(3)),
    file_array_buffer_warm_median_ms: median(arrayBufferTimes.slice(1)),
    ...(mode === 'rust-wasm' ? {
      module_read_and_init_ms: Number(moduleReadAndInitMs.toFixed(3)),
      wasm_parse_cold_ms: Number(wasmParseTimes[0].toFixed(3)),
      wasm_parse_warm_median_ms: median(wasmParseTimes.slice(1)),
      format_cold_ms: Number(formatTimes[0].toFixed(3)),
      format_warm_median_ms: median(formatTimes.slice(1)),
    } : {}),
  }));
} else {
  const iterations = Number(process.argv[2] ?? 7);
  const buildDir = fileURLToPath(new URL('../../build/', import.meta.url));
  const workloads = [
    {
      name: 'compressed object streams',
      create: () => createSizeAnalyzerFixture({ objectStreams: true, compression: true }),
    },
    {
      name: 'plain objects and streams',
      create: () => createSizeAnalyzerFixture({ objectStreams: false, compression: false }),
    },
    { name: 'large 6 MiB uncompressed RGB image', create: createLargeSizeAnalyzerFixture },
  ];

  for (const workload of workloads) {
    const bytes = await workload.create();
    const fixtureName = workload.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const fixturePath = path.join(buildDir, `size-analyzer-${fixtureName}.pdf`);
    await writeFile(fixturePath, bytes);
    const javascript = await runChild('javascript', fixturePath, iterations);
    const rustWasm = await runChild('rust-wasm', fixturePath, iterations);
    assert.equal(rustWasm.output, javascript.output);

    console.log(JSON.stringify({
      host: `Node ${process.version}`,
      fixture: workload.name,
      fixture_bytes: bytes.length,
      fixture_sha256: createHash('sha256').update(bytes).digest('hex'),
      javascript: { cold_ms: javascript.cold_ms, warm_median_ms: javascript.warm_median_ms },
      rust_wasm: { cold_ms: rustWasm.cold_ms, warm_median_ms: rustWasm.warm_median_ms },
      rust_wasm_stages: {
        module_read_and_init_ms: rustWasm.module_read_and_init_ms,
        file_array_buffer_cold_ms: rustWasm.file_array_buffer_cold_ms,
        wasm_parse_cold_ms: rustWasm.wasm_parse_cold_ms,
        format_cold_ms: rustWasm.format_cold_ms,
        file_array_buffer_warm_median_ms: rustWasm.file_array_buffer_warm_median_ms,
        wasm_parse_warm_median_ms: rustWasm.wasm_parse_warm_median_ms,
        format_warm_median_ms: rustWasm.format_warm_median_ms,
      },
      matched_output: true,
      result: javascript.output,
      runs: iterations,
    }));
  }
}
