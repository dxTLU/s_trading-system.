import { defineConfig } from 'vitest/config';

// Relative base so the build works on GitHub Pages under any repository path.
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2022',
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
