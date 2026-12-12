import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import DOMPurify from 'dompurify';
import { jsPDF } from 'jspdf';
import PptxGenJS from 'pptxgenjs';
import { encodeJpeg } from './jpeg-encoding.js';
import { loadPdfWasmTools } from './pdf-wasm-loader.js';
import { escapeXml, openPdf, pdfBlob, pdfText, renderPage } from './pdf-operations.js';

const jpegDataUrl = async canvas => {
  const jpeg = await encodeJpeg(canvas);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(jpeg);
  });
};
const pixels = (canvas, type) => new Promise((resolve, reject) =>
  canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Couldn’t render this page.')), type, .9));

export async function imagesToPdf(files, format, update) {
  const pdf = await PDFDocument.create();
  for (const [index, file] of files.entries()) {
    update(`Adding image ${index + 1} of ${files.length}…`);
    let image;
    if (format === 'jfif') {
      image = await pdf.embedJpg(await file.arrayBuffer());
    } else {
      const frame = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = frame.width;
      canvas.height = frame.height;
      try {
        canvas.getContext('2d').drawImage(frame, 0, 0);
        image = await pdf.embedPng(await (await pixels(canvas, 'image/png')).arrayBuffer());
      } finally {
        frame.close();
        canvas.width = 0;
      }
    }
    const scale = Math.min(0.75, 14400 / Math.max(image.width, image.height));
    const width = image.width * scale;
    const height = image.height * scale;
    pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
  }
  return pdfBlob(await pdf.save());
}

export async function textToPdf(text, options = {}) {
  if (!String(text).trim()) throw new Error('Enter some text first.');
  const { title = '', handwriting = false, ink = 'blue' } = options;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fontFile = handwriting ? 'Kalam-Regular.ttf' : 'NotoSans-Regular.ttf';
  const font = await pdf.embedFont(await (await fetch('/local-fonts/' + fontFile)).arrayBuffer(), { subset: true });
  const color = handwriting && ink === 'blue' ? rgb(.11, .24, .5) : rgb(.09, .11, .14);
  const width = 595, height = 842, margin = 53;
  const fontSize = handwriting ? 16 : 11, step = handwriting ? 24 : 18;
  let page, y;
  const addPage = () => {
    page = pdf.addPage([width, height]);
    y = height - margin - fontSize;
    if (handwriting) {
      for (let line = y - 4; line >= margin - 4; line -= step) {
        page.drawLine({ start: { x: 35, y: line }, end: { x: width - 32, y: line },
          color: rgb(.82, .88, .94), thickness: .6 });
      }
      page.drawLine({ start: { x: 45, y: margin - 5 }, end: { x: 45, y: height - margin + 6 },
        color: rgb(.94, .72, .75), thickness: .75 });
    }
  };
  addPage();
  const draw = (line, sz, lineStep) => {
    if (y < margin) addPage();
    if (line) page.drawText(line, { x: margin, y, size: sz, font, color });
    y -= lineStep;
  };
  if (title) for (const line of wrap(title, font, 21, width - 2 * margin)) draw(line, 21, 32);
  for (const paragraph of text.replace(/\r/g, '').split('\n')) {
    for (const line of wrap(paragraph, font, fontSize, width - 2 * margin)) draw(line, fontSize, step);
  }
  return pdfBlob(await pdf.save());
}

function wrap(line, font, fontSize, maxWidth) {
  const result = [];
  let current = '';
  const fits = (text) => font.widthOfTextAtSize(text, fontSize) <= maxWidth;
  for (const word of line.split(/\s+/).filter(Boolean)) {
    const combined = current ? current + ' ' + word : word;
    if (fits(combined)) { current = combined; continue; }
    if (current) result.push(current);
    current = '';
    for (const char of word) {
      if (current && !fits(current + char)) { result.push(current); current = ''; }
      current += char;
    }
  }
  result.push(current);
  return result;
}

export async function htmlPdf(html) {
  if (!html.trim()) throw new Error('Select an HTML file or paste markup.');
  const sanitized = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['iframe', 'link', 'object', 'embed', 'form', 'base'],
  });
  const print = document.createElement('article');
  print.innerHTML = sanitized;
  Object.assign(print.style, { width: '720px', colorScheme: 'light', color: '#111', background: '#fff',
    fontFamily: 'sans-serif', lineHeight: '1.45', padding: '20px' });
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  await pdf.html(print, { x: 0, y: 0, width: 523, windowWidth: 720, margin: [36, 36, 36, 36],
    autoPaging: 'text', html2canvas: { backgroundColor: '#ffffff', useCORS: false, logging: false } });
  return pdf.output('blob');
}

export async function pdfHtml(file, update) {
  const pdf = await openPdf(file);
  const chunks = ['<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>', escapeXml(file.name), '</title><style>body{margin:0;background:#ddd}main{max-width:900px;margin:auto}section{position:relative;margin:12px 0}img{width:100%;display:block}.text{position:absolute;white-space:pre;color:transparent;line-height:1;user-select:text}a{position:absolute}</style><main>'];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      update(`Rendering page ${i} of ${pdf.numPages}…`);
      const page = await pdf.getPage(i);
      const { canvas, viewport } = await renderPage(page, 1500);
      chunks.push('<section><img alt="', `Page ${i}`, '" src="', await jpegDataUrl(canvas), '">');
      const { items } = await page.getTextContent();
      for (const item of items) {
        if (!item.str) continue;
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        const font = Math.abs(item.height * viewport.scale);
        chunks.push(`<span class="text" style="left:${x / viewport.width * 100}%;top:${(y - font) / viewport.height * 100}%;font-size:clamp(4px,${font / viewport.width * 100}vw,${font / viewport.width * 900}px)">`,
          escapeXml(item.str), '</span>');
      }
      for (const item of await page.getAnnotations()) {
        if (!item.url || !/^https?:\/\//i.test(item.url) || !item.rect) continue;
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(item.rect);
        chunks.push(`<a aria-label="PDF link" href="${escapeXml(item.url)}" rel="noreferrer" style="left:${Math.min(x1, x2) / viewport.width * 100}%;top:${Math.min(y1, y2) / viewport.height * 100}%;width:${Math.abs(x2 - x1) / viewport.width * 100}%;height:${Math.abs(y2 - y1) / viewport.height * 100}%"></a>`);
      }
      chunks.push('</section>');
      canvas.width = 0;
      page.cleanup();
    }
    chunks.push('</main></html>');
    return new Blob(chunks, { type: 'text/html' });
  } finally { await pdf.destroy(); }
}

export async function pdfPptx(file, mode, update) {
  const pdf = await openPdf(file);
  const pptx = new PptxGenJS();
  const width = 13.33, height = 7.5;
  pptx.layout = 'LAYOUT_WIDE';
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      update(`Making slide ${i} of ${pdf.numPages}…`);
      const page = await pdf.getPage(i);
      const slide = pptx.addSlide();
      if (mode === 'editable') {
        const viewport = page.getViewport({ scale: 1 });
        const scale = Math.min(width / viewport.width, height / viewport.height);
        const dx = (width - viewport.width * scale) / 2;
        const dy = (height - viewport.height * scale) / 2;
        const { items } = await page.getTextContent();
        for (const item of items) {
          if (!item.str) continue;
          const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
          const font = Math.max(4, Math.abs(item.height * scale * 72));
          slide.addText(item.str, { x: dx + x * scale, y: dy + y * scale - font / 72,
            w: Math.max(.03, item.width * scale * 1.14), h: font / 57,
            margin: 0, fontFace: 'Arial', fontSize: font, breakLine: false, valign: 'top', wrap: false });
        }
      } else {
        const { canvas } = await renderPage(page, 1600);
        const scale = Math.min(width / canvas.width, height / canvas.height);
        const w = canvas.width * scale, h = canvas.height * scale;
        slide.addImage({ data: await jpegDataUrl(canvas), x: (width - w) / 2, y: (height - h) / 2, w, h });
        canvas.width = 0;
      }
      page.cleanup();
    }
    return await pptx.write({ outputType: 'blob', compression: true });
  } finally { await pdf.destroy(); }
}

export async function pdfEpub(file, update) {
  const pdf = await openPdf(file);
  try {
    const pages = await pdfText(pdf, update);
    if (!pages.some(Boolean)) throw new Error('No selectable text found. Run OCR first.');
    const entries = [], id = crypto.randomUUID();
    const title = escapeXml(file.name.replace(/\.pdf$/i, ''));
    entries.push({ name: 'mimetype', data: 'application/epub+zip', compression: 0 });
    entries.push({ name: 'META-INF/container.xml', data: '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' });
    const manifest = [], spine = [], links = [];
    for (let i = 0; i < pages.length; i++) {
      const key = `p${i + 1}`;
      manifest.push(`<item id="${key}" href="${key}.xhtml" media-type="application/xhtml+xml"/>`);
      spine.push(`<itemref idref="${key}"/>`);
      links.push(`<li><a href="${key}.xhtml">Page ${i + 1}</a></li>`);
      entries.push({ name: `EPUB/${key}.xhtml`, data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Page ${i + 1}</title></head><body><h1>Page ${i + 1}</h1>${pages[i].split('\n').filter(Boolean).map(line => `<p>${escapeXml(line)}</p>`).join('')}</body></html>` });
    }
    entries.push({ name: 'EPUB/nav.xhtml', data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body><nav epub:type="toc"><h1>Contents</h1><ol>${links.join('')}</ol></nav></body></html>` });
    entries.push({ name: 'EPUB/book.opf', data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:${id}</dc:identifier><dc:title>${title}</dc:title><dc:language>und</dc:language><meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${manifest.join('')}</manifest><spine>${spine.join('')}</spine></package>` });
    const { buildZip } = await loadPdfWasmTools();
    return new Blob([buildZip(entries)], { type: 'application/epub+zip' });
  } finally { await pdf.destroy(); }
}

const INK = {
  black: [20, 23, 25], blue: [34, 67, 176], red: [164, 36, 36], violet: [96, 43, 128],
};

export async function thumbprint(file, ink, threshold) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const color = INK[ink] || INK.black;
  const limit = Number(threshold);
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b] = [image.data[i], image.data[i + 1], image.data[i + 2]];
    const intensity = ink === 'black' ? (r * .21 + g * .72 + b * .07)
      : 255 - Math.max(0, (ink === 'red' ? r - Math.max(g, b) : Math.max(b, ink === 'violet' ? r : 0) - g)) * 2.2;
    const alpha = Math.min(255, Math.max(0, (limit - intensity) * 4));
    image.data.set([...color, alpha], i);
  }
  context.putImageData(image, 0, 0);
  return pixels(canvas, 'image/png');
}
