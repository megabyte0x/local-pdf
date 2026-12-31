import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib';
import { createPdfMergerFromExports } from '../pdf-merge-wasm-runtime.js';
import {
  createAnnotatedOrdinaryPdf,
  createImageHeavyPdf,
  createMultiPageTextPdf,
  mergeWithPdfLib,
} from './pdf-merge-fixtures.js';

const require = createRequire(import.meta.url);
const wasmPath = new URL('../.rust-candidate-build/local_pdf_merge.wasm', import.meta.url);
const encryptedPath = new URL('../../build/encrypted-size-analyzer.pdf', import.meta.url);
const passwordRequiredPath = new URL('../../build/review-password-required.pdf', import.meta.url);
const aesEmptyPasswordPath = new URL('../../build/review-aes-empty-password.pdf', import.meta.url);

const gsJsUrl = new URL('../../build/bentopdf-2.8.12/public/engines/ghostscript/assets/gs.js', import.meta.url);
const gsAssetsDir = fileURLToPath(new URL('../../build/bentopdf-2.8.12/public/engines/ghostscript/assets/', import.meta.url));
const qpdfJsUrl = new URL('../../build/bentopdf-2.8.12/node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.js', import.meta.url);
const qpdfAssetsDir = fileURLToPath(new URL('../../build/bentopdf-2.8.12/node_modules/@neslinesli93/qpdf-wasm/dist/', import.meta.url));
const cpdfJsPath = fileURLToPath(new URL('../../build/bentopdf-2.8.12/public/engines/cpdf/coherentpdf.browser.min.js', import.meta.url));

const wasmBytes = await readFile(wasmPath);
const { instance: mergeInstance } = await WebAssembly.instantiate(wasmBytes, {});
const mergeRust = createPdfMergerFromExports(mergeInstance.exports);

function getBox(page, key) {
  const value = page.node.lookup(PDFName.of(key));
  if (!(value instanceof PDFArray)) return null;
  return value.asArray().map(item => item.asNumber());
}

function summarizePages(pdf) {
  return pdf.getPages().map(page => ({
    size: page.getSize(),
    rotation: page.getRotation().angle,
    mediaBox: getBox(page, 'MediaBox'),
    cropBox: getBox(page, 'CropBox'),
  }));
}

function summarizeAnnotations(pdf) {
  const pages = pdf.getPages();
  const pageIndexByRef = new Map(pages.map((page, index) => [page.ref.toString(), index]));

  return pages.map((page, pageIndex) => {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!(annots instanceof PDFArray)) return [];
    return annots.asArray().map(entry => {
      const dict = pdf.context.lookup(entry);
      assert.ok(dict instanceof PDFDict, 'annotation resolves to a dictionary');
      const subtype = dict.get(PDFName.of('Subtype'))?.toString() ?? null;
      const rect = dict.lookup(PDFName.of('Rect'));
      const rectValues = rect instanceof PDFArray ? rect.asArray().map(n => n.asNumber()) : null;
      const parentRef = dict.get(PDFName.of('P'));
      const parentPageIndex = parentRef instanceof PDFRef ? pageIndexByRef.get(parentRef.toString()) ?? -1 : null;
      const contents = dict.lookup(PDFName.of('Contents'))?.decodeText?.() ?? null;
      const action = dict.lookup(PDFName.of('A'));
      let actionSummary = null;
      if (action instanceof PDFDict) {
        const s = action.get(PDFName.of('S'))?.toString() ?? null;
        const uri = action.lookup(PDFName.of('URI'))?.decodeText?.() ?? null;
        const dest = action.lookup(PDFName.of('D'));
        let destPageIndex = null;
        if (dest instanceof PDFArray && dest.get(0) instanceof PDFRef) {
          destPageIndex = pageIndexByRef.get(dest.get(0).toString()) ?? -1;
        }
        actionSummary = { s, uri, destPageIndex };
      }
      const ap = dict.lookup(PDFName.of('AP'));
      const hasNormalAppearance = ap instanceof PDFDict && ap.lookup(PDFName.of('N')) !== undefined;
      const hasPopup = dict.lookup(PDFName.of('Popup')) instanceof PDFDict;
      return {
        pageIndex,
        subtype,
        rect: rectValues,
        parentPageIndex,
        contents,
        action: actionSummary,
        hasNormalAppearance,
        hasPopup,
      };
    });
  });
}

async function renderPdfPagesPng(pdfBytes) {
  const gsMod = (await import(gsJsUrl.href)).default;
  const gs = await gsMod({
    locateFile: file => `${gsAssetsDir}${file}`,
    print: () => {},
    printErr: () => {},
  });
  gs.FS.writeFile('/input.pdf', pdfBytes);
  const exitCode = gs.callMain([
    '-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r72', '-sOutputFile=/page-%d.png', '/input.pdf',
  ]);
  assert.equal(exitCode, 0, 'Ghostscript rendered merged PDF cleanly');
  const pageCount = gs.FS.readdir('/').filter(name => /^page-\d+\.png$/.test(name)).length;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
    pages.push(Buffer.from(gs.FS.readFile(`/page-${pageNumber}.png`)));
  }
  return pages;
}

async function mergeWithQpdf(inputs) {
  const qpdfMod = (await import(qpdfJsUrl.href)).default;
  const qpdf = await qpdfMod({ locateFile: file => `${qpdfAssetsDir}${file}` });
  const args = ['--empty', '--pages'];
  inputs.forEach((bytes, index) => {
    const file = `/in-${index}.pdf`;
    qpdf.FS.writeFile(file, bytes);
    args.push(file, '1-z');
  });
  args.push('--', '/out.pdf');
  const exitCode = qpdf.callMain(args);
  assert.equal(exitCode, 0, 'qpdf merged inputs cleanly');
  return new Uint8Array(qpdf.FS.readFile('/out.pdf'));
}

function mergeWithCpdf(inputs) {
  if (!globalThis.coherentpdf) require(cpdfJsPath);
  const cpdf = globalThis.coherentpdf;
  const loaded = inputs.map(bytes => cpdf.fromMemory(bytes, ''));
  const ranges = loaded.map(doc => cpdf.all(doc));
  const merged = cpdf.mergeSame(loaded, false, false, ranges);
  try {
    return new Uint8Array(cpdf.toMemory(merged, false, true));
  } finally {
    cpdf.deletePdf(merged);
    for (const doc of loaded) cpdf.deletePdf(doc);
  }
}

function appendIncrementalUpdate(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const startxref = [...text.matchAll(/startxref\s+(\d+)/g)].at(-1);
  assert.ok(startxref, 'fixture has startxref');
  const prevOffset = Number(startxref[1]);
  const rootMatch = text.match(/\/Root\s+(\d+\s+\d+\s+R)/);
  assert.ok(rootMatch, 'fixture has trailer /Root');
  const sizeMatch = text.match(/\/Size\s+(\d+)/);
  assert.ok(sizeMatch, 'fixture has trailer /Size');
  const prefix = Buffer.concat([Buffer.from(bytes), Buffer.from('\n')]);
  const newXrefOffset = prefix.length;
  return Buffer.concat([
    prefix,
    Buffer.from(
      `xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size ${sizeMatch[1]} /Root ${rootMatch[1]} /Prev ${prevOffset} >>\nstartxref\n${newXrefOffset}\n%%EOF\n`,
      'latin1',
    ),
  ]);
}

function damageStartXref(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const marker = text.lastIndexOf('startxref');
  assert.ok(marker >= 0, 'fixture contains a startxref marker');
  const start = marker + 'startxref'.length;
  let digits = start;
  for (; digits < text.length && /\s/.test(text[digits]); digits++) {}
  let end = digits;
  for (; end < text.length && /\d/.test(text[end]); end++) {}
  assert.ok(end > digits, 'fixture has a startxref offset');
  return Buffer.from(`${text.slice(0, digits)}0${text.slice(end)}`, 'latin1');
}

function corruptXrefEntryOffset(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const xrefOffset = text.lastIndexOf('\nxref\n');
  assert.ok(xrefOffset >= 0, 'fixture uses classic xref table');
  const trailerOffset = text.indexOf('trailer', xrefOffset);
  const lines = text.slice(xrefOffset, trailerOffset).split('\n');
  let replaced = false;
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^(\d{10})\s+(\d{5})\s+n(\s*)$/);
    if (match && match[1] !== '0000000000') {
      lines[i] = `9999999999 ${match[2]} n${match[3]}`;
      replaced = true;
      break;
    }
  }
  assert.ok(replaced, 'corrupted an active xref entry');
  return Buffer.from(`${text.slice(0, xrefOffset)}${lines.join('\n')}${text.slice(trailerOffset)}`, 'latin1');
}

function createSyntheticMultiXrefLinearizedPdf() {
  // Minimal PDF containing a /Linearized dictionary and two xref sections linked by /Prev
  const header = '%PDF-1.5\n';
  const obj1Offset = header.length;
  const obj1 = '1 0 obj\n<< /Linearized 1 /L 640 /H [ 100 50 ] /O 4 /E 400 /N 1 /T 500 >>\nendobj\n';
  const obj2Offset = obj1Offset + obj1.length;
  const obj2 = '2 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n';
  const obj3Offset = obj2Offset + obj2.length;
  const obj3 = '3 0 obj\n<< /Type /Pages /Kids [ 4 0 R ] /Count 1 >>\nendobj\n';
  const obj4Offset = obj3Offset + obj3.length;
  const obj4 = '4 0 obj\n<< /Type /Page /Parent 3 0 R /MediaBox [ 0 0 200 200 ] >>\nendobj\n';
  const xref1Offset = obj4Offset + obj4.length;
  const pad = n => String(n).padStart(10, '0');
  const xref1 =
    `xref\n0 5\n0000000000 65535 f \n${pad(obj1Offset)} 00000 n \n${pad(obj2Offset)} 00000 n \n${pad(obj3Offset)} 00000 n \n${pad(obj4Offset)} 00000 n \n`
    + `trailer\n<< /Size 5 /Root 2 0 R >>\nstartxref\n${xref1Offset}\n%%EOF\n`;
  const xref2Offset = xref1Offset + xref1.length;
  const xref2 =
    `xref\n0 1\n0000000000 65535 f \n`
    + `trailer\n<< /Size 5 /Root 2 0 R /Prev ${xref1Offset} >>\nstartxref\n${xref2Offset}\n%%EOF\n`;
  return Buffer.from(header + obj1 + obj2 + obj3 + obj4 + xref1 + xref2, 'latin1');
}

test('Rust merge candidate preserves page order, dimensions, rotations, CropBox, and annotations', async () => {
  const docA = await createAnnotatedOrdinaryPdf({
    label: 'Alpha',
    objectStreams: true,
    compression: true,
    inheritedPageTree: true,
    indirectAnnots: true,
    accentColor: [0.1, 0.3, 0.7],
  });
  const docB = await createAnnotatedOrdinaryPdf({
    label: 'Beta',
    objectStreams: false,
    compression: false,
    inheritedPageTree: false,
    indirectAnnots: false,
    accentColor: [0.7, 0.2, 0.2],
  });
  const docC = await createImageHeavyPdf({ label: 'Gamma', width: 64, height: 64, seed: 0xabcdef01 });

  const rustBytes = mergeRust([docA, docB, docC]);
  const pdfLibBytes = await mergeWithPdfLib([docA, docB, docC]);

  const rustDoc = await PDFDocument.load(rustBytes);
  const pdfLibDoc = await PDFDocument.load(pdfLibBytes);

  assert.equal(rustDoc.getPageCount(), 5);
  assert.deepEqual(summarizePages(rustDoc), summarizePages(pdfLibDoc));

  const rustAnnots = summarizeAnnotations(rustDoc);
  assert.equal(rustAnnots[0].length, 5, 'Doc A page 1 retains all 5 annotations');
  assert.equal(rustAnnots[1].length, 0);
  assert.equal(rustAnnots[2].length, 5, 'Doc B page 1 retains all 5 annotations');
  assert.equal(rustAnnots[3].length, 0);
  assert.equal(rustAnnots[4].length, 0);

  // Verify /P parent page references and internal /GoTo destinations point to the merged page indices
  assert.equal(rustAnnots[0][0].action.uri, 'https://example.com/alpha');
  assert.equal(rustAnnots[0][0].parentPageIndex, 0);
  assert.equal(rustAnnots[0][1].action.destPageIndex, 1, 'Alpha GoTo targets merged page index 1');
  assert.equal(rustAnnots[0][2].contents, 'Note for Alpha');
  assert.equal(rustAnnots[0][2].hasPopup, true);
  assert.equal(rustAnnots[0][4].hasNormalAppearance, true);

  assert.equal(rustAnnots[2][0].action.uri, 'https://example.com/beta');
  assert.equal(rustAnnots[2][0].parentPageIndex, 2);
  assert.equal(rustAnnots[2][1].action.destPageIndex, 3, 'Beta GoTo targets merged page index 3');
  assert.equal(rustAnnots[2][2].contents, 'Note for Beta');
  assert.equal(rustAnnots[2][2].hasPopup, true);
  assert.equal(rustAnnots[2][4].hasNormalAppearance, true);

  // Compare exact rendered pixels against pdf-lib, qpdf, and coherentpdf when bundled engines are present
  if (existsSync(fileURLToPath(gsJsUrl))) {
    const rustPngs = await renderPdfPagesPng(rustBytes);
    const pdfLibPngs = await renderPdfPagesPng(pdfLibBytes);
    assert.equal(rustPngs.length, 5);
    assert.equal(pdfLibPngs.length, 5);
    for (let i = 0; i < 5; i++) {
      assert.ok(rustPngs[i].equals(pdfLibPngs[i]), `page ${i + 1} rendered pixels match pdf-lib`);
    }

    if (existsSync(fileURLToPath(qpdfJsUrl))) {
      const qpdfBytes = await mergeWithQpdf([docA, docB, docC]);
      const qpdfPngs = await renderPdfPagesPng(qpdfBytes);
      assert.equal(qpdfPngs.length, 5);
      for (let i = 0; i < 5; i++) {
        assert.ok(rustPngs[i].equals(qpdfPngs[i]), `page ${i + 1} rendered pixels match qpdf-wasm`);
      }
    }

    if (existsSync(cpdfJsPath)) {
      const cpdfBytes = mergeWithCpdf([docA, docB, docC]);
      const cpdfPngs = await renderPdfPagesPng(cpdfBytes);
      assert.equal(cpdfPngs.length, 5);
      for (let i = 0; i < 5; i++) {
        assert.ok(rustPngs[i].equals(cpdfPngs[i]), `page ${i + 1} rendered pixels match coherentpdf`);
      }
    }
  }
});

test('Rust merge candidate preserves multi-page text ordering and stays compact', async () => {
  const part1 = await createMultiPageTextPdf({ label: 'Part 1', pageCount: 6 });
  const part2 = await createMultiPageTextPdf({ label: 'Part 2', pageCount: 6 });

  const rustBytes = mergeRust([part1, part2]);
  const pdfLibBytes = await mergeWithPdfLib([part1, part2]);

  const rustDoc = await PDFDocument.load(rustBytes);
  const pdfLibDoc = await PDFDocument.load(pdfLibBytes);
  assert.equal(rustDoc.getPageCount(), 12);
  assert.deepEqual(summarizePages(rustDoc), summarizePages(pdfLibDoc));
  assert.ok(rustBytes.length <= pdfLibBytes.length * 1.15, 'merged PDF byte size stays competitive with pdf-lib');
});

test('Rust merge candidate rejects encrypted PDFs and merges incremental, damaged and linearized ones', async t => {
  const ordinary = await createAnnotatedOrdinaryPdf({
    label: 'Plain',
    objectStreams: false,
    compression: false,
  });
  const unsupportedMessage = { message: 'This PDF variant is not supported by the Rust PDF merger.' };

  const assertMerges = async pdf => {
    const [merged, expected] = [mergeRust([ordinary, pdf]), await mergeWithPdfLib([ordinary, pdf])];
    const [pages, expectedPages] = await Promise.all([merged, expected].map(async bytes => (
      summarizePages(await PDFDocument.load(bytes))
    )));
    assert.deepEqual(pages, expectedPages);
    if (existsSync(fileURLToPath(gsJsUrl))) {
      const [actualPngs, expectedPngs] = [
        await renderPdfPagesPng(merged), await renderPdfPagesPng(expected),
      ];
      assert.equal(actualPngs.length, expectedPngs.length);
      actualPngs.forEach((png, index) => assert.ok(png.equals(expectedPngs[index])));
    }
  };

  await t.test('empty-password RC4 encrypted PDF', async () => {
    const encrypted = new Uint8Array(await readFile(encryptedPath));
    assert.throws(() => mergeRust([ordinary, encrypted]), unsupportedMessage);
  });

  await t.test('empty-password AES-128 encrypted PDF', async () => {
    const encrypted = new Uint8Array(await readFile(aesEmptyPasswordPath));
    assert.throws(() => mergeRust([ordinary, encrypted]), unsupportedMessage);
  });

  await t.test('password-required encrypted PDF', async () => {
    const encrypted = new Uint8Array(await readFile(passwordRequiredPath));
    assert.throws(() => mergeRust([ordinary, encrypted]), unsupportedMessage);
  });

  await t.test('incremental update PDF', async () => {
    const incremental = appendIncrementalUpdate(ordinary);
    await assertMerges(incremental);
  });

  await t.test('repaired xref: missing EOF marker', async () => {
    const truncated = ordinary.slice(0, -7);
    await assertMerges(truncated);
  });

  await t.test('repaired xref: invalid startxref offset', async () => {
    const damaged = damageStartXref(ordinary);
    await assertMerges(damaged);
  });

  await t.test('repaired xref: corrupted active xref entry offset', async () => {
    const corrupted = corruptXrefEntryOffset(ordinary);
    await assertMerges(corrupted);
  });

  await t.test('multi-xref linearized PDF (synthetic)', async () => {
    const linearized = createSyntheticMultiXrefLinearizedPdf();
    await assertMerges(linearized);
  });

  if (existsSync(fileURLToPath(qpdfJsUrl))) {
    await t.test('multi-xref linearized PDF (qpdf --linearize)', async () => {
      const qpdfMod = (await import(qpdfJsUrl.href)).default;
      const qpdf = await qpdfMod({ locateFile: file => `${qpdfAssetsDir}${file}` });
      qpdf.FS.writeFile('/plain.pdf', ordinary);
      assert.equal(qpdf.callMain(['--linearize', '/plain.pdf', '/linearized.pdf']), 0);
      const linearized = new Uint8Array(qpdf.FS.readFile('/linearized.pdf'));
      await assertMerges(linearized);
    });
  }
});

test('Rust merge candidate rejects malformed non-PDF inputs cleanly', () => {
  assert.throws(
    () => mergeRust([new TextEncoder().encode('not a PDF')]),
    { message: 'PDF merge failed.' },
  );
});
