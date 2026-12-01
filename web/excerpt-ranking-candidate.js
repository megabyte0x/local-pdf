import { pieces } from './pdf-operations.js';

const STOP = new Set('about also and are but can could does for from had has have how into its may more most not only other our shall should some than that the their them then there these they this those through was were what when where which while who will with would your'.split(' '));
const words = (text) => (text.toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !STOP.has(word));
const NO_TEXT = 'No selectable text found. Run OCR on scanned PDFs first.';
const NO_MATCH = 'No relevant passages found. Try specific words from the document.';
const RESULT_CAPACITY = 7 * 4;
const encoder = new TextEncoder();

function encodeRequest(lines, queryTerms, queryMode) {
  const lineTerms = lines.map(({ line }) => words(line));
  const tokenLists = [...lineTerms, queryTerms];
  const allTokens = tokenLists.flat();
  const tokenPayload = allTokens.length ? encoder.encode(`${allTokens.join('\0')}\0`) : new Uint8Array();
  const byteLength = 8 + 4 * tokenLists.length + tokenPayload.length;
  const bytes = new Uint8Array(byteLength);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  const writeU32 = (value) => {
    view.setUint32(offset, value, true);
    offset += 4;
  };
  writeU32(queryMode ? 1 : 0);
  writeU32(lineTerms.length);
  for (const tokens of lineTerms) writeU32(tokens.length);
  writeU32(queryTerms.length);
  bytes.set(tokenPayload, offset);
  return bytes;
}

export function createExcerptRankerFromExports(exports) {
  const { memory, excerpt_ranker_alloc: allocate, excerpt_ranker_dealloc: deallocate, excerpt_ranker_run: run } = exports;
  if (!(memory instanceof WebAssembly.Memory) || !allocate || !deallocate || !run) {
    throw new Error('The excerpt-ranking WASM module has an incompatible interface.');
  }

  return (pages, query) => {
    const lines = pages.flatMap((text, page) => pieces(text).map((line) => ({ line, page: page + 1 })));
    if (!lines.length) throw new Error(NO_TEXT);

    const queryMode = Boolean(query);
    const request = encodeRequest(lines, queryMode ? words(query) : [], queryMode);
    const inputPointer = allocate(request.length) >>> 0;
    if (!inputPointer) throw new Error('WASM memory allocation failed.');
    const outputPointer = allocate(RESULT_CAPACITY) >>> 0;
    if (!outputPointer) {
      deallocate(inputPointer, request.length);
      throw new Error('WASM memory allocation failed.');
    }

    let selected;
    try {
      new Uint8Array(memory.buffer, inputPointer, request.length).set(request);
      const count = run(inputPointer, request.length, outputPointer, RESULT_CAPACITY);
      if (count < 0 || count > RESULT_CAPACITY / 4) {
        throw new Error(`Rust excerpt ranking failed (${count}).`);
      }
      const result = new DataView(memory.buffer, outputPointer, count * 4);
      selected = Array.from({ length: count }, (_, index) => result.getUint32(index * 4, true));
      if (selected.some((index) => index >= lines.length)) {
        throw new Error('Rust excerpt ranking returned an invalid line index.');
      }
    } finally {
      deallocate(outputPointer, RESULT_CAPACITY);
      deallocate(inputPointer, request.length);
    }

    if (!selected.length) return NO_MATCH;
    return selected.map((index) => `Page ${lines[index].page} · ${lines[index].line}`).join('\n\n');
  };
}

export async function createExcerptRanker(wasmBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, { env: { math_log: Math.log } });
  return createExcerptRankerFromExports(instance.exports);
}
