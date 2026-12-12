import { defineConfig } from 'vite';

const ortWasm = 'ort-wasm-simd-threaded.jsep.wasm';
// Android serves ONNX Runtime's WASM from a fixed path that build-web.sh checks with `cmp`.
const isAndroidBuild = process.env.LOCALPDF_ANDROID_BUILD === '1';

export default defineConfig({
    base: '/',
    build: {
        target: 'es2022',
        assetsDir: 'local-assets',
        rollupOptions: {
            input: ['local-tools.html', 'pdf-images.html'],
            ...(isAndroidBuild && {
                output: {
                    assetFileNames: ({ names }) => names.includes(ortWasm)
                        ? `ort/${ortWasm}`
                        : 'local-assets/[name]-[hash].[ext]',
                },
            }),
        },
    },
});
