export const formats = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
};

const quality = {
  low: { scale: 1, edge: 1200, encoding: 0.65 },
  normal: { scale: 2, edge: 2200, encoding: 0.85 },
  high: { scale: 3, edge: 3600, encoding: 0.97 },
};
const filters = {
  original: 'none',
  mono: 'grayscale(1) contrast(10000%)',
  sepia: 'sepia(1)',
  contrast: 'contrast(1.75)',
};
const maxPixels = 12_000_000;
const maxEdge = 8192;

export function selectedPages(value, total) {
  if (!value.trim()) return Array.from({ length: total }, (_, index) => index + 1);
  const unique = new Set();
  for (const part of value.split(',')) {
    const range = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!range) return null;
    const first = Number(range[1]);
    const last = range[2] === undefined ? first : Number(range[2]);
    if (first < 1 || last < first || last > total) return null;
    for (let page = first; page <= last; page++) unique.add(page);
  }
  return [...unique].sort((a, b) => a - b);
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  return { canvas, context };
}

function pageSize(page, settings) {
  const { width, height } = page.getViewport({ scale: 1 });
  const factor = Math.min(settings.scale, settings.edge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
  return { width: width * factor, height: height * factor, factor };
}

async function drawPage(page, size, output, style, top = 0, direct = false) {
  const viewport = page.getViewport({ scale: size.factor });
  if (direct) {
    try {
      await page.render({ canvas: output.canvas, canvasContext: output.context, viewport, background: '#fff' }).promise;
    } finally {
      page.cleanup();
    }
    return;
  }
  const { canvas, context } = makeCanvas(size.width, size.height);
  try {
    await page.render({ canvas, canvasContext: context, viewport, background: '#fff' }).promise;
    if ('filter' in output.context) output.context.filter = filters[style];
    else if (style !== 'original') filterPixels(context, canvas.width, canvas.height, style);
    output.context.drawImage(canvas, Math.floor((output.canvas.width - canvas.width) / 2), top);
  } finally {
    canvas.width = 0;
    page.cleanup();
  }
}

function filterPixels(context, width, height, style) {
  const pixels = context.getImageData(0, 0, width, height);
  const data = pixels.data;
  for (let index = 0; index < data.length; index += 4) {
    const [r, g, b] = [data[index], data[index + 1], data[index + 2]];
    if (style === 'mono') {
      const value = .2126 * r + .7152 * g + .0722 * b >= 128 ? 255 : 0;
      data[index] = data[index + 1] = data[index + 2] = value;
    } else if (style === 'sepia') {
      data[index] = .393 * r + .769 * g + .189 * b;
      data[index + 1] = .349 * r + .686 * g + .168 * b;
      data[index + 2] = .272 * r + .534 * g + .131 * b;
    } else {
      data[index] = (r - 128) * 1.75 + 128;
      data[index + 1] = (g - 128) * 1.75 + 128;
      data[index + 2] = (b - 128) * 1.75 + 128;
    }
  }
  context.putImageData(pixels, 0, 0);
}

async function encode(canvas, format, encoding) {
  const mime = formats[format];
  const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, encoding));
  if (blob?.type === mime) return blob;
  if (format !== 'webp') throw new Error('encode');
  const { default: encodeWebP } = await import('@jsquash/webp/encode.js');
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return new Blob([await encodeWebP(pixels, { quality: Math.round(encoding * 100) })], { type: mime });
}

export async function convertPdfImages(pdf, pages, options, progress, output) {
  const settings = quality[options.quality];
  if (options.layout === 'long') {
    const measurements = [];
    for (const pageNumber of pages) {
      const page = await pdf.getPage(pageNumber);
      measurements.push(pageSize(page, settings));
      page.cleanup();
    }
    const totalHeight = measurements.reduce((sum, size) => sum + size.height, 0);
    const maxWidth = measurements.reduce((width, size) => Math.max(width, size.width), 0);
    const scale = Math.min(1, maxEdge / Math.max(maxWidth, totalHeight),
      Math.sqrt(maxPixels / (maxWidth * totalHeight)));
    const sizes = measurements.map(size => ({
      width: Math.max(1, Math.floor(size.width * scale)),
      height: Math.max(1, Math.floor(size.height * scale)),
      factor: size.factor * scale,
    }));
    const width = sizes.reduce((largest, size) => Math.max(largest, size.width), 0);
    const height = sizes.reduce((sum, size) => sum + size.height, 0);
    if (height > maxEdge || width * height > maxPixels) throw new Error('tooManyPages');
    const image = makeCanvas(width, height);
    try {
      let top = 0;
      for (const [index, pageNumber] of pages.entries()) {
        progress(index + 1);
        await drawPage(await pdf.getPage(pageNumber), sizes[index], image, options.style, top);
        top += sizes[index].height;
      }
      await output(await encode(image.canvas, options.format, settings.encoding), null, scale < 1);
    } finally {
      image.canvas.width = 0;
    }
    return;
  }

  for (const [index, pageNumber] of pages.entries()) {
    progress(index + 1);
    const page = await pdf.getPage(pageNumber);
    const size = pageSize(page, settings);
    size.width = Math.max(1, Math.ceil(size.width));
    size.height = Math.max(1, Math.ceil(size.height));
    const image = makeCanvas(size.width, size.height);
    try {
      await drawPage(page, size, image, options.style, 0, options.style === 'original');
      await output(await encode(image.canvas, options.format, settings.encoding), pageNumber, false);
    } finally {
      image.canvas.width = 0;
    }
  }
}
