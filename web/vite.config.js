import { defineConfig } from 'vite';

export default defineConfig({
  base: '/',
  build: {
    target: 'es2022',
    assetsDir: 'local-assets',
    rollupOptions: {
      input: ['local-tools.html', 'pdf-images.html'],
    },
  },
});
