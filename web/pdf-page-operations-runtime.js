const RESULT_LENGTH = 8;
const U32_MAX = 0xffffffff;
const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;

function validateValues(values, minimum, maximum, name) {
  if (
    values == null ||
    !Number.isSafeInteger(values.length) ||
    values.length < 0 ||
    typeof values.forEach !== 'function'
  ) {
    throw new TypeError(`${name} must be an array of integers.`);
  }
  for (const value of values) {
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      throw new RangeError(`${name} values must be integers in range.`);
    }
  }
}

export function createPdfPageOperationsFromExports(exports) {
  const {
    memory,
    page_ops_alloc: allocate,
    page_ops_dealloc: deallocate,
    page_ops_split_run: split,
    page_ops_rotate_run: rotate,
  } = exports;
  if (
    !(memory instanceof WebAssembly.Memory) ||
    !allocate ||
    !deallocate ||
    !split ||
    !rotate
  ) {
    throw new Error('The local PDF page operations are unavailable.');
  }

  function run(operation, bytes, values, signed) {
    validateValues(
      values,
      signed ? I32_MIN : 0,
      signed ? I32_MAX : U32_MAX,
      signed ? 'Page rotations' : 'Page indices'
    );

    let inputPointer = 0;
    let valuesPointer = 0;
    let resultPointer = 0;
    let outputPointer = 0;
    let outputLength = 0;
    const valueLength = values.length * 4;

    try {
      inputPointer = allocate(bytes.length);
      if (!inputPointer) throw new Error('WASM memory allocation failed.');
      if (valueLength > 0) {
        valuesPointer = allocate(valueLength);
        if (!valuesPointer) throw new Error('WASM memory allocation failed.');
      }
      resultPointer = allocate(RESULT_LENGTH);
      if (!resultPointer) throw new Error('WASM memory allocation failed.');

      new Uint8Array(memory.buffer).set(bytes, inputPointer);
      if (valueLength > 0) {
        const view = new DataView(memory.buffer);
        values.forEach((value, index) => {
          if (signed) view.setInt32(valuesPointer + index * 4, value, true);
          else view.setUint32(valuesPointer + index * 4, value, true);
        });
      }

      const status = operation(
        inputPointer,
        bytes.length,
        valuesPointer,
        values.length,
        resultPointer
      );
      if (status !== 0) throw new Error(`PDF operation failed (status ${status}).`);

      const result = new DataView(memory.buffer, resultPointer, RESULT_LENGTH);
      outputPointer = result.getUint32(0, true);
      outputLength = result.getUint32(4, true);
      if (!outputPointer || !outputLength) {
        throw new Error('PDF operation returned an empty result.');
      }
      return new Uint8Array(memory.buffer, outputPointer, outputLength).slice();
    } finally {
      try {
        if (outputPointer && outputLength) deallocate(outputPointer, outputLength);
      } finally {
        try {
          if (resultPointer) deallocate(resultPointer, RESULT_LENGTH);
        } finally {
          try {
            if (valuesPointer) deallocate(valuesPointer, valueLength);
          } finally {
            if (inputPointer) deallocate(inputPointer, bytes.length);
          }
        }
      }
    }
  }

  return {
    splitPages: (bytes, pageIndices) => run(split, bytes, pageIndices, false),
    rotatePages: (bytes, rotations) => run(rotate, bytes, rotations, true),
  };
}
