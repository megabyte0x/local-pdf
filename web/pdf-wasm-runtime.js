import { createSizeAnalyzerFromExports } from './pdf-size-wasm-runtime.js';
import { createPdfMergerFromExports } from './pdf-merge-wasm-runtime.js';

const DESCRIPTOR_LENGTH = 8;

export function createPdfRotatorFromExports(exports) {
  const {
    memory,
    pdf_rotate_alloc: allocate,
    pdf_rotate_dealloc: deallocate,
    pdf_rotate_run: run,
  } = exports;
  if (!(memory instanceof WebAssembly.Memory) || !allocate || !deallocate || !run) {
    throw new Error('The local PDF rotator is unavailable.');
  }

  return (input, degrees) => {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (!Number.isInteger(degrees)) {
      const error = new Error('Rotation degrees must be an integer multiple of 90.');
      error.code = 'UNSUPPORTED_PDF';
      error.status = 2;
      throw error;
    }
    let inputPtr = 0;
    let descriptorPtr = 0;
    let outputPtr = 0;
    let outputLen = 0;
    try {
      inputPtr = allocate(bytes.length);
      if (!inputPtr) throw new Error('WASM memory allocation failed.');
      descriptorPtr = allocate(DESCRIPTOR_LENGTH);
      if (!descriptorPtr) throw new Error('WASM memory allocation failed.');
      new Uint8Array(memory.buffer).set(bytes, inputPtr);
      const status = run(inputPtr, bytes.length, degrees, descriptorPtr);
      if (status === 2) {
        const error = new Error('This PDF variant or rotation angle is not supported by the Rust PDF rotator.');
        error.code = 'UNSUPPORTED_PDF';
        error.status = 2;
        throw error;
      }
      if (status !== 0) throw new Error('PDF rotation failed.');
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
          if (inputPtr) deallocate(inputPtr, bytes.length);
        }
      }
    }
  };
}

export function createPdfToolsFromExports(exports) {
  return {
    analyzeSize: createSizeAnalyzerFromExports(exports),
    mergePdfs: createPdfMergerFromExports(exports),
    rotatePdf: createPdfRotatorFromExports(exports),
  };
}
