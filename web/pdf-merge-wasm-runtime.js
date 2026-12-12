const U32_SIZE_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const WASM32_LENGTH_MAX_BYTES = 0xffff_ffff;
const OUTPUT_DESCRIPTOR_SIZE_BYTES = 2 * U32_SIZE_BYTES;
const STATUS_OK = 0;
const STATUS_UNSUPPORTED = 2;

function packInputs(inputs) {
    let packedLengthBytes = U32_SIZE_BYTES;
    for (const input of inputs) {
        packedLengthBytes += U32_SIZE_BYTES + input.byteLength;
        if (packedLengthBytes > WASM32_LENGTH_MAX_BYTES) {
            throw new RangeError('WASM memory allocation failed.');
        }
    }
    const packed = new Uint8Array(packedLengthBytes);
    const view = new DataView(packed.buffer);
    view.setUint32(0, inputs.length, true);
    let offsetBytes = U32_SIZE_BYTES;
    for (const input of inputs) {
        view.setUint32(offsetBytes, input.byteLength, true);
        offsetBytes += U32_SIZE_BYTES;
        packed.set(input, offsetBytes);
        offsetBytes += input.byteLength;
    }
    if (offsetBytes !== packedLengthBytes) {
        throw new Error('Packed PDF length does not match the input lengths.');
    }
    return packed;
}

function copyMergeOutput(memory, descriptorPtr, deallocate) {
    const buffer = memory.buffer;
    const descriptor = new DataView(buffer, descriptorPtr, OUTPUT_DESCRIPTOR_SIZE_BYTES);
    const outputPtr = descriptor.getUint32(0, true);
    const outputLengthBytes = descriptor.getUint32(U32_SIZE_BYTES, true);
    if (outputPtr === 0 && outputLengthBytes !== 0) {
        throw new Error('WASM output buffer pointer was null.');
    }
    const output = new Uint8Array(buffer, outputPtr, outputLengthBytes);
    try {
        return output.slice();
    } finally {
        if (outputPtr !== 0) {
            deallocate(outputPtr, outputLengthBytes);
        }
    }
}

function mergePackedInputs({ memory, allocate, deallocate, run }, packed) {
    const inputLengthBytes = packed.byteLength;
    const inputPtr = allocate(inputLengthBytes) >>> 0;
    if (inputPtr === 0) {
        throw new Error('WASM memory allocation failed.');
    }
    try {
        const descriptorPtr = allocate(OUTPUT_DESCRIPTOR_SIZE_BYTES) >>> 0;
        if (descriptorPtr === 0) {
            throw new Error('WASM memory allocation failed.');
        }
        try {
            new Uint8Array(memory.buffer, inputPtr, inputLengthBytes).set(packed);
            const status = run(inputPtr, inputLengthBytes, descriptorPtr);
            if (status === STATUS_UNSUPPORTED) {
                const error = new Error(
                    'This PDF variant is not supported by the Rust PDF merger.',
                );
                error.code = 'UNSUPPORTED_PDF';
                error.status = STATUS_UNSUPPORTED;
                throw error;
            }
            if (status !== STATUS_OK) {
                throw new Error('PDF merge failed.');
            }
            return copyMergeOutput(memory, descriptorPtr, deallocate);
        } finally {
            deallocate(descriptorPtr, OUTPUT_DESCRIPTOR_SIZE_BYTES);
        }
    } finally {
        deallocate(inputPtr, inputLengthBytes);
    }
}

export function createPdfMergerFromExports(exports) {
    const {
        memory,
        pdf_merge_alloc: allocate,
        pdf_merge_dealloc: deallocate,
        pdf_merge_run: run,
    } = exports;
    if (!(memory instanceof WebAssembly.Memory) ||
        typeof allocate !== 'function' ||
        typeof deallocate !== 'function' ||
        typeof run !== 'function') {
        throw new Error('The local PDF merger is unavailable.');
    }

    const engine = { memory, allocate, deallocate, run };
    return inputs => {
        if (!Array.isArray(inputs) || inputs.length === 0) {
            throw new Error('At least one input PDF is required.');
        }
        const inputBytes = inputs.map(input => (
            input instanceof Uint8Array ? input : new Uint8Array(input)
        ));
        return mergePackedInputs(engine, packInputs(inputBytes));
    };
}
