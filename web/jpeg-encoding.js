import { loadPdfWasmTools } from './pdf-wasm-loader.js';

const JPEG_MIME = 'image/jpeg';
const MARKER_PREFIX = 0xff;
const START_OF_IMAGE = 0xd8;
const END_OF_IMAGE = 0xd9;
const START_OF_SCAN = 0xda;
const APP0 = 0xe0;
const MARKER_SIZE_BYTES = 2;
const SEGMENT_LENGTH_FIELD_SIZE_BYTES = 2;
const JFIF_LENGTH_FIELD_VALUE_BYTES = 16;
const JFIF_DENSITY_OFFSET_BYTES = 11;
const JFIF_ID = [74, 70, 73, 70, 0];
const DENSITY_MAX_DPI = 0xffff;

function findJfifSegment(bytes) {
    const headerSizeBytes = MARKER_SIZE_BYTES + SEGMENT_LENGTH_FIELD_SIZE_BYTES;
    for (let offsetBytes = MARKER_SIZE_BYTES; offsetBytes + headerSizeBytes <= bytes.byteLength;) {
        if (bytes[offsetBytes] !== MARKER_PREFIX) {
            break;
        }
        const marker = bytes[offsetBytes + 1];
        if (marker === MARKER_PREFIX) {
            offsetBytes++;
            continue;
        }
        if (marker === START_OF_SCAN || marker === END_OF_IMAGE) {
            break;
        }
        const segmentLengthBytes = bytes[offsetBytes + 2] * 256 + bytes[offsetBytes + 3];
        const segmentEndBytes = offsetBytes + MARKER_SIZE_BYTES + segmentLengthBytes;
        if (segmentLengthBytes < SEGMENT_LENGTH_FIELD_SIZE_BYTES ||
            segmentEndBytes > bytes.byteLength) {
            break;
        }
        if (marker === APP0 && segmentLengthBytes >= JFIF_LENGTH_FIELD_VALUE_BYTES &&
            JFIF_ID.every((byte, index) => bytes[offsetBytes + headerSizeBytes + index] === byte)) {
            return offsetBytes;
        }
        offsetBytes = segmentEndBytes;
    }
    return null;
}

function checkJpegHeader(bytes) {
    if (bytes[0] !== MARKER_PREFIX || bytes[1] !== START_OF_IMAGE) {
        throw new Error('Could not encode JPEG.');
    }
}

function withDensity(bytes, dpi) {
    if (!Number.isFinite(dpi) || dpi <= 0) {
        return new Blob([bytes], { type: JPEG_MIME });
    }
    const densityDpi = Math.min(DENSITY_MAX_DPI, Math.max(1, Math.round(dpi)));
    const densityHi = densityDpi >> 8;
    const densityLo = densityDpi & 0xff;
    const pixelsPerInch = [1, densityHi, densityLo, densityHi, densityLo];
    const jfifOffsetBytes = findJfifSegment(bytes);
    if (jfifOffsetBytes !== null) {
        bytes.set(pixelsPerInch, jfifOffsetBytes + JFIF_DENSITY_OFFSET_BYTES);
        return new Blob([bytes], { type: JPEG_MIME });
    }
    const jfif = new Uint8Array([
        MARKER_PREFIX, APP0, 0, JFIF_LENGTH_FIELD_VALUE_BYTES, ...JFIF_ID, 1, 1,
        ...pixelsPerInch, 0, 0,
    ]);
    return new Blob([
        bytes.subarray(0, MARKER_SIZE_BYTES), jfif, bytes.subarray(MARKER_SIZE_BYTES),
    ], { type: JPEG_MIME });
}

async function encodeWithCanvas(source, isCanvas, quality) {
    const canvas = isCanvas ? source : document.createElement('canvas');
    try {
        if (!isCanvas) {
            canvas.width = source.width;
            canvas.height = source.height;
            canvas.getContext('2d').putImageData(source, 0, 0);
        }
        const blob = await new Promise(resolve => canvas.toBlob(resolve, JPEG_MIME, quality));
        if (blob?.type !== JPEG_MIME) {
            throw new Error('Could not encode JPEG.');
        }
        return new Uint8Array(await blob.arrayBuffer());
    } finally {
        if (!isCanvas) {
            canvas.width = 0;
        }
    }
}

export async function encodeJpeg(source, { quality = .95, dpi } = {}) {
    if (!source.width || !source.height) {
        throw new Error('Could not encode JPEG.');
    }
    const isCanvas = typeof source.getContext === 'function';
    let bytes;
    try {
        const pixels = isCanvas
            ? source.getContext('2d').getImageData(0, 0, source.width, source.height)
            : source;
        const { encodeJpeg: encodeWasm } = await loadPdfWasmTools();
        bytes = encodeWasm(pixels.data, source.width, source.height, {
            quality: Math.round(quality * 100),
            dpi,
        });
    } catch {
        const canvasBytes = await encodeWithCanvas(source, isCanvas, quality);
        checkJpegHeader(canvasBytes);
        return withDensity(canvasBytes, dpi);
    }
    checkJpegHeader(bytes);
    return new Blob([bytes], { type: JPEG_MIME });
}
