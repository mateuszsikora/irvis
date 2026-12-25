// Runs in the browser: draws frames with the real renderers and reads the
// canvas back, and mounts the Viewer with a given frame.
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { cameraProfiles } from '@irvis/core';
import { createReplayBackend } from '@irvis/backend-replay';
import '../../../../apps/web/src/viewer.css';
import { contourLevels, SharpRenderer } from '../../src/sharp.ts';
import { CalmValues, surfaceHeights, SurfaceRenderer } from '../../src/surface.ts';
import { FIRST_VIEW } from '../../src/surface-view.ts';
import { Viewer } from '../../src/Viewer.tsx';

/** The canvas's RGBA bytes, row by row from the top. */
function read(canvas) {
  const { width, height } = canvas;
  const copy = Object.assign(globalThis.document.createElement('canvas'), { width, height });
  const ctx = copy.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  return Array.from(ctx.getImageData(0, 0, width, height).data);
}

/**
 * Draws each case, a `frame` with plain arrays seen from `view`, on a canvas of
 * `size`: the RGBA colours at its `points`, in canvas pixels from the top left.
 */
export function surfaces({ size, cases }) {
  const canvas = Object.assign(globalThis.document.createElement('canvas'), size);
  const renderer = new SurfaceRenderer(canvas, () => {});
  try {
    return cases.map(({ frame, view, points }) => {
      const heights = Float32Array.from(frame.heights);
      renderer.draw({ ...frame, heights, rgba: Uint8ClampedArray.from(frame.rgba) }, view);
      const data = read(canvas);
      return points.map(({ x, y }) => {
        const at = (Math.floor(y) * size.width + Math.floor(x)) * 4;
        return data.slice(at, at + 4);
      });
    });
  } finally {
    renderer.dispose();
  }
}

/**
 * `frame` with plain arrays (null for a value that is missing), `size` of the
 * canvas and its `placement`: the RGBA bytes, row by row from the top.
 */
export function sharp({ frame, contours, size, placement }) {
  const canvas = Object.assign(globalThis.document.createElement('canvas'), size);
  const renderer = new SharpRenderer(canvas, () => {});
  try {
    const count = frame.values.length;
    renderer.draw(
      {
        range: { minCelsius: 0, maxCelsius: 100 },
        palette: 'iron',
        orientation: { rotation: 0, mirrorX: false, mirrorY: false },
        ...frame,
        values: Float64Array.from(frame.values, (v) => v ?? NaN),
        kinds: Uint8Array.from(frame.kinds ?? new Array(count).fill(0)),
        rgba: Uint8ClampedArray.from(frame.rgba ?? new Array(count * 4).fill(0)),
        contours: contours ? contourLevels(...contours) : null,
        noise: frame.noise ?? 0,
      },
      placement,
    );
    return read(canvas);
  } finally {
    renderer.dispose();
  }
}

/**
 * Milliseconds for each of `frames` 256 × 192 frames at `size`, from its values
 * until the GPU has drawn it, in Sharp with contours or as a surface (`solid`).
 */
export function time({ size, frames, solid = false }) {
  const canvas = Object.assign(globalThis.document.createElement('canvas'), size);
  const renderer = solid
    ? new SurfaceRenderer(canvas, () => {})
    : new SharpRenderer(canvas, () => {});
  const calm = new CalmValues();
  try {
    const gl = canvas.getContext('webgl2');
    const pixel = new Uint8Array(4);
    const times = [];
    const image = { width: 256, height: 192 };
    const orientation = { rotation: 0, mirrorX: false, mirrorY: false };
    const range = { minCelsius: 17, maxCelsius: 33 };
    for (let f = 0; f < frames; f++) {
      const values = Float64Array.from(
        { length: 256 * 192 },
        (_, i) => 25 + 8 * Math.sin((i % 256) / 9 + f) * Math.cos(i / 256 / 7),
      );
      const rgba = new Uint8ClampedArray(values.length * 4);
      const start = performance.now();
      if (solid) {
        const certain = new Uint8Array(values.length).fill(1);
        const input = { ...image, values, certain, noise: 0.0755 };
        const made = calm.next({}, 'temperature', input, range, true);
        const heights = surfaceHeights(made.values, made.range, new Uint8Array(values.length));
        // Another view each time, as while it is being turned.
        renderer.draw({ ...image, heights, rgba, orientation }, { ...FIRST_VIEW, turn: f * 6 });
      } else
        renderer.draw(
          {
            ...image,
            values,
            kinds: new Uint8Array(values.length),
            rgba,
            range,
            palette: 'iron',
            orientation,
            contours: contourLevels(0.5, 'C', false),
            noise: 0.0755,
          },
          { left: 0, top: 0, scale: size.height / 192 },
        );
      // Reading a pixel waits for the drawing.
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      times.push(performance.now() - start);
    }
    return times;
  } finally {
    renderer.dispose();
  }
}

let root;
/** Mounts the Viewer; the replay repeats a frame with these values, in °C. */
export function mount({ width, height, celsius }) {
  root?.unmount();
  const host = globalThis.document.createElement('main');
  globalThis.document.body.replaceChildren(host);
  root = createRoot(host);
  const profile = cameraProfiles[0];
  root.render(
    createElement(Viewer, {
      profile,
      backend: createReplayBackend([
        {
          width,
          height,
          raw: Uint16Array.from(celsius, (c) => Math.round((c + 100) * 100)),
          conversion: { kind: 'linear', scale: 0.01, offset: -100 },
          timestamp: 0,
          uncertain: null,
          cameraState: { origin: 'assumed', values: {} },
        },
      ]),
      device: 'demo',
      modeId: profile.videoModes.find((mode) => mode.layout).id,
      files: { saveAs: () => Promise.resolve() },
    }),
  );
}

/** Where a screenshot (base64 PNG) is red, one byte for each pixel. */
async function red(png) {
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  const bitmap = await globalThis.createImageBitmap(new Blob([bytes]));
  const { width, height } = bitmap;
  const ctx = Object.assign(globalThis.document.createElement('canvas'), {
    width,
    height,
  }).getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  const { data } = ctx.getImageData(0, 0, width, height);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4] > data[i * 4 + 1] + 128 ? 1 : 0;
  return { mask, width };
}
/**
 * How many pixels are red in the first screenshot, and how many differ between
 * the two by more than a one-pixel shift of an edge.
 */
export async function compareRed(first, second) {
  const [a, b] = [await red(first), await red(second)];
  let total = 0,
    wrong = 0;
  a.mask.forEach((m, i) => {
    total += m;
    if (m === b.mask[i]) return;
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++) if (b.mask[i + y * a.width + x] === m) return;
    wrong++;
  });
  return { total, wrong };
}
