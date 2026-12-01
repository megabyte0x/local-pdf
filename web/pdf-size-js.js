import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';

const size = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;

export async function analyzeSizeJavaScriptRaw(file) {
  const pdf = await PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
  const totals = { images: 0, fonts: 0, pageContent: 0, metadata: 0, otherStreams: 0 };
  const pageStreams = new Set(), fonts = new Set();
  for (const page of pdf.getPages()) {
    const content = page.node.get(PDFName.of('Contents'));
    for (const entry of content instanceof PDFArray ? content.asArray() : [content]) {
      if (entry) pageStreams.add(entry.toString());
    }
  }
  const all = pdf.context.enumerateIndirectObjects();
  for (const [, object] of all) {
    if (object instanceof PDFDict) for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
      const ref = object.get(PDFName.of(key));
      if (ref) fonts.add(ref.toString());
    }
  }
  for (const [ref, object] of all) {
    if (!(object instanceof PDFRawStream)) continue;
    const type = object.dict.get(PDFName.of('Type'))?.toString();
    const subtype = object.dict.get(PDFName.of('Subtype'))?.toString();
    const group = subtype === '/Image' ? 'images' : type === '/Metadata' ? 'metadata'
      : fonts.has(ref.toString()) ? 'fonts' : pageStreams.has(ref.toString()) ? 'pageContent' : 'otherStreams';
    totals[group] += object.getContentsSize();
  }
  return { pages: pdf.getPageCount(), ...totals };
}

export function formatSizeAnalysis(file, analysis) {
  const totals = {
    Images: analysis.images,
    Fonts: analysis.fonts,
    'Page content': analysis.pageContent,
    Metadata: analysis.metadata,
    'Other streams': analysis.otherStreams,
  };
  const counted = Object.values(totals).reduce((sum, value) => sum + value, 0);
  return `${analysis.pages} page(s) · ${size(file.size)} total\n\n` +
    Object.entries(totals).map(([name, bytes]) => `${name}: ${size(bytes)}`).join('\n') +
    `\nContainer and other data: about ${size(Math.max(0, file.size - counted))}\n\nValues are estimates based on stored PDF streams.`;
}

export async function analyzeSizeJavaScript(file) {
  return formatSizeAnalysis(file, await analyzeSizeJavaScriptRaw(file));
}
