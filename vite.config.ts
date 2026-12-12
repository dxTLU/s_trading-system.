import { defineConfig } from 'vitest/config';

// Relative base so the build works on GitHub Pages under any repository path.
// In development, /api is proxied to the optional live-data backend (npm run server).
const apiProxy = { '/api': { target: 'http://localhost:8787', changeOrigin: true } };

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2022',
  },
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
