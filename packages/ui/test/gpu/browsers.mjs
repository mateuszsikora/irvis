// Chromium and WebKit on the graphics processor, with the page of this directory open.
import { afterAll, beforeAll } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { chromium, webkit } from 'playwright';

export const OUTPUT = '.context/gpu';
export const engines = {};
let server, url;

export async function open(browser, options = {}) {
  const page = await browser.newPage(options);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}packages/ui/test/gpu/index.html`);
  await page.waitForFunction(() => !!globalThis.gpu, null, { timeout: 30000 });
  return { page, errors };
}

beforeAll(async () => {
  await mkdir(OUTPUT, { recursive: true });
  server = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    root: resolve('.'),
    // A file saved while the tests run would load the page again under them.
    server: { port: 0, hmr: false, watch: null },
    logLevel: 'error',
  });
  await server.listen();
  url = server.resolvedUrls.local[0];
  // Both settle before a failure ends the setup, so that afterAll closes what was launched.
  const opened = await Promise.allSettled(
    Object.entries({ chromium, webkit }).map(async ([name, type]) => {
      const browser = await type.launch(
        // Headless Chromium otherwise draws in software, which Sharp refuses.
        name === 'chromium' ? { channel: 'chromium', args: ['--enable-gpu'] } : {},
      );
      engines[name] = { browser };
      Object.assign(engines[name], await open(browser));
    }),
  );
  for (const { status, reason } of opened) if (status === 'rejected') throw reason;
});
afterAll(async () => {
  await Promise.all(Object.values(engines).map(({ browser }) => browser.close()));
  await server?.close();
});
