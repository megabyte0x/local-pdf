import { defineConfig } from 'vite';

// One self-contained IIFE so prepare-web.py can prepend it to pages and PDF.js workers.
export default defineConfig({
    build: {
        outDir: 'dist-compat',
        target: 'es2022',
        minify: true,
        lib: {
            entry: 'android-webview-compat.js',
            name: 'AndroidWebViewCompat',
            formats: ['iife'],
            fileName: () => 'android-webview-compat.js',
        },
    },
});
