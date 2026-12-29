import { createPdfToolsFromExports } from './pdf-wasm-runtime.js';

let exportsPromise = null;
let toolsPromise = null;

async function instantiateFromBytes(bytes) {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return instance.exports;
}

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
    return instantiateFromBytes(await response.arrayBuffer());
}

async function loadDefaultExports() {
    if (typeof process !== 'undefined' && process.versions?.node) {
        const fsModule = 'node:fs/promises';
        const { readFile } = await import(/* @vite-ignore */ fsModule);
        const wasmUrl = new URL('./.rust-candidate-build/local_pdf_wasm.wasm', import.meta.url);
        return instantiateFromBytes(await readFile(wasmUrl));
    }
    const wasmUrl = globalThis.location?.href
        ? new URL('rust/local_pdf_wasm.wasm', globalThis.location.href)
        : new URL('./rust/local_pdf_wasm.wasm', import.meta.url);
    return instantiateFromUrl(wasmUrl);
}

export function loadPdfWasmExports(source) {
    if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
        return instantiateFromBytes(source);
    }
    if (source) {
        return instantiateFromUrl(source);
    }
    if (!exportsPromise) {
        exportsPromise = loadDefaultExports().catch(error => {
            exportsPromise = null;
            throw error;
        });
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

// Runs one operation in the local PDF engine. Returns null when the engine refuses the input
// or can't load, so the caller can use its JavaScript path.
export async function tryPdfEngine(operation) {
    try {
        return operation(await loadPdfWasmTools());
    } catch (error) {
        if (error instanceof WebAssembly.RuntimeError) {
            // A trapped instance may hold half-written state; the next call loads a fresh one.
            exportsPromise = null;
            toolsPromise = null;
        }
        return null;
    }
}
