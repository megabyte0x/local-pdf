import { createPdfToolsFromExports } from './pdf-wasm-runtime.js';

let exportsPromise = null;
let toolsPromise = null;

async function instantiateFromUrl(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch WASM module (${response.status}).`);
  }
  if (typeof WebAssembly.instantiateStreaming === 'function') {
    try {
      const { instance } = await WebAssembly.instantiateStreaming(response.clone(), {});
      return instance.exports;
    } catch {
      // Fall back to arrayBuffer instantiation when streaming is unsupported or MIME differs.
    }
  }
  const bytes = await response.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return instance.exports;
}

export function loadPdfWasmExports(source) {
  if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
    const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
    return WebAssembly.instantiate(bytes, {}).then(({ instance }) => instance.exports);
  }
  if (!exportsPromise || source) {
    const loader = (async () => {
      if (source) {
        return instantiateFromUrl(source);
      }
      if (typeof process !== 'undefined' && process.versions?.node) {
        const fsModule = 'node:fs/promises';
        const { readFile } = await import(/* @vite-ignore */ fsModule);
        const bytes = await readFile(new URL('./.rust-candidate-build/local_pdf_wasm.wasm', import.meta.url));
        const { instance } = await WebAssembly.instantiate(bytes, {});
        return instance.exports;
      }
      const wasmUrl = globalThis.location?.href
        ? new URL('rust/local_pdf_wasm.wasm', globalThis.location.href)
        : new URL('./rust/local_pdf_wasm.wasm', import.meta.url);
      return instantiateFromUrl(wasmUrl);
    })();
    if (!source) {
      exportsPromise = loader.catch(error => {
        exportsPromise = null;
        throw error;
      });
      return exportsPromise;
    }
    return loader;
  }
  return exportsPromise;
}

export function loadPdfWasmTools(source) {
  if (source) {
    return loadPdfWasmExports(source).then(createPdfToolsFromExports);
  }
  if (!toolsPromise) {
    toolsPromise = loadPdfWasmExports().then(createPdfToolsFromExports).catch(error => {
      toolsPromise = null;
      throw error;
    });
  }
  return toolsPromise;
}
