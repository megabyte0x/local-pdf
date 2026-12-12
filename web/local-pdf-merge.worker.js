let routeMerge;
let legacyMerge;

function useLegacyMerge(event) {
  if (!legacyMerge) {
    self.importScripts('./merge.worker.js');
    legacyMerge = self.onmessage;
    self.onmessage = handleMerge;
  }
  return legacyMerge(event);
}

async function handleMerge(event) {
  let result;
  try {
    routeMerge ??= Promise.all([
      import('../rust/pdf-merge-worker-router.js'),
      import('../rust/pdf-wasm-loader.js'),
    ]).then(
      ([{ createMergeWorkerRouter }, { loadPdfWasmExports }]) => createMergeWorkerRouter({
        loadExports: () => loadPdfWasmExports(new URL('../rust/local_pdf_wasm.wasm', self.location.href)),
      }),
    );
    const route = await routeMerge;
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
