import { defineConfig } from 'vite';

const ortWasm = 'ort-wasm-simd-threaded.jsep.wasm';

export default defineConfig({
  base: '/',
  build: {
    target: 'es2022',
    assetsDir: 'local-assets',
    rollupOptions: {
      input: ['local-tools.html', 'pdf-images.html'],
      ...(process.env.LOCALPDF_ANDROID_BUILD === '1' && {
        output: {
          assetFileNames: ({ names }) => names.includes(ortWasm)
            ? `ort/${ortWasm}`
            : 'local-assets/[name]-[hash].[ext]',
        },
      }),
    },
  },
});
