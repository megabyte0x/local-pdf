import { readFileSync, statSync } from 'node:fs';

const MAX_WASM_BYTES = 16 * 1024 * 1024;
const requiredFunctions = [
    ...['jpeg_encode', 'md5', 'pdf_merge', 'pdf_rotate', 'size_analyzer', 'zip_build']
        .flatMap(prefix => ['alloc', 'dealloc', 'run'].map(suffix => `${prefix}_${suffix}`)),
    'pptx_build_run',
    ...['annexure', 'count', 'extract', 'flip', 'merge', 'rotate', 'split_size', 'text']
        .map(name => `pages_${name}_run`),
    'image_page_run', 'text_pages_run', 'webp_encode_run',
];

try {
    const path = process.argv[2];
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_WASM_BYTES) {
        process.exit(1);
    }
    const module = new WebAssembly.Module(readFileSync(path));
    const exports = new Map(WebAssembly.Module.exports(module).map(({ name, kind }) => [name, kind]));
    if (WebAssembly.Module.imports(module).length !== 0 || exports.get('memory') !== 'memory' ||
        requiredFunctions.some(name => exports.get(name) !== 'function')) {
        process.exitCode = 1;
    }
} catch {
    process.exitCode = 1;
}
