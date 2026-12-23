import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// The bundle also holds material that is no npm package and that build.license
// does not list, such as the Turbo palette (Apache-2.0): ship NOTICE and the
// licence text it refers to next to index.html.
const notices: Plugin = {
  name: 'irvis-notices',
  apply: 'build',
  generateBundle() {
    for (const [fileName, source] of [
      ['NOTICE.txt', '../../NOTICE'],
      ['LICENSE-Apache-2.0.txt', 'licenses/Apache-2.0.txt'],
    ] as const) {
      this.emitFile({
        type: 'asset',
        fileName,
        source: readFileSync(new URL(source, import.meta.url)),
      });
    }
  },
};

// A relative base, so that the same files load from GitHub Pages under
// /irvis/ (or a custom domain's root) and from app://irvis/ in the desktop
// app: docs/features/web-app-technical.md#build
export default defineConfig({
  base: './',
  plugins: [react(), notices],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The bundle drops the licence comments of the packages it contains;
    // this file carries their licence texts instead.
    license: { fileName: 'THIRD-PARTY-LICENSES.md' },
  },
  test: {
    name: 'web',
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
