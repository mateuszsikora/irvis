import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/ui/test/gpu/*.integration.mjs'],
    // One file at a time: they measure how long the graphics processor takes.
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
