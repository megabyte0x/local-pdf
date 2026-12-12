import { PDFDocument } from 'pdf-lib';
import { analyzeSizeJavaScript, formatSizeAnalysis } from './pdf-size-js.js';
import { loadPdfWasmTools } from './pdf-wasm-loader.js';

const PDF_MIME = 'application/pdf';
export const pdfBlob = (data) => new Blob([data], { type: PDF_MIME });
export const asBlob = (value, type) => new Blob([value], { type });
export const escapeXml = (text) => String(text).replace(/[<>&"']/g, (c) => ({
  '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
})[c]);
export const filename = (file) => file.name.replace(/\.[^.]+$/, '');
export const size = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;

export async function openPdf(file, onPassword) {
  const path = '/pdfjs-viewer/pdf.mjs';
  const pdfjs = await import(/* @vite-ignore */ path);
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs-viewer/pdf.worker.mjs';
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: '/pdfjs-viewer/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs-viewer/standard_fonts/',
    wasmUrl: '/pdfjs-viewer/wasm/',
    iccUrl: '/pdfjs-viewer/iccs/',
    isEvalSupported: false,
  });
  if (onPassword) {
    task.onPassword = async (retry, reason) => {
      try {
        const password = await onPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
        retry(password ?? new Error('Password entry cancelled'));
      } catch (error) {
        retry(error);
      }
    };
  }
  try {
    return await task.promise;
  } catch (error) {
    await task.destroy();
    throw error;
  }
}

export async function pdfText(pdf, update = () => {}) {
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    update(`Reading page ${i} of ${pdf.numPages}…`);
    const page = await pdf.getPage(i);
    const { items } = await page.getTextContent();
    pages.push(items.map((item) => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('').trim());
    page.cleanup();
  }
  return pages;
}

export async function renderPage(page, max = 1500) {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2.5, max / Math.max(base.width, base.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext('2d', { willReadFrequently: false });
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  return { canvas, context, viewport };
}

export async function flip(file, direction) {
  const input = await PDFDocument.load(await file.arrayBuffer());
  const output = await PDFDocument.create();
  for (let i = 0; i < input.getPageCount(); i++) {
    const original = input.getPage(i);
    const { width, height } = original.getSize();
    const page = output.addPage([width, height]);
    page.setRotation(original.getRotation());
    if (!original.node.Contents()) continue;
    const embed = await output.embedPage(original);
    const horizontal = direction !== 'vertical';
    page.drawPage(embed, {
      x: horizontal ? width : 0, y: horizontal ? 0 : height,
      xScale: horizontal ? -1 : 1, yScale: horizontal ? 1 : -1,
    });
  }
  return pdfBlob(await output.save());
}

async function section(source, start, end) {
  const pdf = await PDFDocument.create();
  const pages = await pdf.copyPages(source, Array.from({ length: end - start }, (_, i) => start + i));
  for (const page of pages) pdf.addPage(page);
  return pdf.save();
}

export async function archiveSections(file, mode, option, update) {
  const source = await PDFDocument.load(await file.arrayBuffer());
  const entries = [];
  const pages = source.getPageCount();
  if (mode === 'size') {
    const limit = Number(option) * 1024;
    if (!(limit > 0)) throw new Error('Enter a positive part size.');
    const warnings = [];
    for (let first = 0; first < pages;) {
      update(`Packaging from page ${first + 1}…`);
      let low = first + 2, high = pages;
      let end = first + 1;
      let payload = await section(source, first, end);
      if (payload.byteLength > limit) {
        warnings.push(`Page ${first + 1} exceeds the limit by itself (${size(payload.byteLength)}).`);
      } else {
        while (low <= high) {
          const next = Math.floor((low + high) / 2);
          const bytes = await section(source, first, next);
          if (bytes.byteLength <= limit) { end = next; payload = bytes; low = next + 1; }
          else high = next - 1;
        }
      }
      entries.push({ name: `pages-${first + 1}-${end}.pdf`, data: payload });
      first = end;
    }
    if (warnings.length) entries.push({ name: 'oversize-pages.txt', data: warnings.join('\n') });
  } else {
    const pdf = await openPdf(file);
    let boundaries;
    try {
      if (mode === 'text') {
        const query = String(option).trim().toLocaleLowerCase();
        if (!query) throw new Error('Enter text to find.');
        const content = await pdfText(pdf, update);
        boundaries = content.flatMap((page, index) => page.toLocaleLowerCase().includes(query) ? [index] : []);
      } else {
        const outline = await pdf.getOutline();
        const positions = await Promise.all((outline || []).map(async (entry) => {
          const dest = typeof entry.dest === 'string' ? await pdf.getDestination(entry.dest) : entry.dest;
          if (!dest?.length) return null;
          return typeof dest[0] === 'number' ? dest[0] : pdf.getPageIndex(dest[0]);
        }));
        boundaries = positions.filter((i) => i !== null);
      }
    } finally { await pdf.destroy(); }
    if (!boundaries.length) throw new Error(mode === 'text' ? 'No pages match that text.' : 'This PDF has no usable top-level bookmarks.');
    boundaries = Array.from(new Set([0, ...boundaries, pages])).filter(i => i >= 0 && i <= pages).sort((a, b) => a - b);
    for (let i = 1; i < boundaries.length; i++) {
      const start = boundaries[i - 1], end = boundaries[i];
      entries.push({ name: `pages-${start + 1}-${end}.pdf`, data: await section(source, start, end) });
    }
  }
  const { buildZip } = await loadPdfWasmTools();
  return new Blob([buildZip(entries)], { type: 'application/zip' });
}

export async function analyzeSize(file) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { analyzeSize: analyzeWasm } = await loadPdfWasmTools();
    return formatSizeAnalysis(file, analyzeWasm(bytes));
  } catch {
    return analyzeSizeJavaScript(file);
  }
}

export function pieces(text) {
  return String(text).trim().split(/\n+|(?<=[.!?])\s+(?=[\p{Lu}\d])/u).map(s => s.trim()).filter(s => s.length >= 12);
}

const STOP = new Set('about also and are but can could does for from had has have how into its may more most not only other our shall should some than that the their them then there these they this those through was were what when where which while who will with would your'.split(' '));
const words = (text) => (text.toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(w => !STOP.has(w));

export function excerpts(pages, query) {
  const lines = pages.flatMap((text, page) => pieces(text).map((line) => ({ line, page: page + 1 })));
  if (!lines.length) throw new Error('No selectable text found. Run OCR on scanned PDFs first.');
  const terms = new Map();
  for (const term of query ? words(query) : lines.flatMap(entry => words(entry.line))) {
    terms.set(term, (terms.get(term) || 0) + 1);
  }
  const ranked = lines.map((entry, order) => {
    const unique = [...new Set(words(entry.line))];
    const score = unique.reduce((acc, word) => acc + (query ? terms.get(word) || 0 : Math.log(terms.get(word) || 1)), 0);
    return { ...entry, order, score: query ? score : score / Math.sqrt(unique.length || 1) };
  });
  const chosen = ranked.filter(entry => !query || entry.score > 0).sort((a, b) => b.score - a.score).slice(0, query ? 5 : 7);
  if (!query) chosen.sort((a, b) => a.order - b.order);
  if (!chosen.length) return 'No relevant passages found. Try specific words from the document.';
  return chosen.map(({ line, page }) => `Page ${page} · ${line}`).join('\n\n');
}
