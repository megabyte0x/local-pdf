import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { initSync } from '../.rust-candidate-build/local_pdf_merge.js';
import { createPdfMergerFromExports } from '../pdf-merge-wasm-runtime.js';
import {
  createAnnotatedOrdinaryPdf,
  createImageHeavyPdf,
  createMultiPageTextPdf,
  mergeWithPdfLib,
} from './pdf-merge-fixtures.js';

const require = createRequire(import.meta.url);
const wasmPath = new URL('../.rust-candidate-build/local_pdf_merge_bg.wasm', import.meta.url);
const qpdfJsUrl = new URL('../../build/bentopdf-2.8.12/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.js', import.meta.url);
const qpdfAssetsDir = fileURLToPath(new URL('../../build/bentopdf-2.8.12/node_modules/@neslinesli93/qpdf-wasm/dist/', import.meta.url));
const cpdfJsPath = fileURLToPath(new URL('../../build/bentopdf-2.8.12/public/engines/cpdf/coherentpdf.browser.min.js', import.meta.url));

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(3));
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function measure(run, inputs, iterations) {
  const warm = [];
  let cold;
  let outputBytes;
  for (let attempt = 0; attempt <= iterations; attempt++) {
    const start = performance.now();
    const result = await run(inputs);
    const elapsed = performance.now() - start;
    if (attempt === 0) {
      cold = elapsed;
      outputBytes = result.byteLength;
    } else {
      assert.equal(result.byteLength, outputBytes);
      warm.push(elapsed);
    }
  }
  return {
    cold_ms: Number(cold.toFixed(3)),
    warm_median_ms: median(warm),
    output_bytes: outputBytes,
  };
}

function runChild(mode, inputPaths, iterations) {
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), '--child', mode, String(iterations), ...inputPaths],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      encoding: 'utf8',
      timeout: 180000,
    },
  );
  if (child.status !== 0) {
    throw new Error(child.stderr || child.stdout || `${mode} benchmark exited ${child.status}`);
  }
  return JSON.parse(child.stdout.trim().split('\n').at(-1));
}

if (process.argv[2] === '--child') {
  const mode = process.argv[3];
  const iterations = Number(process.argv[4] ?? 7);
  const inputPaths = process.argv.slice(5);
  const inputs = await Promise.all(inputPaths.map(async p => new Uint8Array(await readFile(p))));

  let moduleInitMs = 0;
  const engineTimes = [];
  let runner;

  if (mode === 'pdf-lib') {
    runner = async files => {
      const start = performance.now();
      const out = await mergeWithPdfLib(files);
      engineTimes.push(performance.now() - start);
      return out;
    };
  } else if (mode === 'coherentpdf') {
    let cpdf;
    runner = async files => {
      if (!cpdf) {
        const initStart = performance.now();
        require(cpdfJsPath);
        cpdf = globalThis.coherentpdf;
        moduleInitMs = performance.now() - initStart;
      }
      const start = performance.now();
      const loaded = files.map(bytes => cpdf.fromMemory(bytes, ''));
      const ranges = loaded.map(doc => cpdf.all(doc));
      const merged = cpdf.mergeSame(loaded, false, false, ranges);
      let out;
      try {
        out = new Uint8Array(cpdf.toMemory(merged, false, true));
      } finally {
        cpdf.deletePdf(merged);
        for (const doc of loaded) cpdf.deletePdf(doc);
      }
      engineTimes.push(performance.now() - start);
      return out;
    };
  } else if (mode === 'qpdf-wasm') {
    let qpdfMod;
    runner = async files => {
      if (!qpdfMod) {
        const initStart = performance.now();
        qpdfMod = (await import(qpdfJsUrl.href)).default;
        moduleInitMs = performance.now() - initStart;
      }
      const start = performance.now();
      const qpdf = await qpdfMod({ locateFile: file => `${qpdfAssetsDir}${file}` });
      const args = ['--empty', '--pages'];
      files.forEach((bytes, index) => {
        const file = `/in-${index}.pdf`;
        qpdf.FS.writeFile(file, bytes);
        args.push(file, '1-z');
      });
      args.push('--', '/out.pdf');
      assert.equal(qpdf.callMain(args), 0);
      const out = new Uint8Array(qpdf.FS.readFile('/out.pdf'));
      engineTimes.push(performance.now() - start);
      return out;
    };
  } else if (mode === 'rust-wasm') {
    let mergeRust;
    runner = async files => {
      if (!mergeRust) {
        const initStart = performance.now();
        const exports = initSync({ module: await readFile(wasmPath) });
        moduleInitMs = performance.now() - initStart;
        mergeRust = createPdfMergerFromExports({
          ...exports,
          pdf_merge_run(inputPtr, inputLen, descriptorPtr) {
            const runStart = performance.now();
            const status = exports.pdf_merge_run(inputPtr, inputLen, descriptorPtr);
            engineTimes.push(performance.now() - runStart);
            return status;
          },
        });
      }
      return mergeRust(files);
    };
  } else {
    throw new Error(`Unknown mode: ${mode}`);
  }

  const timings = await measure(runner, inputs, iterations);
  console.log(JSON.stringify({
    mode,
    ...timings,
    module_init_ms: Number(moduleInitMs.toFixed(3)),
    engine_cold_ms: Number(engineTimes[0].toFixed(3)),
    engine_warm_median_ms: median(engineTimes.slice(1)),
  }));
} else {
  const iterations = Number(process.argv[2] ?? 7);
  const buildDir = fileURLToPath(new URL('../../build/', import.meta.url));
  const modes = ['pdf-lib'];
  if (existsSync(cpdfJsPath)) modes.push('coherentpdf');
  if (existsSync(fileURLToPath(qpdfJsUrl))) modes.push('qpdf-wasm');
  modes.push('rust-wasm');

  const workloads = [
    {
      name: 'annotated mixed-dimension (3 docs, 6 pages)',
      create: async () => [
        await createAnnotatedOrdinaryPdf({ label: 'Doc1', objectStreams: true, compression: true }),
        await createAnnotatedOrdinaryPdf({ label: 'Doc2', objectStreams: false, compression: true }),
        await createAnnotatedOrdinaryPdf({ label: 'Doc3', objectStreams: true, compression: false, inheritedPageTree: true }),
      ],
    },
    {
      name: 'multi-page text (2 docs, 40 pages)',
      create: async () => [
        await createMultiPageTextPdf({ label: 'Report-A', pageCount: 20 }),
        await createMultiPageTextPdf({ label: 'Report-B', pageCount: 20 }),
      ],
    },
    {
      name: 'image-heavy 6 MiB RGB (2 docs, 2 pages)',
      create: async () => [
        await createImageHeavyPdf({ label: 'Scan-A', width: 1024, height: 1024, seed: 0x11223344 }),
        await createImageHeavyPdf({ label: 'Scan-B', width: 1024, height: 1024, seed: 0x55667788 }),
      ],
    },
  ];

  for (const workload of workloads) {
    const inputs = await workload.create();
    const slug = workload.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const paths = [];
    for (let i = 0; i < inputs.length; i++) {
      const p = path.join(buildDir, `pdf-merge-${slug}-${i}.pdf`);
      await writeFile(p, inputs[i]);
      paths.push(p);
    }

    const results = {};
    for (const mode of modes) {
      results[mode] = runChild(mode, paths, iterations);
    }

    console.log(JSON.stringify({
      host: `Node ${process.version}`,
      workload: workload.name,
      input_count: inputs.length,
      input_total_bytes: inputs.reduce((sum, b) => sum + b.byteLength, 0),
      input_sha256s: inputs.map(sha256),
      runs: iterations,
      results,
    }));
  }
}
