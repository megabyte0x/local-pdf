const RESULT_LENGTH = 48;
const redactionEncoder = new TextEncoder();

function encodeRedactionItems(items) {
  const encodedItems = items.map(item => redactionEncoder.encode(item));
  const inputLength = 4 + encodedItems.reduce((length, item) => length + 4 + item.length, 0);
  const input = new Uint8Array(inputLength);
  const view = new DataView(input.buffer);
  view.setUint32(0, items.length, true);
  let offset = 4;
  for (const item of encodedItems) {
    view.setUint32(offset, item.length, true);
    input.set(item, offset + 4);
    offset += 4 + item.length;
  }
  return input;
}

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

export function createRedactionAnalyzerFromExports(exports) {
  const {
    memory,
    redaction_analyzer_alloc: allocate,
    redaction_analyzer_dealloc: deallocate,
    redaction_analyzer_run: run,
  } = exports;
  if (!(memory instanceof WebAssembly.Memory) || !allocate || !deallocate || !run) {
    throw new Error('The local PDF redaction analyzer is unavailable.');
  }

  return items => {
    const bytes = encodeRedactionItems(items);
    const resultLength = 12 + items.length * 4;
    let input = 0;
    let result = 0;
    try {
      input = allocate(bytes.length);
      if (!input) throw new Error('WASM memory allocation failed.');
      result = allocate(resultLength);
      if (!result) throw new Error('WASM memory allocation failed.');
      new Uint8Array(memory.buffer).set(bytes, input);
      if (run(input, bytes.length, result) !== 0) {
        throw new Error('Redaction candidate analysis failed.');
      }
      const values = new DataView(memory.buffer, result, resultLength);
      const itemCount = values.getUint32(8, true);
      if (itemCount > items.length) throw new Error('Invalid redaction analyzer result.');
      const itemIndices = [];
      for (let index = 0; index < itemCount; index++) {
        const item = values.getUint32(12 + index * 4, true);
        if (item >= items.length) throw new Error('Invalid redaction analyzer result.');
        itemIndices.push(item);
      }
      return {
        matchCount: Number(values.getBigUint64(0, true)),
        itemIndices,
      };
    } finally {
      try {
        if (result) deallocate(result, resultLength);
      } finally {
        if (input) deallocate(input, bytes.length);
      }
    }
  };
}
