const RESULT_LENGTH = 8;
const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;

function validateRotations(values) {
  if (
    values == null ||
    !Number.isSafeInteger(values.length) ||
    values.length < 0 ||
    typeof values.forEach !== 'function'
  ) {
    throw new TypeError('Page rotations must be an array of integers.');
  }
  for (const value of values) {
    if (!Number.isInteger(value) || value < I32_MIN || value > I32_MAX) {
      throw new RangeError('Page rotations must be integers in range.');
    }
    if (value % 90 !== 0) {
      throw new RangeError('Only rotations in multiples of 90 degrees are supported.');
    }
  }
}

export function createPdfPageOperationsFromExports(exports) {
  const {
    memory,
    page_ops_alloc: allocate,
    page_ops_dealloc: deallocate,
    page_ops_rotate_run: rotate,
  } = exports;
  if (
    !(memory instanceof WebAssembly.Memory) ||
    !allocate ||
    !deallocate ||
    !rotate
  ) {
    throw new Error('The local PDF page operations are unavailable.');
  }

  function rotatePages(bytes, rotations) {
    validateRotations(rotations);

    let inputPointer = 0;
    let valuesPointer = 0;
    let resultPointer = 0;
    let outputPointer = 0;
    let outputLength = 0;
    const valueLength = rotations.length * 4;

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
        rotations.forEach((value, index) => {
          view.setInt32(valuesPointer + index * 4, value, true);
        });
      }

      const status = rotate(
        inputPointer,
        bytes.length,
        valuesPointer,
        rotations.length,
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

  return { rotatePages };
}
