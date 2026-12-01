const encoder = new TextEncoder();

function concat(parts) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function buildPdf(objects) {
  const parts = [];
  const offsets = [];
  let position = 0;
  const push = part => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    parts.push(bytes);
    position += bytes.length;
  };

  push('%PDF-1.7\n%LocalPDF\n');
  objects.forEach((object, index) => {
    offsets[index] = position;
    push(`${index + 1} 0 obj\n${object.body}`);
    if (object.stream) {
      push('\nstream\n');
      push(object.stream);
      push('\nendstream');
    }
    push('\nendobj\n');
  });

  const xrefOffset = position;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  push(xref);
  return concat(parts);
}

export function resourceHeavyPdf(pageCount = 8, imageSize = 48) {
  const objects = [];
  const imageFirst = 3;
  const pageFirst = imageFirst + pageCount;
  const contentFirst = pageFirst + pageCount;
  const xobjects = Array.from(
    { length: pageCount },
    (_, index) => `/Im${index} ${imageFirst + index} 0 R`
  ).join(' ');

  objects.push({ body: '<< /Type /Catalog /Pages 2 0 R >>' });
  objects.push({
    body:
      `<< /Type /Pages /Kids [` +
      Array.from({ length: pageCount }, (_, index) => `${pageFirst + index} 0 R`).join(' ') +
      `] /Count ${pageCount} >>`,
  });

  for (let index = 0; index < pageCount; index++) {
    const pixels = new Uint8Array(imageSize * imageSize);
    let state = (0x9e3779b9 ^ (index + 1)) >>> 0;
    for (let pixel = 0; pixel < pixels.length; pixel++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      pixels[pixel] = state & 0xff;
    }
    objects.push({
      body:
        `<< /Type /XObject /Subtype /Image /Width ${imageSize} /Height ${imageSize} ` +
        `/ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${pixels.length} >>`,
      stream: pixels,
    });
  }

  for (let index = 0; index < pageCount; index++) {
    objects.push({
      body:
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${100 + index} 200] ` +
        `/Contents ${contentFirst + index} 0 R /Resources << /XObject << ${xobjects} >> >> >>`,
    });
  }

  for (let index = 0; index < pageCount; index++) {
    const content = encoder.encode(`q 100 0 0 100 0 0 cm /Im${index} Do Q\n`);
    objects.push({
      body: `<< /Length ${content.length} >>`,
      stream: content,
    });
  }

  return buildPdf(objects);
}

export function nestedPageTreePdf() {
  const objects = [
    { body: '<< /Type /Catalog /Pages 2 0 R >>' },
    {
      body: '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 3 /MediaBox [0 0 200 300] >>',
    },
    {
      body: '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 5 0 R] /Count 2 /MediaBox [0 0 100 200] >>',
    },
    { body: '<< /Type /Page /Parent 3 0 R /Contents 7 0 R >>' },
    { body: '<< /Type /Page /Parent 3 0 R /Contents 8 0 R >>' },
    { body: '<< /Type /Page /Parent 2 0 R /Contents 9 0 R >>' },
    { body: '<< /Length 9 >>', stream: encoder.encode('q Q\n% one') },
    { body: '<< /Length 9 >>', stream: encoder.encode('q Q\n% two') },
    { body: '<< /Length 11 >>', stream: encoder.encode('q Q\n% three') },
  ];
  return buildPdf(objects);
}

export function annotatedPagePdf() {
  return buildPdf([
    { body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    {
      body:
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] ' +
        '/Contents 4 0 R /Annots [5 0 R] >>',
    },
    { body: '<< /Length 4 >>', stream: encoder.encode('q Q\n') },
    {
      body: '<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] /Contents (note) >>',
    },
  ]);
}

export function damagedStartXref(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const marker = text.lastIndexOf('startxref');
  if (marker < 0) throw new Error('PDF fixture has no startxref marker.');
  let start = marker + 'startxref'.length;
  while (/\s/.test(text[start] ?? '')) start++;
  let end = start;
  while (/\d/.test(text[end] ?? '')) end++;
  if (end === start) throw new Error('PDF fixture has no startxref offset.');
  return Buffer.from(`${text.slice(0, start)}0${text.slice(end)}`, 'latin1');
}

export function incrementalPdf(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const startxrefs = [...text.matchAll(/startxref\s+(\d+)/g)];
  const previousXref = startxrefs.at(-1)?.[1];
  const trailerOffset = text.lastIndexOf('trailer');
  const size = text.slice(trailerOffset).match(/\/Size\s+(\d+)/)?.[1];
  if (!previousXref || !size) throw new Error('PDF fixture has no trailer metadata.');

  const incrementalOffset = bytes.length + 1;
  const update =
    `xref\n0 1\n0000000000 65535 f \n` +
    `trailer\n<< /Size ${size} /Root 1 0 R /Prev ${previousXref} >>\n` +
    `startxref\n${incrementalOffset}\n%%EOF\n`;
  return Buffer.concat([Buffer.from(bytes), Buffer.from('\n'), Buffer.from(update, 'latin1')]);
}
