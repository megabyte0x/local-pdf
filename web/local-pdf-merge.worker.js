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
    routeMerge ??= import('../rust/pdf-merge-worker-router.js').then(
      ({ createMergeWorkerRouter }) => createMergeWorkerRouter({
        loadExports: async () => (await import('../rust/local_pdf_wasm.js')).default(),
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
