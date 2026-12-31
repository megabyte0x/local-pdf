import { createSizeAnalyzerFromExports } from './pdf-size-wasm-runtime.js';
import { createPdfMergerFromExports } from './pdf-merge-wasm-runtime.js';

const U32_SIZE_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const WASM32_LENGTH_MAX_BYTES = 0xffff_ffff;
const OUTPUT_DESCRIPTOR_SIZE_BYTES = 2 * U32_SIZE_BYTES;
const MD5_DIGEST_SIZE_BYTES = 16;
const STATUS_OK = 0;
const STATUS_UNSUPPORTED = 2;
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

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
    if (PACKED_OPERATIONS.every(name => exports[name])) {
        Object.assign(tools, createPageTools(exports), createDrawingTools(exports));
    }
    return tools;
}

const PACKED_OPERATIONS = [
    'pages_merge_run', 'pages_extract_run', 'pages_split_size_run', 'pages_flip_run', 'pages_rotate_run',
    'pages_annexure_run', 'pages_count_run', 'pages_text_run',
    'image_page_run', 'webp_encode_run', 'text_pages_run',
];

function packedOperationError(name, status) {
    const error = new Error(`The local PDF engine could not run ${name}.`);
    error.status = status;
    if (status === STATUS_UNSUPPORTED) error.code = 'UNSUPPORTED_PDF';
    return error;
}

// Joins the parts of one request: numbers become little-endian u32, byte arrays are copied.
function packParts(parts) {
    let lengthBytes = 0;
    for (const part of parts) {
        lengthBytes += typeof part === 'number' ? U32_SIZE_BYTES : part.byteLength;
    }
    if (lengthBytes > WASM32_LENGTH_MAX_BYTES) {
        throw new RangeError('WASM memory allocation failed.');
    }
    const packed = new Uint8Array(lengthBytes);
    const view = new DataView(packed.buffer);
    let offsetBytes = 0;
    for (const part of parts) {
        if (typeof part === 'number') {
            view.setUint32(offsetBytes, part, true);
            offsetBytes += U32_SIZE_BYTES;
        } else {
            packed.set(part, offsetBytes);
            offsetBytes += part.byteLength;
        }
    }
    return packed;
}

function runPacked(exports, name, parts) {
    const { memory, zip_build_alloc: allocate, zip_build_dealloc: deallocate } = exports;
    return withWasmBuffers(
        { memory, allocate, deallocate }, packParts(parts), OUTPUT_DESCRIPTOR_SIZE_BYTES,
        (pointer, length, descriptor) => {
            const status = exports[name](pointer, length, descriptor);
            if (status !== STATUS_OK) throw packedOperationError(name, status);
            return copyOwnedOutput(memory, descriptor, deallocate);
        },
    );
}

// Reads `[header fields] u32 length, bytes` records until the buffer ends.
function readParts(packed, headerFields) {
    const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
    const records = [];
    let offsetBytes = 0;
    while (offsetBytes < packed.byteLength) {
        const header = [];
        for (let field = 0; field <= headerFields; field++) {
            header.push(view.getUint32(offsetBytes, true));
            offsetBytes += U32_SIZE_BYTES;
        }
        const lengthBytes = header.pop();
        if (offsetBytes + lengthBytes > packed.byteLength) {
            throw new Error('The local PDF engine returned a truncated result.');
        }
        records.push({ header, data: packed.slice(offsetBytes, offsetBytes + lengthBytes) });
        offsetBytes += lengthBytes;
    }
    return records;
}

function asBytes(input) {
    return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function rgbaBytes({ data }) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function createPageTools(exports) {
    return {
        pageCount(input) {
            const count = runPacked(exports, 'pages_count_run', [asBytes(input)]);
            return new DataView(count.buffer).getUint32(0, true);
        },
        // The selectable text of each page. Refuses right-to-left text and unmapped fonts.
        readText(input) {
            const pages = readParts(runPacked(exports, 'pages_text_run', [asBytes(input)]), 0);
            return pages.map(page => utf8Decoder.decode(page.data)
                .replace(/[\uFB00-\uFB06]/g, ligature => ligature.normalize('NFKC')).trim());
        },
        // Joins whole files with their bookmarks, links, forms, attachments, layers and tags.
        mergeFiles(inputs, { retainPageLabels = false } = {}) {
            if (inputs.length === 0) throw new Error('At least one input PDF is required.');
            const files = inputs.map(asBytes).flatMap(bytes => [bytes.byteLength, bytes]);
            const parts = [retainPageLabels ? 1 : 0, inputs.length, ...files];
            return runPacked(exports, 'pages_merge_run', parts);
        },
        // One new PDF per group of zero-based page indices, with the title, author and tags of the
        // source. keepDocument refuses a source whose copies would lose something, such as forms.
        extractPages(input, groups, { keepDocument = false } = {}) {
            const selections = groups.flatMap(group => [group.length, ...group]);
            const parts = [keepDocument ? 1 : 0, groups.length, ...selections, asBytes(input)];
            return readParts(runPacked(exports, 'pages_extract_run', parts), 0)
                .map(record => record.data);
        },
        // Consecutive parts of at most limitBytes; `end` is the exclusive last page index.
        splitBySize(input, limitBytes) {
            const parts = [limitBytes, asBytes(input)];
            return readParts(runPacked(exports, 'pages_split_size_run', parts), 1)
                .map(record => ({ end: record.header[0], data: record.data }));
        },
        flipPages(input, vertical) {
            return runPacked(exports, 'pages_flip_run', [vertical ? 1 : 0, asBytes(input)]);
        },
        // One clockwise turn in degrees per page.
        rotatePages(input, turns) {
            const parts = [turns.length, ...turns.map(turn => turn >>> 0), asBytes(input)];
            return runPacked(exports, 'pages_rotate_run', parts);
        },
        labelAnnexure(input, number) {
            return runPacked(exports, 'pages_annexure_run', [number, asBytes(input)]);
        },
    };
}

const TEXT_STYLES = { body: 0, handwriting: 1, handwritingBlue: 2 };

function createDrawingTools(exports) {
    return {
        // A one-page PDF showing the canvas pixels edge to edge.
        imagePage(pixels, widthPt, heightPt) {
            const size = new Uint8Array(2 * Float64Array.BYTES_PER_ELEMENT);
            const view = new DataView(size.buffer);
            view.setFloat64(0, widthPt, true);
            view.setFloat64(Float64Array.BYTES_PER_ELEMENT, heightPt, true);
            const parts = [pixels.width, pixels.height, size, rgbaBytes(pixels)];
            return runPacked(exports, 'image_page_run', parts);
        },
        encodeWebp(pixels, quality) {
            const parts = [pixels.width, pixels.height, quality, rgbaBytes(pixels)];
            return runPacked(exports, 'webp_encode_run', parts);
        },
        textPages(fontBytes, title, text, style) {
            if (!(style in TEXT_STYLES)) throw new RangeError('Unknown text style.');
            const font = asBytes(fontBytes);
            const titleBytes = utf8Encoder.encode(title);
            const textBytes = utf8Encoder.encode(text);
            return runPacked(exports, 'text_pages_run', [
                U32_SIZE_BYTES, TEXT_STYLES[style], font.byteLength, font,
                titleBytes.byteLength, titleBytes, textBytes.byteLength, textBytes,
            ]);
        },
    };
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
