import { PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';

export async function createSizeAnalyzerFixture({
  objectStreams,
  compression,
  indirectContentsArray = false,
  inheritedPageTree = false,
}) {
  const pdf = await PDFDocument.create();
  const fixedDate = new Date('2020-01-02T03:04:05.000Z');
  pdf.setCreationDate(fixedDate);
  pdf.setModificationDate(fixedDate);
  pdf.setTitle('Analyzer parity fixture');
  pdf.setProducer('Local PDF analyzer test');

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([300, 400]);
  first.drawText('A representative page content stream.', { x: 24, y: 350, size: 12, font });

  const second = pdf.addPage([300, 400]);
  second.drawText('A second page exercises page counting.', { x: 24, y: 350, size: 12, font });

  const imageStream = pdf.context.register(pdf.context.stream(new Uint8Array(768).fill(0x49), {
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: PDFNumber.of(16),
    Height: PDFNumber.of(16),
    ColorSpace: PDFName.of('DeviceRGB'),
    BitsPerComponent: PDFNumber.of(8),
  }));
  const fontStream = pdf.context.register(pdf.context.stream(new Uint8Array(1536).fill(0x46)));
  const otherStream = pdf.context.register(pdf.context.stream(
    new Uint8Array(2048).fill(0x4f), { Type: PDFName.of('EmbeddedFile') },
  ));
  const metadataStream = pdf.context.register(pdf.context.stream(
    new Uint8Array(1024).fill(0x4d), { Type: PDFName.of('Metadata'), Subtype: PDFName.of('XML') },
  ));
  const fontDictionary = pdf.context.register(pdf.context.obj({
    FontFile: metadataStream,
    FontFile2: fontStream,
    FontFile3: imageStream,
  }));
  const pageContents = first.node.get(PDFName.of('Contents'));
  const contents = pdf.context.obj([pageContents, imageStream, fontStream, metadataStream]);
  first.node.set(PDFName.of('Contents'), indirectContentsArray ? pdf.context.register(contents) : contents);
  if (inheritedPageTree) {
    const pages = pdf.catalog.Pages();
    pages.set(PDFName.of('MediaBox'), pdf.context.obj([0, 0, 300, 400]));
    pages.set(PDFName.of('Resources'), first.node.get(PDFName.of('Resources')));
    first.node.delete(PDFName.of('MediaBox'));
    first.node.delete(PDFName.of('Resources'));
    second.node.delete(PDFName.of('MediaBox'));
    second.node.delete(PDFName.of('Resources'));
  }
  pdf.catalog.set(PDFName.of('Metadata'), metadataStream);
  pdf.catalog.set(PDFName.of('AnalyzerFixtureStreams'), pdf.context.obj([imageStream, fontDictionary, otherStream]));

  return new Uint8Array(await pdf.save({ useObjectStreams: objectStreams, useCompression: compression }));
}

export async function createLargeSizeAnalyzerFixture() {
  const pdf = await PDFDocument.create();
  const fixedDate = new Date('2020-01-02T03:04:05.000Z');
  pdf.setCreationDate(fixedDate);
  pdf.setModificationDate(fixedDate);
  pdf.setTitle('Large analyzer benchmark fixture');

  const page = pdf.addPage([612, 792]);
  const imageBytes = new Uint8Array(2048 * 1024 * 3);
  let state = 0x12345678;
  for (let index = 0; index < imageBytes.length; index++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    imageBytes[index] = state & 0xff;
  }
  const imageStream = pdf.context.register(pdf.context.stream(imageBytes, {
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: PDFNumber.of(2048),
    Height: PDFNumber.of(1024),
    ColorSpace: PDFName.of('DeviceRGB'),
    BitsPerComponent: PDFNumber.of(8),
  }));
  const pageContent = pdf.context.register(pdf.context.stream(
    new TextEncoder().encode('q 580 0 0 580 16 16 cm /LargeImage Do Q'),
  ));
  page.node.set(PDFName.of('Contents'), pageContent);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({
    XObject: { LargeImage: imageStream },
  }));

  const fontStream = pdf.context.register(pdf.context.stream(new Uint8Array(64 * 1024).fill(0x46)));
  const fontDictionary = pdf.context.register(pdf.context.obj({ FontFile2: fontStream }));
  const metadataStream = pdf.context.register(pdf.context.stream(
    new Uint8Array(16 * 1024).fill(0x4d), { Type: PDFName.of('Metadata'), Subtype: PDFName.of('XML') },
  ));
  const otherStream = pdf.context.register(pdf.context.stream(
    new Uint8Array(32 * 1024).fill(0x4f), { Type: PDFName.of('EmbeddedFile') },
  ));
  pdf.catalog.set(PDFName.of('Metadata'), metadataStream);
  pdf.catalog.set(PDFName.of('AnalyzerFixtureStreams'), pdf.context.obj([imageStream, fontDictionary, otherStream]));

  return new Uint8Array(await pdf.save({ useObjectStreams: true, useCompression: false }));
}

export const asPdfFile = bytes => new Blob([bytes], { type: 'application/pdf' });
