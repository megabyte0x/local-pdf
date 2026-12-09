const DESCRIPTOR_LENGTH = 8;

function packInputs(inputs) {
  let total = 4;
  for (const input of inputs) total += 4 + input.byteLength;
  const packed = new Uint8Array(total);
  const view = new DataView(packed.buffer);
  view.setUint32(0, inputs.length, true);
  let offset = 4;
  for (const input of inputs) {
    view.setUint32(offset, input.byteLength, true);
    offset += 4;
    packed.set(input, offset);
    offset += input.byteLength;
  }
  return packed;
}

export function createPdfMergerFromExports(exports) {
  const {
    memory,
    pdf_merge_alloc: allocate,
    pdf_merge_dealloc: deallocate,
    pdf_merge_run: run,
  } = exports;
  if (!(memory instanceof WebAssembly.Memory) || !allocate || !deallocate || !run) {
    throw new Error('The local PDF merger is unavailable.');
  }

  return inputs => {
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new Error('At least one input PDF is required.');
    }
    const normalized = inputs.map(input => (input instanceof Uint8Array ? input : new Uint8Array(input)));
    const packed = packInputs(normalized);
    let inputPtr = 0;
    let descriptorPtr = 0;
    let outputPtr = 0;
    let outputLen = 0;
    try {
      inputPtr = allocate(packed.length);
      if (!inputPtr) throw new Error('WASM memory allocation failed.');
      descriptorPtr = allocate(DESCRIPTOR_LENGTH);
      if (!descriptorPtr) throw new Error('WASM memory allocation failed.');
      new Uint8Array(memory.buffer).set(packed, inputPtr);
      const status = run(inputPtr, packed.length, descriptorPtr);
      if (status === 2) {
        const error = new Error('This PDF variant is not supported by the Rust PDF merger.');
        error.code = 'UNSUPPORTED_PDF';
        error.status = 2;
        throw error;
      }
      if (status !== 0) throw new Error('PDF merge failed.');
      const descriptor = new DataView(memory.buffer, descriptorPtr, DESCRIPTOR_LENGTH);
      outputPtr = descriptor.getUint32(0, true);
      outputLen = descriptor.getUint32(4, true);
      if (!outputPtr && outputLen > 0) throw new Error('WASM output buffer pointer was null.');
      return new Uint8Array(memory.buffer, outputPtr, outputLen).slice();
    } finally {
      try {
        if (outputPtr) deallocate(outputPtr, outputLen);
      } finally {
        try {
          if (descriptorPtr) deallocate(descriptorPtr, DESCRIPTOR_LENGTH);
        } finally {
          if (inputPtr) deallocate(inputPtr, packed.length);
        }
      }
    }
  };
}
