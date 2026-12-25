// The shader of the 3D view on a real graphics device, in Chromium and WebKit:
// docs/guides/testing.md#sharp-and-3d-on-a-graphics-device
import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { onSurface } from '../../src/surface.ts';
import { FIRST_VIEW } from '../../src/surface-view.ts';
import { engines, open, OUTPUT } from './browsers.mjs';

const size = { width: 480, height: 360 };
const ABOVE = { ...FIRST_VIEW, turn: 0, tilt: 90 };
const UPRIGHT = { rotation: 0, mirrorX: false, mirrorY: false };

/** A frame of `heights` (null for a hole) and one colour for each pixel. */
const surface = (width, heights, colours, orientation = UPRIGHT) => ({
  width,
  height: heights.length / width,
  heights: heights.flatMap((h) => [h ?? 0, h === null ? 1 : 0]),
  rgba: colours.flat(),
  orientation,
});

/**
 * Draws `cases` in every browser: each a `frame`, a `view` and `points` of the
 * image. `check` gets the colours of every case where the markers of its points are.
 */
async function everywhere(cases, check) {
  const placed = cases.map(({ frame, view, points }) => {
    const place = onSurface(frame, view, size);
    return { frame, view, points: points.map(([x, y]) => place(x, y)) };
  });
  await onCanvas(placed, check);
}
/** The same with points of the canvas. */
async function onCanvas(cases, check) {
  await Promise.all(
    Object.entries(engines).map(async ([name, { page }]) => {
      check(await page.evaluate((o) => globalThis.gpu.surfaces(o), { size, cases }), name);
    }),
  );
}
const near = (a, b, most = 1) => a.every((v, i) => Math.abs(v - b[i]) <= most);

describe('3D on a graphics device', () => {
  it('has the colours of the flat picture on level ground, where the markers are, in all rotations and mirrorings', async () => {
    // A colour of its own for each pixel, all at the top of the range.
    const colours = Array.from({ length: 20 }, (_, i) => [10 + i * 12, 255 - i * 12, 77, 255]);
    const points = colours.flatMap((_, i) => {
      const [x, y] = [i % 5, Math.floor(i / 5)];
      return [
        [x + 0.5, y + 0.5],
        [x + 0.2, y + 0.75],
      ];
    });
    const cases = [];
    for (const rotation of [0, 90, 180, 270])
      for (const mirrorX of [false, true])
        for (const mirrorY of [false, true]) {
          const orientation = { rotation, mirrorX, mirrorY };
          const frame = surface(5, new Array(20).fill(1), colours, orientation);
          for (const view of [ABOVE, FIRST_VIEW, { ...FIRST_VIEW, turn: 140, tilt: 25 }])
            cases.push({ frame, view, points });
        }
    await everywhere(cases, (seen, name) => {
      seen.forEach((colour, c) =>
        colour.forEach((rgba, i) => {
          const label = `${name}, case ${c}, point ${points[i]}: ${rgba}`;
          expect(near(rgba, colours[i >> 1]), label).toBe(true);
        }),
      );
    });
  });

  it('raises a hot spot one pixel wide, with its marker on the tip, in front of what is behind it', async () => {
    const [width, spot] = [21, 10 * 21 + 10];
    const cold = [0, 0, 200, 255],
      hot = [220, 40, 0, 255];
    // Behind the spot, which is above it in the image, the ground is green.
    const behind = [0, 200, 0, 255];
    const heights = Array.from({ length: width * width }, (_, i) => (i === spot ? 1 : 0));
    const colours = heights.map((h, i) => (h ? hot : i < 10 * width ? behind : cold));
    const view = { ...FIRST_VIEW, turn: 0, tilt: 20, height: 0.5 };
    const frame = surface(width, heights, colours);
    const place = onSurface(frame, view, size);
    const [tip, foot] = [place(10.5, 10.5), place(10.5, 12)];
    expect(foot.y - tip.y).toBeGreaterThan(80);
    const column = Array.from({ length: size.height }, (_, y) => ({ x: tip.x, y }));
    await onCanvas([{ frame, view, points: column }], ([seen], name) => {
      const reds = seen.flatMap(([r, g, b], y) => (r > g && r > b ? [y] : []));
      // The peak ends where its marker is, and covers the ground behind it.
      expect(Math.abs(reds[0] - tip.y), `${name}: ${reds[0]} and ${tip.y}`).toBeLessThan(6);
      expect(reds.length, name).toBeGreaterThan(30);
      expect(seen[Math.floor(tip.y) - 6][3], name).toBe(0);
    });
  });

  it('leaves a hole open, and shades slopes without another hue', async () => {
    const red = [200, 40, 40, 255];
    const colours = new Array(81).fill(red);
    const open = colours.map((_, i) => (i === 40 ? null : 0));
    // A ridge: its left side in the light, its right one in the shade.
    const ridge = colours.map((_, i) => 1 - Math.abs((i % 9) - 4) / 4);
    const cases = [
      {
        frame: surface(9, open, colours),
        view: ABOVE,
        points: [
          [4.5, 4.5],
          [4.1, 4.9],
          [3.5, 4.5],
          [5.5, 4.5],
          [4.5, 3.5],
          [4.5, 5.5],
        ],
      },
      {
        frame: surface(9, ridge, colours),
        view: ABOVE,
        points: [
          [2.5, 4.5],
          [6.5, 4.5],
        ],
      },
    ];
    await everywhere(cases, ([hole, [light, shade]], name) => {
      expect(hole.slice(0, 2), name).toEqual([
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ]);
      for (const rgba of hole.slice(2)) expect(near(rgba, red), `${name}: ${rgba}`).toBe(true);
      expect(light[0], name).toBeGreaterThan(red[0]);
      expect(shade[0], name).toBeLessThan(red[0] * 0.95);
      expect(shade[0], name).toBeGreaterThan(red[0] * 0.35);
      for (const [r, g, b] of [light, shade]) {
        expect(r, name).toBeGreaterThan(g * 1.5);
        expect(Math.abs(g - b), name).toBeLessThanOrEqual(1);
      }
    });
  });

  it('turns in the viewer, draws nothing while nothing changes, and survives a lost device', async () => {
    const image = { width: 64, height: 48 };
    const celsius = Array.from(
      { length: 64 * 48 },
      (_, i) => 20 + 20 * Math.exp(-(((i % 64) - 20) ** 2 + (Math.floor(i / 64) - 24) ** 2) / 40),
    );
    await Promise.all(
      Object.entries(engines).map(async ([name, { browser }]) => {
        const { page, errors } = await open(browser, {
          viewport: { width: 1100, height: 800 },
          deviceScaleFactor: 2,
        });
        await page.evaluate(() => {
          const { prototype } = globalThis.WebGL2RenderingContext;
          const { drawArrays } = prototype;
          globalThis.drawn = 0;
          prototype.drawArrays = function (...args) {
            globalThis.drawn++;
            return drawArrays.apply(this, args);
          };
        });
        await page.evaluate((f) => globalThis.gpu.mount(f), { ...image, celsius });
        const button = (label) => page.getByRole('button', { name: label, exact: true });
        await button('Start').click();
        await button('Track max').click();
        await button('3D').click();
        await page.locator('.surface-picture').waitFor();
        await button('Stop').click();
        const settle = () => page.waitForTimeout(400);
        const drawn = () => page.evaluate(() => globalThis.drawn);
        const stage = page.locator('.view-stage');
        const shot = async (label) =>
          (await stage.screenshot({ path: `${OUTPUT}/${name}-3d-${label}.png` })).toString(
            'base64',
          );
        await settle();
        const before = await drawn();
        const first = await shot('first');
        await settle();
        expect(await drawn(), name).toBe(before);
        await page.getByLabel('Thermal image in 3D').focus();
        await page.keyboard.press('ArrowRight');
        await settle();
        expect(await drawn(), name).toBe(before + 1);
        expect((await shot('turned')) === first, name).toBe(false);
        await button('Reset view').click();
        await button('Flat').click();
        await settle();
        expect(await page.locator('.surface-picture').count()).toBe(0);
        await button('3D').click();
        await page.locator('.surface-picture').waitFor();
        await page.evaluate(() =>
          globalThis.document
            .querySelector('.surface-picture')
            .getContext('webgl2')
            .getExtension('WEBGL_lose_context')
            .loseContext(),
        );
        await page
          .getByText(
            '3D stopped: the graphics device was lost. The view is back to the flat picture.',
          )
          .waitFor();
        expect(await button('Flat').getAttribute('aria-pressed')).toBe('true');
        expect(await page.getByLabel('Thermal image', { exact: true }).isVisible()).toBe(true);
        expect(errors).toEqual([]);
        await page.close();
      }),
    );
  });

  it('draws a frame at full window size well within the 40 ms of a 25 fps camera', async () => {
    const full = { width: 3024, height: 1890 };
    const measured = {};
    for (const [name, { page }] of Object.entries(engines)) {
      const times = await page.evaluate((o) => globalThis.gpu.time(o), {
        size: full,
        frames: 60,
        solid: true,
      });
      times.sort((a, b) => a - b);
      measured[name] = { median: times[30], p95: times[57] };
      expect(times[30], name).toBeLessThan(40);
    }
    await writeFile(`${OUTPUT}/times-3d.json`, JSON.stringify({ size: full, measured }, null, 2));
  });
});
