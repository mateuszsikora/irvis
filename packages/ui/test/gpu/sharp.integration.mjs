// The Sharp shader on a real graphics device, in Chromium and WebKit:
// docs/guides/testing.md#sharp-on-a-graphics-device
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { chromium, webkit } from 'playwright';
import { paletteLut } from '@irvis/core';
import { imagePixel } from '../../src/pointer.ts';

const OUTPUT = '.context/gpu';
const engines = {};
let server, url;

async function open(browser, options = {}) {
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
    server: { port: 0 },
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

/** Runs `check` with a way to draw, in every browser. */
async function everywhere(check) {
  await Promise.all(
    Object.entries(engines).map(async ([name, { page }]) => {
      const draw = async (options) => {
        const data = await page.evaluate((o) => globalThis.gpu.sharp(o), options);
        const { width } = options.size;
        return (x, y) => data.slice((y * width + x) * 4, (y * width + x) * 4 + 4);
      };
      await check(draw, name, page);
    }),
  );
}
/** The palette's colours and where each comes, for a range of 0 to 100. */
const lut = (id) => {
  const bytes = paletteLut(id);
  return Array.from({ length: 256 }, (_, i) => [...bytes.subarray(i * 3, i * 3 + 3), 255]);
};
const iron = lut('iron'),
  white = lut('white-hot');
const entry = (value) => Math.min(255, Math.floor((value * 256) / 100));

describe('sharp on a graphics device', () => {
  it('puts every pixel where the pointer finds it, in all rotations and mirrorings', async () => {
    const image = { width: 5, height: 4 };
    // A colour of its own for each pixel; half are blocks and half interpolated.
    const values = Array.from({ length: 20 }, (_, i) => 2 + i * 4.9);
    const rgba = values.flatMap((_, i) => [10 + i * 12, 255 - i * 12, 77, 255]);
    await everywhere(async (draw) => {
      for (const scale of [15, 7.3, 0.9])
        for (const rotation of [0, 90, 180, 270])
          for (const mirrorX of [false, true])
            for (const mirrorY of [false, true]) {
              const orientation = { rotation, mirrorX, mirrorY };
              const quarter = rotation % 180 !== 0;
              const width = (quarter ? 4 : 5) * scale,
                height = (quarter ? 5 : 4) * scale;
              // The canvas shows a part of the picture that starts above and left of it.
              const placement = { left: -0.4 * scale, top: -0.2 * scale, scale };
              const size = {
                width: Math.floor(width - 0.4 * scale),
                height: Math.floor(height - 0.2 * scale),
              };
              const at = await draw({
                frame: { ...image, values, rgba, kinds: values.map(() => 2), orientation },
                size,
                placement,
              });
              const box = { ...placement, width, height };
              for (let y = 0; y < size.height; y++)
                for (let x = 0; x < size.width; x++) {
                  const p = imagePixel({ x: x + 0.5, y: y + 0.5 }, box, image, orientation);
                  const i = p.y * image.width + p.x;
                  expect(at(x, y), `${x},${y} at ${scale}, ${rotation}°`).toEqual(
                    rgba.slice(i * 4, i * 4 + 4),
                  );
                }
            }
      // Interpolated, a pixel's centre has the colour of its own value.
      for (const rotation of [0, 90, 180, 270]) {
        const orientation = { rotation, mirrorX: true, mirrorY: false };
        const quarter = rotation % 180 !== 0;
        const size = { width: (quarter ? 4 : 5) * 15, height: (quarter ? 5 : 4) * 15 };
        const placement = { left: 0, top: 0, scale: 15 };
        const at = await draw({ frame: { ...image, values, orientation }, size, placement });
        for (let y = 7; y < size.height; y += 15)
          for (let x = 7; x < size.width; x += 15) {
            const box = { ...placement, ...size };
            const p = imagePixel({ x: x + 0.5, y: y + 0.5 }, box, image, orientation);
            const value = values[p.y * image.width + p.x];
            expect(at(x, y)).toEqual(iron[entry(value)]);
          }
      }
    });
  });

  it('shows only colours of the palette, none beyond the pixels around a point, and a sharp edge', async () => {
    const size = { width: 160, height: 80 };
    const placement = { left: 0, top: 0, scale: 20 };
    const keys = new Map(iron.map((c, i) => [String(c), i]));
    await everywhere(async (draw) => {
      const row = [20, 20, 20, 20, 80, 80, 80, 80];
      const at = await draw({
        frame: { width: 8, height: 4, values: [...row, ...row, ...row, ...row] },
        size,
        placement,
      });
      let before = 0;
      for (let x = 0; x < size.width; x++) {
        const index = keys.get(String(at(x, 40)));
        expect(index, `column ${x}`).toBeDefined();
        expect(index).toBeGreaterThanOrEqual(before);
        // The edge is no wider than from one pixel's centre to the next.
        if (x < 70) expect(index).toBe(entry(20));
        if (x >= 90) expect(index).toBe(entry(80));
        before = index;
      }
      // Steeper in the middle than straight interpolation: 1.25 of its slope there.
      const middle = keys.get(String(at(84, 40))) - keys.get(String(at(75, 40)));
      expect(middle).toBeGreaterThan((entry(80) - entry(20)) * 0.5);
      // Noise: every colour is still one of the palette's.
      const noise = Array.from({ length: 32 }, (_, i) => (i * 37) % 101);
      const noisy = await draw({
        frame: { width: 8, height: 4, values: noise },
        size,
        placement,
      });
      for (let y = 0; y < size.height; y++)
        for (let x = 0; x < size.width; x++) expect(keys.has(String(noisy(x, y)))).toBe(true);
    });
  });

  it('keeps blocks whole and their colours and missing values out of the pixels around them', async () => {
    const red = [255, 0, 0, 255];
    const values = new Array(35).fill(50),
      kinds = new Array(35).fill(0),
      rgba = new Array(35).fill([1, 2, 3, 4]);
    // A missing value, transparent in Clear, and an isotherm beside it.
    values[2 * 7 + 2] = null;
    rgba[2 * 7 + 2] = [0, 0, 0, 0];
    kinds[2 * 7 + 4] = 2;
    rgba[2 * 7 + 4] = red;
    await everywhere(async (draw) => {
      const at = await draw({
        frame: { width: 7, height: 5, values, kinds, rgba: rgba.flat() },
        contours: [1, 'C', false],
        size: { width: 70, height: 50 },
        placement: { left: 0, top: 0, scale: 10 },
      });
      for (let y = 0; y < 50; y++)
        for (let x = 0; x < 70; x++) {
          const pixel = Math.floor(y / 10) * 7 + Math.floor(x / 10);
          const expected = pixel === 16 ? [0, 0, 0, 0] : pixel === 18 ? red : iron[entry(50)];
          expect(at(x, y), `${x},${y}`).toEqual(expected);
        }
    });
  });

  it('interpolates around a highlighted area in greyscale with a hard edge', async () => {
    const values = Array.from({ length: 24 }, (_, i) => 10 + (i % 8) * 10);
    const kinds = values.map((_, i) => (i % 8 < 4 ? 0 : 1));
    await everywhere(async (draw) => {
      const at = await draw({
        frame: { width: 8, height: 3, values, kinds },
        size: { width: 88, height: 33 },
        placement: { left: 0, top: 0, scale: 11 },
      });
      const colours = (table, from, to) => {
        const keys = new Set(table.map(String));
        const seen = new Set();
        for (let x = from; x < to; x++) {
          expect(keys.has(String(at(x, 16))), `column ${x}`).toBe(true);
          seen.add(String(at(x, 16)));
        }
        return seen.size;
      };
      // More colours than the four pixels: interpolated on both sides.
      expect(colours(iron, 0, 44)).toBeGreaterThan(20);
      expect(colours(white, 44, 88)).toBeGreaterThan(20);
    });
  });

  it('draws contours one pixel wide at whole degrees of °C, °F and K, inside the colour range', async () => {
    // 0.35 °C from one pixel to the next, so a value has one place.
    const width = 20,
      slope = 0.35,
      from = 19.9;
    const values = Array.from({ length: width * 3 }, (_, i) => from + (i % width) * slope);
    const units = { C: (c) => c, F: (c) => (c * 9) / 5 + 32, K: (c) => c + 273.15 };
    const range = { minCelsius: 21.2, maxCelsius: 25.3 };
    await everywhere(async (draw) => {
      for (const scale of [6, 17.5])
        for (const [unit, convert] of Object.entries(units))
          for (const step of [0.5, 1, 2, 5]) {
            const options = {
              frame: { width, height: 3, values, range, palette: 'white-hot' },
              // One row of the canvas, through the middle of the image.
              size: { width: Math.round(width * scale), height: 1 },
              placement: { left: 0, top: 0.5 - 1.5 * scale, scale },
            };
            const [plain, lined] = [
              await draw(options),
              await draw({ ...options, contours: [step, unit, false] }),
            ];
            // How much of each column's colour the line took, as a part of one pixel.
            const covered = Array.from({ length: options.size.width }, (_, x) => {
              const [a, b] = [plain(x, 0)[0], lined(x, 0)[0]];
              return a === b ? 0 : Math.abs(b - a) / (b > a ? 255 - a : a);
            });
            const levels = [];
            for (let k = Math.ceil(convert(19) / step); k * step < convert(28); k++) {
              const celsius =
                unit === 'F' ? ((k * step - 32) * 5) / 9 : k * step - (unit === 'K' ? 273.15 : 0);
              // Where the ramp has the level, in columns.
              levels.push({ celsius, x: ((celsius - from) / slope + 0.5) * scale });
            }
            const expected = levels
              .filter((l) => l.celsius >= range.minCelsius && l.celsius <= range.maxCelsius)
              .map((l) => l.x);
            const name = `${step} ${unit} at ${scale}`;
            const total = covered.reduce((sum, c) => sum + c, 0);
            // One pixel of line for each level, except where the range cuts one.
            expect(Math.abs(total - expected.length), name).toBeLessThan(0.55);
            for (const x of expected) {
              const near = covered.slice(Math.floor(x) - 1, Math.floor(x) + 2);
              expect(
                near.reduce((sum, c) => sum + c, 0),
                `${name}: ${x}`,
              ).toBeGreaterThan(0.45);
            }
            covered.forEach((c, x) => {
              if (!c) return;
              // Only at a level, and only where the value is inside the range.
              expect(Math.min(...levels.map((l) => Math.abs(l.x - x - 0.5)))).toBeLessThan(1.05);
              const value = from + ((x + 0.5) / scale - 0.5) * slope;
              expect(value, name).toBeGreaterThan(range.minCelsius - 1e-4);
              expect(value, name).toBeLessThan(range.maxCelsius + 1e-4);
            });
          }
    });
  });

  it('draws one line, not specks, where the noise of the camera crosses a level many times', async () => {
    // 0.02 °C from one pixel to the next, under noise of 0.0755 °C.
    const width = 64,
      height = 48;
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    const values = Array.from(
      { length: width * height },
      (_, i) => 20.36 + (i % width) * 0.02 + 0.0755 * normal(),
    );
    const size = { width: width * 4, height: height * 4 };
    await everywhere(async (draw) => {
      const lines = async (noise) => {
        const range = { minCelsius: 10, maxCelsius: 90 };
        const frame = { width, height, values, range, palette: 'white-hot', noise };
        const options = { frame, size, placement: { left: 0, top: 0, scale: 4 } };
        const at = await draw({ ...options, contours: [1, 'C', false] });
        let covered = 0;
        for (let y = 0; y < size.height; y++)
          for (let x = 0; x < size.width; x++) covered += at(x, y)[0] > 128 ? 1 : 0;
        // As a multiple of a straight line from top to bottom.
        return covered / size.height;
      };
      expect(await lines(0)).toBeGreaterThan(5);
      expect(await lines(0.0755)).toBeLessThan(2.5);
    });
  });

  it('draws no line over noise where nothing changed in Difference, and one around what did', async () => {
    const width = 64,
      height = 48;
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    const noise = 0.0755 * Math.SQRT2;
    const still = Array.from({ length: width * height }, () => noise * normal());
    // A warm spot, 1.2 °C in the middle, over the same noise.
    const spot = still.map(
      (v, i) =>
        v + 1.2 * Math.exp(-(Math.hypot((i % width) - 32, Math.floor(i / width) - 24) ** 2) / 100),
    );
    const size = { width: width * 4, height: height * 4 };
    await everywhere(async (draw) => {
      const covered = async (values, step) => {
        const range = { minCelsius: -2, maxCelsius: 2 };
        const frame = { width, height, values, range, palette: 'white-hot', noise };
        const options = { frame, size, placement: { left: 0, top: 0, scale: 4 } };
        const plain = await draw(options),
          lined = await draw({ ...options, contours: [step, 'C', true] });
        let count = 0;
        for (let y = 0; y < size.height; y++)
          for (let x = 0; x < size.width; x++) count += plain(x, y)[0] === lined(x, y)[0] ? 0 : 1;
        return count;
      };
      expect(await covered(still, 0.5)).toBe(0);
      expect(await covered(still, 5)).toBe(0);
      expect(await covered(spot, 0.5)).toBeGreaterThan(100);
    });
  });

  it('lies over the picture in Clear at every Scale and pixel density, and survives a lost device', async () => {
    // Everything at or above the threshold is an isotherm, blocks in both renderings.
    const image = { width: 64, height: 48 };
    const hot = (x, y) => x < 3 || y > 44 || (x + y) % 17 === 0 || (x > 40 && y < 9);
    const celsius = Array.from({ length: 64 * 48 }, (_, i) =>
      hot(i % 64, Math.floor(i / 64)) ? 50 : 20 + (i % 64) / 10,
    );
    await Promise.all(
      Object.entries(engines).flatMap(([name, { browser }]) =>
        [1, 2].map(async (deviceScaleFactor) => {
          const { page, errors } = await open(browser, {
            viewport: { width: 1100, height: 800 },
            deviceScaleFactor,
          });
          await page.evaluate((f) => globalThis.gpu.mount(f), { ...image, celsius });
          await page.getByRole('button', { name: 'Start', exact: true }).click();
          // In greyscale only an isotherm is red.
          await page.getByRole('button', { name: 'White Hot' }).click();
          await page.getByLabel(/^Isotherm above threshold/).check();
          const stage = page.locator('.view-stage');
          const shot = async (label) => {
            // Two animation frames: the drawing loop's, then the one that shows it.
            await page.evaluate(
              () =>
                new Promise((r) =>
                  globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(r)),
                ),
            );
            const path = `${OUTPUT}/${name}-${deviceScaleFactor}x-${label}.png`;
            return (await stage.screenshot({ path })).toString('base64');
          };
          const rendering = page.getByRole('group', { name: 'Rendering' });
          for (const scale of ['0.5', '1', '2'])
            for (const rotation of ['0°', '90°']) {
              const label = `${scale}-${rotation.slice(0, -1)}`;
              await page.getByLabel('Scale', { exact: true }).selectOption(scale);
              await page.getByRole('button', { name: rotation, exact: true }).click();
              await rendering.getByText('Clear').click();
              const clear = await shot(`${label}-clear`);
              await rendering.getByText('Sharp').click();
              const sharp = await shot(`${label}-sharp`);
              expect(await page.locator('.sharp-picture').isVisible()).toBe(true);
              const { total, wrong } = await page.evaluate(
                ([a, b]) => globalThis.gpu.compareRed(a, b),
                [clear, sharp],
              );
              expect(total, label).toBeGreaterThan(500);
              // Nothing differs by more than one screen pixel at a block's edge.
              expect(wrong, `${name} ${deviceScaleFactor}x ${label}`).toBe(0);
            }
          await page.evaluate(() =>
            globalThis.document
              .querySelector('.sharp-picture')
              .getContext('webgl2')
              .getExtension('WEBGL_lose_context')
              .loseContext(),
          );
          await page
            .getByText('Sharp stopped: the graphics device was lost. The view is back to Clear.')
            .waitFor();
          expect(await rendering.getByText('Clear').getAttribute('aria-pressed')).toBe('true');
          expect(await page.locator('.sharp-picture').count()).toBe(0);
          await rendering.getByText('Sharp').click();
          await page.locator('.sharp-picture').waitFor();
          expect(errors).toEqual([]);
          await page.close();
        }),
      ),
    );
  });

  it('says when the graphics device refuses a picture, instead of showing another', async () => {
    const width = 100_000;
    await everywhere(async (draw) => {
      const frame = { width, height: 1, values: new Array(width).fill(20) };
      const options = { size: { width: 10, height: 10 }, placement: { left: 0, top: 0, scale: 1 } };
      await expect(draw({ frame, ...options })).rejects.toThrow(
        'The graphics device refused a picture of 100000 × 1 pixels.',
      );
    });
  });

  it('draws a frame at full window size well within the 40 ms of a 25 fps camera', async () => {
    const size = { width: 3024, height: 1890 };
    const measured = {};
    for (const [name, { page }] of Object.entries(engines)) {
      const times = await page.evaluate((o) => globalThis.gpu.time(o), { size, frames: 60 });
      times.sort((a, b) => a - b);
      measured[name] = { median: times[30], p95: times[57] };
      expect(times[30], name).toBeLessThan(40);
    }
    await writeFile(`${OUTPUT}/times.json`, JSON.stringify({ size, measured }, null, 2));
  });
});
