import { createSizeAnalyzerFromExports } from './pdf-size-wasm-runtime.js';
import { createPdfMergerFromExports } from './pdf-merge-wasm-runtime.js';

const DESCRIPTOR_LENGTH = 8;
const MD5_DIGEST_LENGTH = 16;
const utf8Encoder = new TextEncoder();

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

export function createJpegEncoderFromExports(exports) {
  const {
    memory,
    jpeg_encode_alloc: allocate,
    jpeg_encode_dealloc: deallocate,
    jpeg_encode_run: run,
  } = exports;
  if (!(memory instanceof WebAssembly.Memory) || !allocate || !deallocate || !run) {
    throw new Error('The local JPEG encoder is unavailable.');
  }

  return (rgba, width, height, { quality = 95, dpi = 0 } = {}) => {
    const bytes = rgba instanceof Uint8Array
      ? rgba
      : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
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
      const normalizedQuality = Math.min(100, Math.max(1, Math.round(quality)));
      const normalizedDpi = Number.isFinite(dpi) && dpi > 0 ? Math.min(65535, Math.round(dpi)) : 0;
      const status = run(inputPtr, bytes.length, width, height, normalizedQuality, normalizedDpi, descriptorPtr);
      if (status !== 0) throw new Error('JPEG encoding failed.');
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

  let total = 4;
  for (const { nameBytes, dataBytes } of normalized) {
    total += 1 + 4 + nameBytes.length + 4 + dataBytes.length;
  }
  const packed = new Uint8Array(total);
  const view = new DataView(packed.buffer);
  view.setUint32(0, normalized.length, true);
  let offset = 4;
  for (const { nameBytes, dataBytes, compression } of normalized) {
    packed[offset] = compression;
    offset += 1;
    view.setUint32(offset, nameBytes.length, true);
    offset += 4;
    packed.set(nameBytes, offset);
    offset += nameBytes.length;
    view.setUint32(offset, dataBytes.length, true);
    offset += 4;
    packed.set(dataBytes, offset);
    offset += dataBytes.length;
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
  if (!(memory instanceof WebAssembly.Memory) || !allocate || !deallocate || !run) {
    throw new Error('The local ZIP builder is unavailable.');
  }

  return entries => {
    const packed = packZipEntries(entries);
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
      if (status !== 0) throw new Error('ZIP archive creation failed.');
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

export function createMd5HasherFromExports(exports) {
  const {
    memory,
    md5_alloc: allocate,
    md5_dealloc: deallocate,
    md5_run: run,
  } = exports;
  if (!(memory instanceof WebAssembly.Memory) || !allocate || !deallocate || !run) {
    throw new Error('The local MD5 hasher is unavailable.');
  }

  return input => {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let inputPtr = 0;
    let resultPtr = 0;
    try {
      inputPtr = allocate(bytes.length);
      if (!inputPtr) throw new Error('WASM memory allocation failed.');
      resultPtr = allocate(MD5_DIGEST_LENGTH);
      if (!resultPtr) throw new Error('WASM memory allocation failed.');
      if (bytes.length > 0) {
        new Uint8Array(memory.buffer).set(bytes, inputPtr);
      }
      const status = run(inputPtr, bytes.length, resultPtr);
      if (status !== 0) throw new Error('MD5 hashing failed.');
      const digest = new Uint8Array(memory.buffer, resultPtr, MD5_DIGEST_LENGTH);
      let hex = '';
      for (let i = 0; i < MD5_DIGEST_LENGTH; i++) {
        hex += digest[i].toString(16).padStart(2, '0');
      }
      return hex;
    } finally {
      try {
        if (resultPtr) deallocate(resultPtr, MD5_DIGEST_LENGTH);
      } finally {
        if (inputPtr) deallocate(inputPtr, bytes.length);
      }
    }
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
  return tools;
}
