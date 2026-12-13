import { defineConfig } from 'vite';

export default defineConfig({
  // MapLibre 6 starts its worker from a URL relative to its own module; prebundling moves the module and breaks that URL.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  server: {
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8788',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
  },
});
