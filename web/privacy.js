import { PDFDocument } from 'pdf-lib';
import { openPdf, pdfBlob, renderPage } from './pdf-operations.js';

const patterns = [
  /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi,
  /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g,
  /\b[2-9][0-9]{3}[ -]?[0-9]{4}[ -]?[0-9]{4}\b/g,
  /(?<!\d)(?:\+91[ .-]?)?[6-9]\d{4}[ .-]?\d{5}(?!\d)/g,
  /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g,
];

function runs(items) {
  let line = [];
  const lines = [];
  let y;
  for (const item of items) {
    if (!item.str) continue;
    if (line.length && Math.abs(item.transform[5] - y) > Math.max(3, item.height * .5)) {
      lines.push(line);
      line = [];
    }
    y = item.transform[5];
    line.push(item);
    if (item.hasEOL) { lines.push(line); line = []; }
  }
  if (line.length) lines.push(line);
  return lines;
}

function box(item, viewport) {
  const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
  const angle = Math.atan2(item.transform[1], item.transform[0]) - Math.PI * viewport.rotation / 180;
  return { x, y, angle, w: item.width * viewport.scale, h: item.height * viewport.scale };
}

export async function autoRedact(file, update) {
  const pdf = await openPdf(file);
  const output = await PDFDocument.create();
  let matches = 0;
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      update(`Redacting page ${i} of ${pdf.numPages}…`);
      const page = await pdf.getPage(i);
      const { canvas, context, viewport } = await renderPage(page, 2200);
      const { items } = await page.getTextContent();
      for (const line of runs(items)) {
        let text = '';
        const offsets = [];
        for (const item of line) {
          offsets.push(text.length);
          text += item.str + ' ';
        }
        const mask = new Set();
        for (const pattern of patterns) for (const match of text.matchAll(pattern)) {
          matches++;
          line.forEach((item, index) => {
            const start = offsets[index], end = start + item.str.length;
            if (match.index < end && match.index + match[0].length > start) mask.add(item);
          });
        }
        for (const item of mask) {
          const rect = box(item, viewport);
          context.save();
          context.translate(rect.x, rect.y);
          context.rotate(-rect.angle);
          context.fillStyle = '#000';
          context.fillRect(-2, -rect.h * 1.25, rect.w + 4, rect.h * 1.7);
          context.restore();
        }
      }
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .93));
      if (!jpeg) throw new Error('Could not rasterize a page.');
      const embed = await output.embedJpg(await jpeg.arrayBuffer());
      const view = page.getViewport({ scale: 1 });
      output.addPage([view.width, view.height]).drawImage(embed, { x: 0, y: 0, width: view.width, height: view.height });
      canvas.width = 0;
      page.cleanup();
    }
    if (!matches) throw new Error('No matching text found. Run OCR for scans and review the document manually.');
    return { blob: pdfBlob(await output.save()),
      message: `Detected ${matches} pattern match(es). Review every page before sharing. The export contains rasterized pages.` };
  } finally { await pdf.destroy(); }
}

export async function redactionReport(file, update) {
  const bytes = await file.arrayBuffer();
  const raw = new TextDecoder().decode(bytes);
  const lastXref = raw.lastIndexOf('startxref');
  const historical = /\/Prev\s+[0-9]+/.test(raw) || (lastXref >= 0 && raw.indexOf('startxref') !== lastXref);
  const pdf = await openPdf(file);
  const alerts = [];
  if (historical) alerts.push('The file appears to contain multiple saved revisions. Earlier versions may contain prior content.');
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      update(`Checking page ${i} of ${pdf.numPages}…`);
      const page = await pdf.getPage(i);
      if ((await page.getAnnotations()).some(annotation => annotation.subtype === 'Redact')) {
        alerts.push(`Page ${i}: unapplied redaction annotation found.`);
      }
      const { items } = await page.getTextContent();
      if (items.some(item => item.str?.trim().length >= 4)) {
        const { canvas, context, viewport } = await renderPage(page, 1100);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let suspicious = false;
        for (const item of items) {
          if (!item.str || item.str.trim().length < 4) continue;
          const rect = box(item, viewport);
          if (Math.abs(rect.angle) > .1 || rect.w < 8 || rect.h < 3) continue;
          let black = 0, inside = 0;
          for (let v = 1; v <= 4; v++) for (let u = 1; u <= 10; u++) {
            const x = Math.round(rect.x + rect.w * u / 11), y = Math.round(rect.y - rect.h * v / 5);
            if (x < 0 || x >= canvas.width || y < 0 || y >= canvas.height) continue;
            const pos = (y * canvas.width + x) * 4;
            inside++;
            if (pixels[pos] < 42 && pixels[pos + 1] < 42 && pixels[pos + 2] < 42) black++;
          }
          if (inside >= 20 && black / inside >= .93) { suspicious = true; break; }
        }
        if (suspicious) alerts.push(`Page ${i}: selectable text overlaps a nearly solid black area.`);
        canvas.width = 0;
      }
      page.cleanup();
    }
  } finally { await pdf.destroy(); }
  return (alerts.join('\n\n') || 'No obvious redaction problems found.') +
    '\n\nThis is a heuristic check. It can miss hidden text, partial masks, and earlier content.';
}
