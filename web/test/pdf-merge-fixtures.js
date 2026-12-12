import { PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts, degrees, rgb } from 'pdf-lib';

const FIXED_DATE = new Date('2020-01-02T03:04:05.000Z');

export async function createAnnotatedOrdinaryPdf({
  label,
  objectStreams = true,
  compression = true,
  inheritedPageTree = false,
  indirectAnnots = false,
  accentColor = [0.15, 0.35, 0.75],
}) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  pdf.setTitle(`Merge fixture ${label}`);
  pdf.setProducer('Local PDF merge test');

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  // Page 1: Portrait 300x400 with text, vector shape, embedded RGB image, Link URI, internal GoTo, Text+Popup, and Square with /AP
  const page1 = pdf.addPage([300, 400]);
  page1.setCropBox(10, 10, 280, 380);
  page1.drawRectangle({ x: 20, y: 20, width: 260, height: 360, color: rgb(0.96, 0.97, 0.99) });
  page1.drawRectangle({ x: 20, y: 330, width: 260, height: 50, color: rgb(...accentColor) });
  page1.drawText(`${label} - Page 1`, { x: 32, y: 348, size: 16, font: bold, color: rgb(1, 1, 1) });
  page1.drawText('Body line with Helvetica font.', { x: 32, y: 290, size: 12, font, color: rgb(0.1, 0.1, 0.1) });

  // Page 2: Landscape 420x280 rotated 90 degrees, sharing the same font
  const page2 = pdf.addPage([420, 280]);
  page2.setRotation(degrees(90));
  page2.drawRectangle({ x: 16, y: 16, width: 388, height: 248, color: rgb(0.98, 0.96, 0.93) });
  page2.drawText(`${label} - Page 2 (Rotated)`, { x: 32, y: 220, size: 15, font: bold, color: rgb(...accentColor) });

  // 1. URI Link annotation on Page 1
  const uriAnnot = pdf.context.register(pdf.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Link'),
    Rect: [32, 240, 180, 260],
    Border: [0, 0, 0],
    P: page1.ref,
    A: {
      Type: PDFName.of('Action'),
      S: PDFName.of('URI'),
      URI: PDFString.of(`https://example.com/${label.toLowerCase()}`),
    },
  }));

  // 2. Internal GoTo Link annotation on Page 1 targeting Page 2
  const gotoAnnot = pdf.context.register(pdf.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Link'),
    Rect: [32, 200, 180, 220],
    Border: [0, 0, 0],
    P: page1.ref,
    A: {
      Type: PDFName.of('Action'),
      S: PDFName.of('GoTo'),
      D: [page2.ref, PDFName.of('Fit')],
    },
  }));

  // 3. Text annotation + Popup on Page 1
  const popupAnnot = pdf.context.register(pdf.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Popup'),
    Rect: [180, 120, 270, 190],
    Open: false,
  }));
  const textAnnot = pdf.context.register(pdf.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Text'),
    Rect: [32, 160, 56, 184],
    Contents: PDFString.of(`Note for ${label}`),
    P: page1.ref,
    Popup: popupAnnot,
  }));

  // 4. Square annotation with custom /AP appearance stream on Page 1
  const appearanceStream = pdf.context.register(pdf.context.stream(
    new TextEncoder().encode('q 0.8 0.2 0.2 RG 2 w 1 1 98 38 re S Q'),
    {
      Type: PDFName.of('XObject'),
      Subtype: PDFName.of('Form'),
      FormType: PDFNumber.of(1),
      BBox: [0, 0, 100, 40],
    },
  ));
  const squareAnnot = pdf.context.register(pdf.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Square'),
    Rect: [32, 90, 132, 130],
    P: page1.ref,
    AP: { N: appearanceStream },
  }));

  const annotsArray = pdf.context.obj([uriAnnot, gotoAnnot, textAnnot, popupAnnot, squareAnnot]);
  page1.node.set(PDFName.of('Annots'), indirectAnnots ? pdf.context.register(annotsArray) : annotsArray);

  if (inheritedPageTree) {
    const pages = pdf.catalog.Pages();
    pages.set(PDFName.of('MediaBox'), pdf.context.obj([0, 0, 300, 400]));
    pages.set(PDFName.of('Resources'), page1.node.get(PDFName.of('Resources')));
    page1.node.delete(PDFName.of('MediaBox'));
    page1.node.delete(PDFName.of('Resources'));
  }

  return new Uint8Array(await pdf.save({ useObjectStreams: objectStreams, useCompression: compression }));
}

export async function createMultiPageTextPdf({ label, pageCount }) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  pdf.setTitle(`Text workload ${label}`);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`${label} — Page ${i + 1} of ${pageCount}`, { x: 48, y: 720, size: 16, font });
    for (let line = 0; line < 18; line++) {
      page.drawText(
        `Line ${line + 1}: Representative offline document text for local PDF merge verification.`,
        { x: 48, y: 680 - line * 32, size: 11, font },
      );
    }
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: true, useCompression: true }));
}

export async function createImageHeavyPdf({ label, width = 1024, height = 1024, seed = 0x12345678 }) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  pdf.setTitle(`Image workload ${label}`);
  const page = pdf.addPage([612, 792]);
  const imageBytes = new Uint8Array(width * height * 3);
  let state = seed >>> 0;
  for (let i = 0; i < imageBytes.length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    imageBytes[i] = state & 0xff;
  }
  const imageStream = pdf.context.register(pdf.context.stream(imageBytes, {
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: PDFNumber.of(width),
    Height: PDFNumber.of(height),
    ColorSpace: PDFName.of('DeviceRGB'),
    BitsPerComponent: PDFNumber.of(8),
  }));
  const content = pdf.context.register(pdf.context.stream(
    new TextEncoder().encode('q 540 0 0 540 36 126 cm /Img0 Do Q'),
  ));
  page.node.set(PDFName.of('Contents'), content);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({
    XObject: { Img0: imageStream },
  }));
  return new Uint8Array(await pdf.save({ useObjectStreams: true, useCompression: false }));
}

export async function mergeWithPdfLib(inputs) {
  const output = await PDFDocument.create();
  for (const bytes of inputs) {
    const source = await PDFDocument.load(bytes);
    const copied = await output.copyPages(source, source.getPageIndices());
    for (const page of copied) output.addPage(page);
  }
  return new Uint8Array(await output.save({ useObjectStreams: true }));
}
