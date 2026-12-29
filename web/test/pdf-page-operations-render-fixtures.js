import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument, degrees } from 'pdf-lib';
import { initSync } from '../.rust-candidate-build/local_pdf_page_operations.js';
import { createPdfPageOperationsFromExports } from '../pdf-page-operations-runtime.js';

const outputDir = path.resolve(process.argv[2]);
const bentoDir = new URL('../../build/bentopdf-2.8.12/', import.meta.url);
const requireBento = createRequire(new URL('package.json', bentoDir));
const { createCanvas, DOMMatrix, ImageData, Path2D } = requireBento('@napi-rs/canvas');
globalThis.DOMMatrix = DOMMatrix;
globalThis.ImageData = ImageData;
globalThis.Path2D = Path2D;
const pdfjs = await import(requireBento.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
const wasmPath = new URL('../.rust-candidate-build/local_pdf_page_operations_bg.wasm', import.meta.url);
const exports = initSync({ module: await readFile(wasmPath) });
const operations = createPdfPageOperationsFromExports(exports);

const sourceDoc = await PDFDocument.create();
for (let index = 0; index < 2; index++) {
  const page = sourceDoc.addPage([420 + index, 595]);
  page.drawText(`Ordinary document page ${index + 1}`, { x: 40, y: 540 });
  page.drawRectangle({ x: 40, y: 420, width: 160, height: 80, borderWidth: 2 });
}
const source = new Uint8Array(await sourceDoc.save({ useObjectStreams: false }));
const rust = operations.rotatePages(source, [90, -90]);
const baselineDoc = await PDFDocument.load(source);
baselineDoc.getPage(0).setRotation(degrees(90));
baselineDoc.getPage(1).setRotation(degrees(-90));
const baseline = new Uint8Array(await baselineDoc.save());

await mkdir(outputDir, { recursive: true });
for (const [name, bytes] of [['rotation-right-pdflib', baseline], ['rotation-right-rust', rust]]) {
  const pdfPath = path.join(outputDir, `${name}.pdf`);
  await writeFile(pdfPath, bytes);
  const document = await pdfjs.getDocument({ data: bytes }).promise;
  try {
    const page = await document.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    await writeFile(path.join(outputDir, `${name}.png`), canvas.toBuffer('image/png'));
  } finally { await document.destroy(); }
}
