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
  // Codespaces serves forwarded ports on *.app.github.dev; Vite only answers hosts it knows.
  server: { proxy: apiProxy, allowedHosts: ['.app.github.dev'] },
  preview: { proxy: apiProxy, allowedHosts: ['.app.github.dev'] },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
