const U64_SIZE_BYTES = 8;
const RESULT_SIZE_BYTES = 6 * U64_SIZE_BYTES;
const WASM32_LENGTH_MAX_BYTES = 0xffff_ffff;
const STATUS_OK = 0;
const STATUS_UNSUPPORTED = 2;

function readSizeResult(memory, resultPtr) {
    const result = new DataView(memory.buffer, resultPtr, RESULT_SIZE_BYTES);
    return {
        pages: Number(result.getBigUint64(0, true)),
        images: Number(result.getBigUint64(1 * U64_SIZE_BYTES, true)),
        fonts: Number(result.getBigUint64(2 * U64_SIZE_BYTES, true)),
        pageContent: Number(result.getBigUint64(3 * U64_SIZE_BYTES, true)),
        metadata: Number(result.getBigUint64(4 * U64_SIZE_BYTES, true)),
        otherStreams: Number(result.getBigUint64(5 * U64_SIZE_BYTES, true)),
    };
}

export function createSizeAnalyzerFromExports(exports) {
    const {
        memory,
        size_analyzer_alloc: allocate,
        size_analyzer_dealloc: deallocate,
        size_analyzer_run: run,
    } = exports;
    if (!(memory instanceof WebAssembly.Memory) ||
        typeof allocate !== 'function' ||
        typeof deallocate !== 'function' ||
        typeof run !== 'function') {
        throw new Error('The local PDF size analyzer is unavailable.');
    }

    return bytes => {
        const inputLengthBytes = bytes.length;
        if (inputLengthBytes > WASM32_LENGTH_MAX_BYTES) {
            throw new RangeError('WASM memory allocation failed.');
        }
        const inputPtr = allocate(inputLengthBytes) >>> 0;
        if (inputPtr === 0) {
            throw new Error('WASM memory allocation failed.');
        }
        try {
            const resultPtr = allocate(RESULT_SIZE_BYTES) >>> 0;
            if (resultPtr === 0) {
                throw new Error('WASM memory allocation failed.');
            }
            try {
                new Uint8Array(memory.buffer, inputPtr, inputLengthBytes).set(bytes);
                const status = run(inputPtr, inputLengthBytes, resultPtr);
                if (status === STATUS_UNSUPPORTED) {
                    throw new Error(
                        'This PDF variant is not supported by the Rust size analyzer.',
                    );
                }
                if (status !== STATUS_OK) {
                    throw new Error('PDF parsing failed.');
                }
                return readSizeResult(memory, resultPtr);
            } finally {
                deallocate(resultPtr, RESULT_SIZE_BYTES);
            }
        } finally {
            deallocate(inputPtr, inputLengthBytes);
        }
    };
}
