import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFDocument, degrees } from 'pdf-lib';
import { initSync } from '../.rust-candidate-build/local_pdf_page_operations.js';
import { createPdfPageOperationsFromExports } from '../pdf-page-operations-runtime.js';
import { resourceHeavyPdf } from './pdf-page-operation-fixtures.js';

const outputDir = path.resolve(process.argv[2]);
const bentoDir = new URL('../../build/bentopdf-2.8.12/', import.meta.url);
const requireBento = createRequire(new URL('package.json', bentoDir));
const { createCanvas, DOMMatrix, ImageData, Path2D } = requireBento('@napi-rs/canvas');
globalThis.DOMMatrix = DOMMatrix;
globalThis.ImageData = ImageData;
globalThis.Path2D = Path2D;
const pdfjs = await import(pathToFileURL(requireBento.resolve('pdfjs-dist/legacy/build/pdf.mjs')));
const createQpdf = requireBento('@neslinesli93/qpdf-wasm');
const qpdfWasmPath = new URL(
  '../../build/bentopdf-2.8.12/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm',
  import.meta.url,
);
const wasmPath = new URL('../.rust-candidate-build/local_pdf_page_operations_bg.wasm', import.meta.url);
const rustExports = initSync({ module: await readFile(wasmPath) });
const operations = createPdfPageOperationsFromExports(rustExports);

async function rotateWithPdfLib(bytes, rotations) {
  const sourceDoc = await PDFDocument.load(bytes);
  const outputDoc = await PDFDocument.create();
  for (let index = 0; index < sourceDoc.getPageCount(); index++) {
    const page = sourceDoc.getPage(index);
    const rotation = page.getRotation().angle + (rotations[index] || 0);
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
      const x = newWidth / 2 - (width / 2 * cosine - height / 2 * sine);
      const y = newHeight / 2 - (width / 2 * sine + height / 2 * cosine);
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

async function extractWithQpdf(qpdf, bytes, pageIndex) {
  const inputPath = '/page-operations-render-input.pdf';
  const outputPath = '/page-operations-render-output.pdf';
  qpdf.FS.writeFile(inputPath, bytes);
  try {
    const code = qpdf.callMain([
      inputPath,
      '--remove-unreferenced-resources=yes',
      '--pages',
      '.',
      String(pageIndex + 1),
      '--',
      outputPath,
    ]);
    assert.ok(code === 0 || code === 3, `QPDF returned ${code}.`);
    return qpdf.FS.readFile(outputPath).slice();
  } finally {
    for (const file of [outputPath, inputPath]) {
      try {
        qpdf.FS.unlink(file);
      } catch {}
    }
  }
}

async function saveCase(name, bytes) {
  await writeFile(path.join(outputDir, `${name}.pdf`), bytes);
}

async function renderPdf(name) {
  const bytes = new Uint8Array(await readFile(path.join(outputDir, `${name}.pdf`)));
  const document = await pdfjs.getDocument({ data: bytes, useSystemFonts: true }).promise;
  try {
    const page = await document.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    await writeFile(path.join(outputDir, `${name}.png`), canvas.toBuffer('image/png'));
  } finally {
    await document.destroy();
  }
}

await mkdir(outputDir, { recursive: true });
const qpdf = await createQpdf({ wasmBinary: await readFile(qpdfWasmPath), noInitialRun: true });
const splitSource = resourceHeavyPdf(3, 64);
await saveCase('split-qpdf', await extractWithQpdf(qpdf, splitSource, 2));
await saveCase('split-rust', operations.splitPages(splitSource, [2]));

const rotationSource = resourceHeavyPdf(1, 64);
await saveCase('rotation-right-pdflib', await rotateWithPdfLib(rotationSource, [90]));
await saveCase('rotation-right-rust', operations.rotatePages(rotationSource, [90]));
await saveCase('rotation-arbitrary-pdflib', await rotateWithPdfLib(rotationSource, [45]));
await saveCase('rotation-arbitrary-rust', operations.rotatePages(rotationSource, [45]));

for (const name of [
  'split-qpdf',
  'split-rust',
  'rotation-right-pdflib',
  'rotation-right-rust',
  'rotation-arbitrary-pdflib',
  'rotation-arbitrary-rust',
]) {
  await renderPdf(name);
}
