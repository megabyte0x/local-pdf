import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { PDFDocument, degrees } from 'pdf-lib';
import { initSync } from '../.rust-candidate-build/local_pdf_page_operations.js';
import { createPdfPageOperationsFromExports } from '../pdf-page-operations-runtime.js';
import { resourceHeavyPdf } from './pdf-page-operation-fixtures.js';

const bentoDir = new URL('../../build/bentopdf-2.8.12/', import.meta.url);
const requireBento = createRequire(new URL('package.json', bentoDir));
const createQpdf = requireBento('@neslinesli93/qpdf-wasm');
const qpdfWasmPath = new URL(
  '../../build/bentopdf-2.8.12/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm',
  import.meta.url
);
const rustWasmPath = new URL('../.rust-candidate-build/local_pdf_page_operations_bg.wasm', import.meta.url);
const source = resourceHeavyPdf(8, 256);
const pageIndices = [0, 4];
const rotations = [90, -45, 180, 0, 90, 0, -90, 180];

function median(values) {
  const ordered = [...values].sort((left, right) => left - right);
  return Number(ordered[Math.floor(ordered.length / 2)].toFixed(3));
}

async function measure(run, iterations = 7) {
  const warm = [];
  let firstOutput;
  let firstMetrics;
  let coldMs;
  for (let attempt = 0; attempt <= iterations; attempt++) {
    const start = performance.now();
    const output = await run();
    const elapsed = performance.now() - start;
    const metrics = await pdfMetrics(output);
    if (attempt === 0) {
      firstOutput = output;
      firstMetrics = metrics;
      coldMs = elapsed;
    } else {
      warm.push(elapsed);
      assert.deepEqual(metrics, firstMetrics);
    }
  }
  return {
    cold_ms: Number(coldMs.toFixed(3)),
    warm_median_ms: median(warm),
    output: firstOutput,
  };
}

async function pdfMetrics(bytes) {
  const document = await PDFDocument.load(bytes);
  return document.getPages().map(page => ({
    width: Math.round(page.getWidth()),
    height: Math.round(page.getHeight()),
    rotation: ((page.getRotation().angle % 360) + 360) % 360,
  }));
}

async function qpdfModule() {
  const wasmBinary = await readFile(qpdfWasmPath);
  return createQpdf({ wasmBinary, noInitialRun: true });
}

async function extractWithQpdf(qpdf, bytes, indices) {
  const inputPath = '/pdf-operations-input.pdf';
  const outputPath = '/pdf-operations-output.pdf';
  const pageSpec = indices.map(index => index + 1).join(',');
  qpdf.FS.writeFile(inputPath, bytes);
  try {
    const code = qpdf.callMain([
      inputPath,
      '--remove-unreferenced-resources=yes',
      '--pages',
      '.',
      pageSpec,
      '--',
      outputPath,
    ]);
    if (code !== 0 && code !== 3) throw new Error(`QPDF returned ${code}.`);
    return qpdf.FS.readFile(outputPath).slice();
  } finally {
    for (const file of [outputPath, inputPath]) {
      try { qpdf.FS.unlink(file); } catch {}
    }
  }
}

async function rotateWithPdfLib(bytes, pageRotations) {
  const sourceDoc = await PDFDocument.load(bytes);
  const outputDoc = await PDFDocument.create();
  for (let index = 0; index < sourceDoc.getPageCount(); index++) {
    const page = sourceDoc.getPage(index);
    const current = page.getRotation().angle;
    const rotation = current + (pageRotations[index] || 0);
    if (rotation % 90 === 0) {
      const [copied] = await outputDoc.copyPages(sourceDoc, [index]);
      copied.setRotation(degrees(rotation));
      outputDoc.addPage(copied);
    } else {
      const embedded = await outputDoc.embedPage(page);
      const { width, height } = embedded.scale(1);
      const radians = (rotation * Math.PI) / 180;
      const cosine = Math.cos(radians);
      const sine = Math.sin(radians);
      const newWidth = width * Math.abs(cosine) + height * Math.abs(sine);
      const newHeight = width * Math.abs(sine) + height * Math.abs(cosine);
      const newPage = outputDoc.addPage([newWidth, newHeight]);
      const x =
        newWidth / 2 -
        (width / 2 * cosine - height / 2 * sine);
      const y =
        newHeight / 2 -
        (width / 2 * sine + height / 2 * cosine);
      newPage.drawPage(embedded, {
        x,
        y,
        width,
        height,
        rotate: degrees(rotation),
      });
    }
  }
  return new Uint8Array(await outputDoc.save());
}

const qpdfInitStart = performance.now();
const qpdf = await qpdfModule();
const qpdfInitMs = Number((performance.now() - qpdfInitStart).toFixed(3));
const rustInitStart = performance.now();
const rustExports = initSync({ module: await readFile(rustWasmPath) });
const rustInitMs = Number((performance.now() - rustInitStart).toFixed(3));
const rust = createPdfPageOperationsFromExports(rustExports);

const qpdfSplit = await measure(() => extractWithQpdf(qpdf, source, pageIndices));
const rustSplit = await measure(() => rust.splitPages(source, pageIndices));
assert.deepEqual(await pdfMetrics(qpdfSplit.output), await pdfMetrics(rustSplit.output));

const rotationSource = await PDFDocument.load(source);
rotationSource.getPage(1).setRotation(degrees(90));
const rotationBytes = new Uint8Array(await rotationSource.save({ useObjectStreams: false }));
const rustRotation = await measure(() => rust.rotatePages(rotationBytes, rotations));
const javascriptRotation = await measure(() => rotateWithPdfLib(rotationBytes, rotations));
assert.deepEqual(
  await pdfMetrics(rustRotation.output),
  await pdfMetrics(javascriptRotation.output)
);

const rustWasm = await readFile(rustWasmPath);
const rustGlue = await readFile(new URL('../.rust-candidate-build/local_pdf_page_operations.js', import.meta.url));
const output = {
  host: `Node ${process.version}`,
  fixture: {
    bytes: source.length,
    sha256: createHash('sha256').update(source).digest('hex'),
    pages: 8,
    pixels_per_page: 256 * 256,
  },
  candidate_artifacts: {
    wasm_bytes: rustWasm.length,
    wasm_gzip_bytes: gzipSync(rustWasm).length,
    js_glue_bytes: rustGlue.length,
    js_glue_gzip_bytes: gzipSync(rustGlue).length,
  },
  qpdf_split: {
    init_ms: qpdfInitMs,
    output_bytes: qpdfSplit.output.length,
    cold_ms: qpdfSplit.cold_ms,
    warm_median_ms: qpdfSplit.warm_median_ms,
  },
  rust_split: {
    init_ms: rustInitMs,
    output_bytes: rustSplit.output.length,
    output_growth_factor: Number((rustSplit.output.length / qpdfSplit.output.length).toFixed(2)),
    cold_ms: rustSplit.cold_ms,
    warm_median_ms: rustSplit.warm_median_ms,
    matches_page_order_and_geometry: true,
  },
  javascript_pdf_lib_rotation: {
    output_bytes: javascriptRotation.output.length,
    cold_ms: javascriptRotation.cold_ms,
    warm_median_ms: javascriptRotation.warm_median_ms,
  },
  rust_rotation: {
    output_bytes: rustRotation.output.length,
    cold_ms: rustRotation.cold_ms,
    warm_median_ms: rustRotation.warm_median_ms,
    matches_page_order_geometry_and_rotation: true,
  },
  note: 'Node host results only; PDF split uses the pinned QPDF WASM baseline, rotation uses the current pdf-lib rotation helper. Candidate assets are not shipped.',
};
console.log(JSON.stringify(output, null, 2));
