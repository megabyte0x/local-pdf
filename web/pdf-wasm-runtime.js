import { createSizeAnalyzerFromExports } from './pdf-size-wasm-runtime.js';
import { createPdfMergerFromExports } from './pdf-merge-wasm-runtime.js';

const U32_SIZE_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const WASM32_LENGTH_MAX_BYTES = 0xffff_ffff;
const OUTPUT_DESCRIPTOR_SIZE_BYTES = 2 * U32_SIZE_BYTES;
const MD5_DIGEST_SIZE_BYTES = 16;
const STATUS_OK = 0;
const STATUS_UNSUPPORTED = 2;
const utf8Encoder = new TextEncoder();

function allocateBytes(allocate, lengthBytes) {
    if (lengthBytes > WASM32_LENGTH_MAX_BYTES) {
        throw new RangeError('WASM memory allocation failed.');
    }
    const pointer = allocate(lengthBytes) >>> 0;
    if (pointer === 0) {
        throw new Error('WASM memory allocation failed.');
    }
    return pointer;
}

function withWasmBuffers({ memory, allocate, deallocate }, input, resultSizeBytes, useBuffers) {
    const inputLengthBytes = input.byteLength;
    const inputPtr = allocateBytes(allocate, inputLengthBytes);
    try {
        const resultPtr = allocateBytes(allocate, resultSizeBytes);
        try {
            // Allocating the result can grow memory and invalidate existing views.
            if (inputLengthBytes > 0) {
                new Uint8Array(memory.buffer, inputPtr, inputLengthBytes).set(input);
            }
            return useBuffers(inputPtr, inputLengthBytes, resultPtr);
        } finally {
            deallocate(resultPtr, resultSizeBytes);
        }
    } finally {
        deallocate(inputPtr, inputLengthBytes);
    }
}

function copyOwnedOutput(memory, descriptorPtr, deallocate) {
    // The Rust call may grow memory; read the descriptor from the current buffer.
    const buffer = memory.buffer;
    const descriptor = new DataView(buffer, descriptorPtr, OUTPUT_DESCRIPTOR_SIZE_BYTES);
    const outputPtr = descriptor.getUint32(0, true);
    const outputLengthBytes = descriptor.getUint32(U32_SIZE_BYTES, true);
    if (outputPtr === 0 && outputLengthBytes !== 0) {
        throw new Error('WASM output buffer pointer was null.');
    }
    // Construct the view before taking ownership so an invalid range is never freed.
    const output = new Uint8Array(buffer, outputPtr, outputLengthBytes);
    try {
        return output.slice();
    } finally {
        if (outputPtr !== 0) {
            deallocate(outputPtr, outputLengthBytes);
        }
    }
}

function unsupportedRotation(message) {
    const error = new Error(message);
    error.code = 'UNSUPPORTED_PDF';
    error.status = STATUS_UNSUPPORTED;
    return error;
}

export function createPdfRotatorFromExports(exports) {
    const {
        memory,
        pdf_rotate_alloc: allocate,
        pdf_rotate_dealloc: deallocate,
        pdf_rotate_run: run,
    } = exports;
    if (!(memory instanceof WebAssembly.Memory) ||
        typeof allocate !== 'function' ||
        typeof deallocate !== 'function' ||
        typeof run !== 'function') {
        throw new Error('The local PDF rotator is unavailable.');
    }

    const buffers = { memory, allocate, deallocate };
    return (input, degrees) => {
        const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
        if (!Number.isInteger(degrees)) {
            throw unsupportedRotation('Rotation degrees must be an integer multiple of 90.');
        }
        return withWasmBuffers(buffers, bytes, OUTPUT_DESCRIPTOR_SIZE_BYTES, (
            inputPtr, inputLengthBytes, descriptorPtr,
        ) => {
            const status = run(inputPtr, inputLengthBytes, degrees, descriptorPtr);
            if (status === STATUS_UNSUPPORTED) {
                throw unsupportedRotation(
                    'This PDF variant or rotation angle is not supported by the Rust PDF rotator.',
                );
            }
            if (status !== STATUS_OK) {
                throw new Error('PDF rotation failed.');
            }
            return copyOwnedOutput(memory, descriptorPtr, deallocate);
        });
    };
}

export function createJpegEncoderFromExports(exports) {
    const {
        memory,
        jpeg_encode_alloc: allocate,
        jpeg_encode_dealloc: deallocate,
        jpeg_encode_run: run,
    } = exports;
    if (!(memory instanceof WebAssembly.Memory) ||
        typeof allocate !== 'function' ||
        typeof deallocate !== 'function' ||
        typeof run !== 'function') {
        throw new Error('The local JPEG encoder is unavailable.');
    }

    const buffers = { memory, allocate, deallocate };
    return (rgba, width, height, { quality = 95, dpi = 0 } = {}) => {
        const bytes = rgba instanceof Uint8Array
            ? rgba
            : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
        const qualityPercent = Math.min(100, Math.max(1, Math.round(quality)));
        const densityDpi = Number.isFinite(dpi) && dpi > 0
            ? Math.min(0xffff, Math.round(dpi))
            : 0;
        return withWasmBuffers(buffers, bytes, OUTPUT_DESCRIPTOR_SIZE_BYTES, (
            inputPtr, inputLengthBytes, descriptorPtr,
        ) => {
            const status = run(
                inputPtr, inputLengthBytes, width, height, qualityPercent, densityDpi,
                descriptorPtr,
            );
            if (status !== STATUS_OK) {
                throw new Error('JPEG encoding failed.');
            }
            return copyOwnedOutput(memory, descriptorPtr, deallocate);
        });
    };
}

function packZipEntries(entries) {
    const normalized = entries.map(entry => {
        const nameBytes = utf8Encoder.encode(entry.name);
        let dataBytes;
        if (typeof entry.data === 'string') {
            dataBytes = utf8Encoder.encode(entry.data);
        } else if (entry.data instanceof Uint8Array) {
            dataBytes = entry.data;
        } else {
            dataBytes = new Uint8Array(entry.data);
        }
        const compression = entry.compression === undefined ? 6 : entry.compression;
        return { nameBytes, dataBytes, compression };
    });

    const compressionSizeBytes = 1;
    const entryHeaderSizeBytes = compressionSizeBytes + 2 * U32_SIZE_BYTES;
    let packedLengthBytes = U32_SIZE_BYTES;
    for (const { nameBytes, dataBytes } of normalized) {
        packedLengthBytes += entryHeaderSizeBytes + nameBytes.byteLength + dataBytes.byteLength;
        if (packedLengthBytes > WASM32_LENGTH_MAX_BYTES) {
            throw new RangeError('WASM memory allocation failed.');
        }
    }
    const packed = new Uint8Array(packedLengthBytes);
    const view = new DataView(packed.buffer);
    view.setUint32(0, normalized.length, true);
    let offsetBytes = U32_SIZE_BYTES;
    for (const { nameBytes, dataBytes, compression } of normalized) {
        packed[offsetBytes] = compression;
        offsetBytes += compressionSizeBytes;
        view.setUint32(offsetBytes, nameBytes.byteLength, true);
        offsetBytes += U32_SIZE_BYTES;
        packed.set(nameBytes, offsetBytes);
        offsetBytes += nameBytes.byteLength;
        view.setUint32(offsetBytes, dataBytes.byteLength, true);
        offsetBytes += U32_SIZE_BYTES;
        packed.set(dataBytes, offsetBytes);
        offsetBytes += dataBytes.byteLength;
    }
    if (offsetBytes !== packedLengthBytes) {
        throw new Error('Packed ZIP length does not match the entry lengths.');
    }
    return packed;
}

export function createZipBuilderFromExports(exports) {
    const {
        memory,
        zip_build_alloc: allocate,
        zip_build_dealloc: deallocate,
        zip_build_run: run,
    } = exports;
    if (!(memory instanceof WebAssembly.Memory) ||
        typeof allocate !== 'function' ||
        typeof deallocate !== 'function' ||
        typeof run !== 'function') {
        throw new Error('The local ZIP builder is unavailable.');
    }

    const buffers = { memory, allocate, deallocate };
    return entries => {
        const packed = packZipEntries(entries);
        return withWasmBuffers(buffers, packed, OUTPUT_DESCRIPTOR_SIZE_BYTES, (
            inputPtr, inputLengthBytes, descriptorPtr,
        ) => {
            const status = run(inputPtr, inputLengthBytes, descriptorPtr);
            if (status !== STATUS_OK) {
                throw new Error('ZIP archive creation failed.');
            }
            return copyOwnedOutput(memory, descriptorPtr, deallocate);
        });
    };
}

export function createMd5HasherFromExports(exports) {
    const {
        memory,
        md5_alloc: allocate,
        md5_dealloc: deallocate,
        md5_run: run,
    } = exports;
    if (!(memory instanceof WebAssembly.Memory) ||
        typeof allocate !== 'function' ||
        typeof deallocate !== 'function' ||
        typeof run !== 'function') {
        throw new Error('The local MD5 hasher is unavailable.');
    }

    const buffers = { memory, allocate, deallocate };
    return input => {
        const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
        return withWasmBuffers(buffers, bytes, MD5_DIGEST_SIZE_BYTES, (
            inputPtr, inputLengthBytes, resultPtr,
        ) => {
            const status = run(inputPtr, inputLengthBytes, resultPtr);
            if (status !== STATUS_OK) {
                throw new Error('MD5 hashing failed.');
            }
            const digest = new Uint8Array(memory.buffer, resultPtr, MD5_DIGEST_SIZE_BYTES);
            let hex = '';
            for (const byte of digest) {
                hex += byte.toString(16).padStart(2, '0');
            }
            return hex;
        });
    };
}

export function createPdfToolsFromExports(exports) {
    const tools = {
        analyzeSize: createSizeAnalyzerFromExports(exports),
        mergePdfs: createPdfMergerFromExports(exports),
        rotatePdf: createPdfRotatorFromExports(exports),
    };
    if (exports.jpeg_encode_run) {
        tools.encodeJpeg = createJpegEncoderFromExports(exports);
    }
    if (exports.zip_build_run) {
        tools.buildZip = createZipBuilderFromExports(exports);
    }
    if (exports.md5_run) {
        tools.md5Hex = createMd5HasherFromExports(exports);
    }
    if (exports.pptx_build_run) {
        tools.createPresentation = count => createPresentation(exports, count);
    }
    return tools;
}

function buildPptx(exports, input) {
    const { memory, zip_build_alloc: allocate, zip_build_dealloc: deallocate } = exports;
    return withWasmBuffers({ memory, allocate, deallocate }, input, OUTPUT_DESCRIPTOR_SIZE_BYTES,
        (pointer, length, descriptor) => {
            const status = exports.pptx_build_run(pointer, length, descriptor);
            if (status !== STATUS_OK) throw new Error('Unsupported or oversized presentation.');
            return copyOwnedOutput(memory, descriptor, deallocate);
        });
}

const deckBytesMax = 64 << 20;
const objectHeaderBytes = 5 * Float64Array.BYTES_PER_ELEMENT + U32_SIZE_BYTES;

// Each slide starts with its object count. The five little-endian doubles
// are inches (x, y, width, height) and font points (zero for JPEG).
function createPresentation(exports, pageCount) {
    if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 512) {
        throw new RangeError('Expected 1–512 slides.');
    }
    const slides = new Array(pageCount);
    let slideCount = 0;
    let bytes = (pageCount + 1) * U32_SIZE_BYTES;
    let objectsLeft = 32768;
    let textLeft = 2 << 20;
    function append(rect, font, data) {
        if (slideCount === 0 || ![rect.x, rect.y, rect.w, rect.h].every(v => Number.isFinite(v) && Math.abs(v) <= 100) ||
            rect.w < 0.00001 || rect.h < 0.00001 || !data.length ||
            objectsLeft < 1 || bytes + objectHeaderBytes + data.length > deckBytesMax) {
            throw new RangeError('Invalid placement or presentation too large.');
        }
        bytes += objectHeaderBytes + data.length;
        objectsLeft--;
        slides[slideCount - 1].push({ fields: [rect.x, rect.y, rect.w, rect.h, font], data });
    }
    return {
        addSlide() {
            if (slideCount >= pageCount) throw new RangeError('Too many slides.');
            slides[slideCount++] = [];
        },
        addText(text, rect, font) {
            if (!Number.isFinite(font) || font < 4 || font > 4000 ||
                typeof text !== 'string' || text.length > Math.min(32767, textLeft) ||
                /[\uD800-\uDFFF]/u.test(text)) throw new RangeError('Invalid slide text.');
            const data = utf8Encoder.encode(text);
            if (data.length > Math.min(32767, textLeft)) throw new RangeError('Too much slide text.');
            append(rect, font, data);
            textLeft -= data.length;
        },
        addImage(jpeg, rect) {
            if (!(jpeg instanceof Uint8Array) || jpeg.length > 12 << 20) {
                throw new RangeError('Invalid slide image.');
            }
            append(rect, 0, jpeg);
        },
        write() {
            if (slideCount !== pageCount) throw new Error('Incomplete presentation.');
            return buildPptx(exports, packPresentation(slides, bytes));
        },
    };
}

function packPresentation(slides, bytes) {
    const packed = new Uint8Array(bytes);
    const view = new DataView(packed.buffer);
    let offset = 0;
    function writeCount(count) {
        view.setUint32(offset, count, true);
        offset += U32_SIZE_BYTES;
    }
    writeCount(slides.length);
    for (const slide of slides) {
        writeCount(slide.length);
        for (const { fields, data } of slide) {
            for (const value of fields) {
                view.setFloat64(offset, value, true);
                offset += Float64Array.BYTES_PER_ELEMENT;
            }
            writeCount(data.length);
            packed.set(data, offset);
            offset += data.length;
        }
    }
    if (offset !== bytes) throw new Error('Presentation size mismatch.');
    return packed;
}
