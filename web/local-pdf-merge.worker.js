let routePromise;
let legacyHandler;

function useLegacyMerge(event) {
    if (!legacyHandler) {
        self.importScripts('./merge.worker.js');
        legacyHandler = self.onmessage;
        self.onmessage = handleMerge;
    }
    return legacyHandler(event);
}

async function loadMergeRoute() {
    const [{ createMergeWorkerRouter }, { loadPdfWasmExports }] = await Promise.all([
        import('../rust/pdf-merge-worker-router.js'),
        import('../rust/pdf-wasm-loader.js'),
    ]);
    const wasmUrl = new URL('../rust/local_pdf_wasm.wasm', self.location.href);
    return createMergeWorkerRouter({ loadExports: () => loadPdfWasmExports(wasmUrl) });
}

async function handleMerge(event) {
    let result;
    try {
        routePromise ??= loadMergeRoute();
        const route = await routePromise;
        result = await route(event.data);
    } catch {
        return useLegacyMerge(event);
    }
    if (result.engine !== 'rust-wasm') {
        return useLegacyMerge(event);
    }
    const { buffer } = result.bytes;
    self.postMessage({ status: 'success', pdfBytes: buffer }, [buffer]);
}

self.onmessage = handleMerge;
