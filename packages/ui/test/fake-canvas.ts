import { vi } from 'vitest';

/** What a chart or the overlay drew since its canvas was last cleared, in bitmap pixels. */
export interface Drawing {
  /** Lines 2 pixels wide: the values of a chart. */
  lines: [number, number][][];
  arcs: { x: number; y: number; radius: number }[];
  /** With the edges its alignment and width give it. */
  texts: { text: string; x: number; y: number; left: number; right: number }[];
  /** Pictures drawn from another canvas: that canvas's pixels then, and the arguments after it. */
  images: { pixels: Pixels | null; at: number[]; smooth: unknown }[];
  /** What `putImageData` put here last; clearing leaves it. */
  pixels: Pixels | null;
}
export interface Pixels {
  data: number[];
  width: number;
  height: number;
}

/**
 * Gives every canvas a 2D context that records into the returned map, with text
 * `character` pixels wide a character. `webgl2` gives the graphics contexts, by
 * default none. A test restores the mock.
 */
export function recordCanvases(
  character = 5,
  webgl2: () => WebGL2RenderingContext | null = () => null,
): (canvas: HTMLCanvasElement) => Drawing {
  const drawings = new Map<HTMLCanvasElement, { drawing: Drawing; context: unknown }>();
  function recording(canvas: HTMLCanvasElement) {
    let entry = drawings.get(canvas);
    if (entry) return entry;
    const drawing: Drawing = { lines: [], arcs: [], texts: [], images: [], pixels: null };
    let path: [number, number][][] = [];
    let at = { scale: 1, x: 0, y: 0 };
    const place = (x: number, y: number): [number, number] => [
      x * at.scale + at.x,
      y * at.scale + at.y,
    ];
    const saved: { style: Record<string, unknown>; at: typeof at }[] = [];
    const known: Record<string, unknown> = {
      lineWidth: 1,
      textAlign: 'start',
      save: () => {
        const { lineWidth, textAlign } = known;
        saved.push({ style: { lineWidth, textAlign }, at });
      },
      restore: () => {
        const last = saved.pop()!;
        Object.assign(known, last.style);
        at = last.at;
      },
      setTransform: (scale: number, _b: number, _c: number, _d: number, x: number, y: number) =>
        (at = { scale, x, y }),
      clearRect: () => {
        drawing.lines = [];
        drawing.arcs = [];
        drawing.texts = [];
        drawing.images = [];
      },
      putImageData: ({ data, width, height }: ImageData) => {
        drawing.pixels = { data: Array.from(data), width, height };
      },
      drawImage: (source: HTMLCanvasElement, ...at: number[]) => {
        const smooth = known['imageSmoothingEnabled'];
        drawing.images.push({ pixels: recording(source).drawing.pixels, at, smooth });
      },
      beginPath: () => (path = []),
      moveTo: (x: number, y: number) => path.push([place(x, y)]),
      lineTo: (x: number, y: number) => path.at(-1)!.push(place(x, y)),
      stroke: () => {
        if (known['lineWidth'] === 2) drawing.lines.push(...path);
      },
      arc: (x: number, y: number, radius: number) => {
        const [left, top] = place(x, y);
        drawing.arcs.push({ x: left, y: top, radius: radius * at.scale });
      },
      fillText: (text: string, x: number, y: number) => {
        const width = text.length * character;
        const before = { center: width / 2, right: width }[known['textAlign'] as string] ?? 0;
        const [left, top] = place(x - before, y);
        drawing.texts.push({
          text,
          x: left + before * at.scale,
          y: top,
          left,
          right: left + width * at.scale,
        });
      },
      measureText: (text: string) => ({ width: text.length * character }),
    };
    const context = new Proxy(known, {
      get: (target, name) => target[name as string] ?? (() => {}),
    });
    entry = { drawing, context };
    drawings.set(canvas, entry);
    return entry;
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string,
  ) {
    return (
      kind === '2d' ? recording(this).context : kind === 'webgl2' ? webgl2() : null
    ) as CanvasRenderingContext2D | null;
  } as typeof HTMLCanvasElement.prototype.getContext);
  vi.stubGlobal('ImageData', function (first: Uint8ClampedArray | number, ...size: number[]) {
    if (typeof first !== 'number') return { data: first, width: size[0], height: size[1] };
    const [height] = size as [number];
    return { data: new Uint8ClampedArray(first * height * 4), width: first, height };
  });
  return (canvas) => recording(canvas).drawing;
}
