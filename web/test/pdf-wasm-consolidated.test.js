import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import zlib from 'node:zlib';

import { PDFDocument, PDFName, degrees } from 'pdf-lib';

import { analyzeSizeJavaScriptRaw } from '../pdf-size-js.js';
import { loadPdfWasmExports } from '../pdf-wasm-loader.js';
import { createJpegEncoderFromExports, createPdfToolsFromExports } from '../pdf-wasm-runtime.js';
import { canUseRustMerge, createMergeRouter } from '../pdf-merge-router.js';
import { createMergeWorkerRouter } from '../pdf-merge-worker-router.js';
import {
  createAnnotatedOrdinaryPdf,
  createMultiPageTextPdf,
  mergeWithPdfLib,
} from './pdf-merge-fixtures.js';
import { createSizeAnalyzerFixture } from './size-analyzer-fixtures.js';

const wasmBgUrl = new URL('../.rust-candidate-build/local_pdf_wasm.wasm', import.meta.url);
const standaloneSizeUrl = new URL('../.rust-candidate-build/local_pdf_size_analyzer.wasm', import.meta.url);
const standaloneMergeUrl = new URL('../.rust-candidate-build/local_pdf_merge.wasm', import.meta.url);
const gsJsUrl = new URL('../../build/bentopdf-2.8.12/public/engines/ghostscript/assets/gs.js', import.meta.url);
const gsAssetsDir = fileURLToPath(new URL('../../build/bentopdf-2.8.12/public/engines/ghostscript/assets/', import.meta.url));
const encryptedRc4Path = fileURLToPath(new URL('../../build/encrypted-size-analyzer.pdf', import.meta.url));
const encryptedAesPath = fileURLToPath(new URL('../../build/review-aes-empty-password.pdf', import.meta.url));

let cachedExports = null;
async function loadConsolidatedExports() {
  if (cachedExports) return cachedExports;
  const { instance } = await WebAssembly.instantiate(readFileSync(wasmBgUrl), {});
  cachedExports = instance.exports;
  return cachedExports;
}

function appendIncrementalUpdate(pdfBytes) {
  const text = Buffer.from(pdfBytes).toString('latin1');
  const match = text.match(/startxref\s+(\d+)\s+%%EOF/);
  assert.ok(match, 'fixture should contain startxref');
  const prevOffset = match[1];
  const rootMatch = text.match(/\/Root\s+(\d+\s+\d+\s+R)/);
  assert.ok(rootMatch, 'fixture should contain /Root');
  const newXrefOffset = pdfBytes.length + 1;
  const suffix = `\nxref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 10 /Root ${rootMatch[1]} /Prev ${prevOffset} >>\nstartxref\n${newXrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.concat([Buffer.from(pdfBytes), Buffer.from(suffix, 'latin1')]));
}

async function createIncrementalOrdinaryPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 400]);
  page.drawText('Incremental');
  const base = new Uint8Array(await doc.save({ useObjectStreams: false }));
  return appendIncrementalUpdate(base);
}

test('shipping merge worker routes ordered whole-file jobs through WASM and delegates advanced and unsupported jobs', async () => {
  const a = await createAnnotatedOrdinaryPdf({ label: 'A' });
  const b = await createMultiPageTextPdf({ label: 'B', pageCount: 3 });
  const toBuffer = bytes => Uint8Array.from(bytes).buffer;
  const files = [{ name: 'A', data: toBuffer(a) }, { name: 'B', data: toBuffer(b) }];
  const jobs = ['B', 'A'].map(fileName => ({ fileName, rangeType: 'all' }));
  let loads = 0;
  let runs = 0;
  const route = createMergeWorkerRouter({
    loadExports: async () => {
      loads++;
      const exports = await loadConsolidatedExports();
      return {
        ...exports,
        pdf_merge_run(...args) {
          runs++;
          return exports.pdf_merge_run(...args);
        },
      };
    },
  });
  const message = { command: 'merge', files, jobs };

  for (const advanced of [
    { retainPageLabels: true },
    { removeDuplicateFonts: true },
    { jobs: [{ ...jobs[0], rangeType: 'specific', rangeString: '1' }, jobs[1]] },
    { jobs: [{ ...jobs[0], rangeType: 'range', startPage: 1, endPage: 2 }, jobs[1]] },
  ]) {
    const result = await route({ ...message, ...advanced });
    assert.equal(result.engine, 'fallback');
    assert.match(result.reason, /^advanced-option:/);
  }
  assert.equal(loads, 0);

  for (let i = 0; i < 2; i++) {
    const result = await route(message);
    assert.equal(result.engine, 'rust-wasm');
    const pdf = await PDFDocument.load(result.bytes);
    assert.equal(pdf.getPageCount(), 5);
    assert.deepEqual(pdf.getPages().map(page => page.getSize()), [
      ...(await PDFDocument.load(b)).getPages().map(page => page.getSize()),
      ...(await PDFDocument.load(a)).getPages().map(page => page.getSize()),
    ]);
  }
  assert.equal(loads, 1);

  const incremental = await createIncrementalOrdinaryPdf();
  const result = await route({
    ...message,
    files: [{ name: 'A', data: toBuffer(incremental) }, files[1]],
  });
  assert.equal(result.engine, 'fallback');
  assert.equal(result.reason, 'unsupported-pdf');
  assert.equal(runs, 3);

  for (const key of ['Outlines', 'AcroForm', 'Names', 'Dests', 'AF', 'OutputIntents']) {
    const doc = await PDFDocument.load(a);
    doc.catalog.set(PDFName.of(key), doc.context.obj({}));
    const data = toBuffer(await doc.save());
    const result = await route({ ...message, files: [{ name: 'A', data }, files[1]] });
    assert.equal(result.reason, 'unsupported-pdf', key);
  }
});

test('incomplete worker merge messages fall back without loading WASM', async () => {
    const route = createMergeWorkerRouter({
        loadExports: () => assert.fail('incomplete job must not load WASM'),
    });
    for (const message of [
        null,
        { command: 'merge' },
        { command: 'merge', files: [{ name: 'A', data: new ArrayBuffer(1) }] },
        { command: 'merge', files: [], jobs: [] },
        { command: 'merge', files: [{}], jobs: [] },
    ]) {
        assert.deepEqual(await route(message), {
            bytes: null, engine: 'fallback', reason: 'opt-in-disabled',
        });
    }
});

test('explicit WASM bytes and non-WASM MIME URLs bypass the default export cache', async () => {
    const emptyModule = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0);
    const defaultExports = await loadPdfWasmExports();
    const explicitExports = [
        await loadPdfWasmExports(emptyModule.buffer),
        await loadPdfWasmExports(emptyModule),
        await loadPdfWasmExports(
            `data:application/octet-stream;base64,${Buffer.from(emptyModule).toString('base64')}`,
        ),
    ];
    for (const exports of explicitExports) {
        assert.deepEqual(Object.keys(exports), []);
        assert.notEqual(exports, defaultExports);
    }
    assert.equal(await loadPdfWasmExports(), defaultExports);
});

test('JPEG observes memory growth and copies output before releasing all three allocations', () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 3 });
    const inputPtr = 16;
    const descriptorPtr = 64;
    const outputPtr = 128;
    const pixels = Uint8Array.of(1, 2, 3, 255);
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
    const releases = [];
    const encode = createJpegEncoderFromExports({
        memory,
        jpeg_encode_alloc(lengthBytes) {
            if (lengthBytes === pixels.byteLength) {
                return inputPtr;
            }
            assert.equal(lengthBytes, 8);
            memory.grow(1);
            return descriptorPtr;
        },
        jpeg_encode_run(input, lengthBytes, width, height, quality, dpi, descriptor) {
            assert.deepEqual([input, lengthBytes, width, height, quality, dpi, descriptor],
                [inputPtr, pixels.byteLength, 1, 1, 95, 300, descriptorPtr]);
            assert.deepEqual(new Uint8Array(memory.buffer, input, lengthBytes), pixels);
            memory.grow(1);
            new Uint8Array(memory.buffer, outputPtr, jpeg.byteLength).set(jpeg);
            const result = new DataView(memory.buffer, descriptor, 8);
            result.setUint32(0, outputPtr, true);
            result.setUint32(4, jpeg.byteLength, true);
            return 0;
        },
        jpeg_encode_dealloc(pointer, lengthBytes) {
            releases.push([pointer, lengthBytes]);
            new Uint8Array(memory.buffer, pointer, lengthBytes).fill(0);
        },
    });
    assert.deepEqual(encode(pixels, 1, 1, { dpi: 300 }), jpeg);
    assert.deepEqual(releases, [[outputPtr, 4], [descriptorPtr, 8], [inputPtr, 4]]);
});

async function renderPngs(pdfBytes) {
  const gsMod = (await import(gsJsUrl.href)).default;
  const gs = await gsMod({
    locateFile: file => `${gsAssetsDir}${file}`,
    print() {},
    printErr() {},
  });
  gs.FS.writeFile('/in.pdf', pdfBytes);
  const exitCode = gs.callMain([
    '-dBATCH', '-dNOPAUSE', '-dQUIET',
    '-sDEVICE=png16m', '-r72',
    '-sOutputFile=/page-%d.png',
    '/in.pdf',
  ]);
  assert.equal(exitCode, 0);
  const pageCount = gs.FS.readdir('/').filter(name => /^page-\d+\.png$/.test(name)).length;
  const pngs = [];
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
    pngs.push(Buffer.from(gs.FS.readFile(`/page-${pageNumber}.png`)));
  }
  return pngs;
}

test('consolidated local_pdf_wasm binary saves raw and gzip bytes vs standalone modules', () => {
  const sizeRaw = readFileSync(standaloneSizeUrl);
  const mergeRaw = readFileSync(standaloneMergeUrl);
  const consolidatedRaw = readFileSync(wasmBgUrl);

  const combinedStandaloneRaw = sizeRaw.length + mergeRaw.length;
  const combinedStandaloneGz = zlib.gzipSync(sizeRaw, { level: 9 }).length
    + zlib.gzipSync(mergeRaw, { level: 9 }).length;
  const consolidatedGz = zlib.gzipSync(consolidatedRaw, { level: 9 }).length;

  assert.ok(
    consolidatedRaw.length < combinedStandaloneRaw,
    `expected consolidated raw (${consolidatedRaw.length}) < standalone sum (${combinedStandaloneRaw})`,
  );
  assert.ok(
    consolidatedGz < combinedStandaloneGz,
    `expected consolidated gzip (${consolidatedGz}) < standalone sum (${combinedStandaloneGz})`,
  );
});

test('consolidated WASM binary runs size analysis, merge, and right-angle rotation from one instance', async () => {
  const exports = await loadConsolidatedExports();
  const { analyzeSize, mergePdfs, rotatePdf } = createPdfToolsFromExports(exports);

  const synthetic = await createSizeAnalyzerFixture({ useObjectStreams: true, compressStreams: true });
  const jsSize = await analyzeSizeJavaScriptRaw(new Blob([synthetic]));
  const rustSize = analyzeSize(synthetic);
  assert.deepEqual(rustSize, jsSize);

  const docA = await createAnnotatedOrdinaryPdf({ label: 'A' });
  const docB = await createMultiPageTextPdf({ label: 'B', pageCount: 3 });
  const merged = mergePdfs([docA, docB]);
  const mergedDoc = await PDFDocument.load(merged);
  assert.equal(mergedDoc.getPageCount(), 5);

  const rotatedRust = rotatePdf(docA, 90);
  const pdfLibDoc = await PDFDocument.load(docA);
  for (const page of pdfLibDoc.getPages()) {
    page.setRotation(degrees((page.getRotation().angle + 90) % 360));
  }
  const rotatedPdfLib = new Uint8Array(await pdfLibDoc.save({ useObjectStreams: true }));

  const rustRotDoc = await PDFDocument.load(rotatedRust);
  assert.deepEqual(
    rustRotDoc.getPages().map(p => p.getRotation().angle),
    pdfLibDoc.getPages().map(p => p.getRotation().angle),
  );

  if (existsSync(fileURLToPath(gsJsUrl))) {
    const rustPngs = await renderPngs(rotatedRust);
    const pdfLibPngs = await renderPngs(rotatedPdfLib);
    assert.equal(rustPngs.length, pdfLibPngs.length);
    for (let i = 0; i < rustPngs.length; i++) {
      assert.ok(rustPngs[i].equals(pdfLibPngs[i]), `rotated page ${i + 1} matches pdf-lib pixels`);
    }
  }

  assert.throws(
    () => rotatePdf(docA, 45),
    err => err.code === 'UNSUPPORTED_PDF' && err.status === 2,
  );
});

test('merge router respects opt-in flag and routes advanced options directly to fallback', async () => {
  const exports = await loadConsolidatedExports();
  let rustCalls = 0;
  let fallbackCalls = 0;
  const rawMerge = createPdfToolsFromExports(exports).mergePdfs;
  const router = createMergeRouter({
    optIn: false,
    rustMerge: inputs => {
      rustCalls++;
      return rawMerge(inputs);
    },
    fallbackMerge: async inputs => {
      fallbackCalls++;
      return mergeWithPdfLib(inputs);
    },
  });

  const docA = await createMultiPageTextPdf({ label: 'OptA', pageCount: 2 });
  const docB = await createMultiPageTextPdf({ label: 'OptB', pageCount: 2 });

  // 1. Default opt-in disabled -> fallback directly
  const rDisabled = await router([docA, docB]);
  assert.equal(rDisabled.engine, 'fallback');
  assert.equal(rDisabled.reason, 'opt-in-disabled');
  assert.equal(rustCalls, 0);
  assert.equal(fallbackCalls, 1);

  // 2. Opt-in enabled on ordinary PDFs -> Rust WASM directly
  const rRust = await router([docA, docB], { optIn: true });
  assert.equal(rRust.engine, 'rust-wasm');
  assert.equal(rRust.reason, null);
  assert.equal(rustCalls, 1);
  assert.equal(fallbackCalls, 1);

  // 3. Advanced merge options -> bypass Rust and use fallback
  for (const [label, opts] of [
    ['retainPageLabels', { optIn: true, retainPageLabels: true }],
    ['removeDuplicateFonts', { optIn: true, removeDuplicateFonts: true }],
    ['preserveBookmarks', { optIn: true, preserveBookmarks: true }],
    ['specific job range', { optIn: true, jobs: [{ rangeType: 'specific', rangeString: '1-2' }, { rangeType: 'all' }] }],
  ]) {
    const beforeRust = rustCalls;
    const beforeFallback = fallbackCalls;
    const res = await router([docA, docB], opts);
    assert.equal(res.engine, 'fallback', `${label} must route to fallback`);
    assert.ok(res.reason.startsWith('advanced-option:'), `${label} reason=${res.reason}`);
    assert.equal(rustCalls, beforeRust, `${label} must not invoke Rust`);
    assert.equal(fallbackCalls, beforeFallback + 1);
  }

  // 4. All-pages jobs in file order remain eligible for Rust
  assert.deepEqual(
    canUseRustMerge({ jobs: [{ rangeType: 'all' }, { rangeType: 'all' }] }, 2),
    { eligible: true, reason: null },
  );
});

test('merge router cleanly falls back on unsupported PDFs (status 2) without losing pages', async () => {
  const exports = await loadConsolidatedExports();
  let directWasmCalls = 0;
  let fallbackCalls = 0;

  const instrumentedExports = {
    ...exports,
    pdf_merge_run(inputPtr, inputLen, descriptorPtr) {
      directWasmCalls++;
      return exports.pdf_merge_run(inputPtr, inputLen, descriptorPtr);
    },
  };
  const { mergePdfs } = createPdfToolsFromExports(instrumentedExports);
  const router = createMergeRouter({
    optIn: true,
    rustMerge: mergePdfs,
    fallbackMerge: async inputs => {
      fallbackCalls++;
      const out = await PDFDocument.create();
      for (const bytes of inputs) {
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const pages = await out.copyPages(src, src.getPageIndices());
        for (const page of pages) out.addPage(page);
      }
      return new Uint8Array(await out.save({ useObjectStreams: true }));
    },
  });

  const ordinary = await createMultiPageTextPdf({ label: 'Ordinary', pageCount: 2 });
  const incremental = await createIncrementalOrdinaryPdf();
  const encryptedRc4 = new Uint8Array(readFileSync(encryptedRc4Path));
  const encryptedAes = new Uint8Array(readFileSync(encryptedAesPath));

  // Supported path: hits direct pdf_merge_run, zero fallback
  const ok = await router([ordinary, ordinary]);
  assert.equal(ok.engine, 'rust-wasm');
  assert.equal(directWasmCalls, 1);
  assert.equal(fallbackCalls, 0);
  assert.equal((await PDFDocument.load(ok.bytes)).getPageCount(), 4);

  // Unsupported paths: hits pdf_merge_run -> status 2 -> falls back cleanly
  for (const [name, badPdf] of [
    ['incremental', incremental],
    ['encrypted-rc4', encryptedRc4],
    ['encrypted-aes', encryptedAes],
  ]) {
    const beforeWasm = directWasmCalls;
    const beforeFallback = fallbackCalls;
    const res = await router([ordinary, badPdf]);
    assert.equal(res.engine, 'fallback', `${name} must fall back`);
    assert.equal(res.reason, 'unsupported-pdf', `${name} reason`);
    assert.equal(directWasmCalls, beforeWasm + 1, `${name} must attempt Rust first`);
    assert.equal(fallbackCalls, beforeFallback + 1, `${name} must invoke fallback`);
    const mergedDoc = await PDFDocument.load(res.bytes);
    assert.ok(mergedDoc.getPageCount() >= 3, `${name} preserved pages via fallback`);
  }

  // Truly invalid bytes: fallback also throws cleanly
  await assert.rejects(() => router([new Uint8Array([1, 2, 3, 4])]));
});

test('consolidated WASM binary encodes JPEG, builds ZIP archives, and hashes MD5 via pdf-common', async () => {
  const exports = await loadConsolidatedExports();
  const { encodeJpeg, buildZip, md5Hex } = createPdfToolsFromExports(exports);

  // MD5 known RFC 1321 test vectors
  assert.equal(md5Hex(new Uint8Array()), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5Hex(new TextEncoder().encode('abc')), '900150983cd24fb0d6963f7d28e17f72');

  // JPEG 4:4:4 baseline encoding with JFIF DPI
  const rgba = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 180;
    rgba[i + 1] = 100;
    rgba[i + 2] = 60;
    rgba[i + 3] = 255;
  }
  const jpg = encodeJpeg(rgba, 16, 16, { quality: 92, dpi: 300 });
  assert.equal(jpg[0], 0xff);
  assert.equal(jpg[1], 0xd8);
  assert.equal(jpg[jpg.length - 2], 0xff);
  assert.equal(jpg[jpg.length - 1], 0xd9);

  // ZIP creation with stored mimetype (EPUB pattern) + deflated entry
  const zip = buildZip([
    { name: 'mimetype', data: 'application/epub+zip', compression: 0 },
    { name: 'hello.txt', data: 'hello local-pdf '.repeat(64), compression: 1 },
  ]);
  assert.equal(zip[0], 0x50); // 'P'
  assert.equal(zip[1], 0x4b); // 'K'
  assert.equal(zip[2], 0x03);
  assert.equal(zip[3], 0x04);
  assert.ok(Buffer.from(zip).includes('application/epub+zip'));
});
