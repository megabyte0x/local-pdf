type PageTools = {
  pageCount(bytes: Uint8Array): number;
  extractPages(
    bytes: Uint8Array,
    groups: number[][],
    options?: { keepDocument?: boolean }
  ): Uint8Array[];
  rotatePages(bytes: Uint8Array, turns: number[]): Uint8Array;
};

type LocalPdfModule = {
  tryPdfEngine<T>(operation: (engine: PageTools) => T): Promise<T | null>;
};

// Results leave the engine in one block, so large splits are taken in batches.
const GROUPS_PER_CALL_MAX = 32;

/** Runs `operation` in Local PDF's engine; null when it can't take this PDF. */
export async function tryLocalPdf<T>(
  operation: (engine: PageTools) => T
): Promise<T | null> {
  try {
    const url = `${import.meta.env.BASE_URL}rust/pdf-wasm-loader.js`;
    const loader = (await import(/* @vite-ignore */ url)) as LocalPdfModule;
    return await loader.tryPdfEngine(operation);
  } catch (error) {
    console.warn('[Local PDF] The page engine is unavailable:', error);
    return null;
  }
}

/** One PDF per group of zero-based page indices; null when the engine refuses. */
export async function extractWithLocalPdf(
  bytes: Uint8Array,
  groups: number[][],
  options: { keepDocument?: boolean } = {}
): Promise<Uint8Array[] | null> {
  const files: Uint8Array[] = [];
  for (let first = 0; first < groups.length; first += GROUPS_PER_CALL_MAX) {
    const batch = groups.slice(first, first + GROUPS_PER_CALL_MAX);
    const part = await tryLocalPdf((engine) =>
      engine.extractPages(bytes, batch, options)
    );
    if (!part) return null;
    files.push(...part);
  }
  return files;
}
