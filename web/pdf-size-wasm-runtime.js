const RESULT_LENGTH = 48;

export function createSizeAnalyzerFromExports(exports) {
  const { memory, size_analyzer_alloc: allocate, size_analyzer_dealloc: deallocate, size_analyzer_run: run } = exports;
  if (!(memory instanceof WebAssembly.Memory) || !allocate || !deallocate || !run) {
    throw new Error('The local PDF size analyzer is unavailable.');
  }

  return bytes => {
    let input = 0;
    let result = 0;
    try {
      input = allocate(bytes.length);
      if (!input) throw new Error('WASM memory allocation failed.');
      result = allocate(RESULT_LENGTH);
      if (!result) throw new Error('WASM memory allocation failed.');
      new Uint8Array(memory.buffer).set(bytes, input);
      const status = run(input, bytes.length, result);
      if (status === 2) throw new Error('This PDF variant is not supported by the Rust size analyzer.');
      if (status !== 0) throw new Error('PDF parsing failed.');
      const values = new DataView(memory.buffer, result, RESULT_LENGTH);
      return {
        pages: Number(values.getBigUint64(0, true)),
        images: Number(values.getBigUint64(8, true)),
        fonts: Number(values.getBigUint64(16, true)),
        pageContent: Number(values.getBigUint64(24, true)),
        metadata: Number(values.getBigUint64(32, true)),
        otherStreams: Number(values.getBigUint64(40, true)),
      };
    } finally {
      try {
        if (result) deallocate(result, RESULT_LENGTH);
      } finally {
        if (input) deallocate(input, bytes.length);
      }
    }
  };
}
