import { loadPdfWasmTools } from './pdf-wasm-loader.js';

const mime = 'image/jpeg';

function withDensity(bytes, dpi) {
  if (!Number.isFinite(dpi) || dpi <= 0) return new Blob([bytes], { type: mime });
  const density = Math.min(65535, Math.max(1, Math.round(dpi)));
  const pixelsPerInch = new Uint8Array([1, density >> 8, density & 255, density >> 8, density & 255]);
  for (let offset = 2; offset + 4 <= bytes.length && bytes[offset] === 255;) {
    if (bytes[offset + 1] === 255) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes[offset + 2] * 256 + bytes[offset + 3];
    if (length < 2 || offset + 2 + length > bytes.length) break;
    if (marker === 0xe0 && length >= 16 && bytes[offset + 4] === 74 && bytes[offset + 5] === 70
      && bytes[offset + 6] === 73 && bytes[offset + 7] === 70 && bytes[offset + 8] === 0) {
      bytes.set(pixelsPerInch, offset + 11);
      return new Blob([bytes], { type: mime });
    }
    offset += 2 + length;
  }
  const jfif = new Uint8Array([255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, ...pixelsPerInch, 0, 0]);
  return new Blob([bytes.subarray(0, 2), jfif, bytes.subarray(2)], { type: mime });
}

export async function encodeJpeg(source, { quality = .95, dpi } = {}) {
  if (!source.width || !source.height) throw new Error('Could not encode JPEG.');
  const isCanvas = typeof source.getContext === 'function';
  let bytes;
  let usedWasm = false;
  try {
    const pixels = isCanvas ? source.getContext('2d').getImageData(0, 0, source.width, source.height) : source;
    const { encodeJpeg: encodeWasm } = await loadPdfWasmTools();
    bytes = encodeWasm(pixels.data, source.width, source.height, {
      quality: Math.round(quality * 100),
      dpi,
    });
    usedWasm = true;
  } catch {
    const canvas = isCanvas ? source : document.createElement('canvas');
    try {
      if (!isCanvas) {
        canvas.width = source.width;
        canvas.height = source.height;
        canvas.getContext('2d').putImageData(source, 0, 0);
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, quality));
      if (blob?.type !== mime) throw new Error('Could not encode JPEG.');
      bytes = new Uint8Array(await blob.arrayBuffer());
    } finally {
      if (!isCanvas) canvas.width = 0;
    }
  }
  if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error('Could not encode JPEG.');
  return usedWasm ? new Blob([bytes], { type: mime }) : withDensity(bytes, dpi);
}
