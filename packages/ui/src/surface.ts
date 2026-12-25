// The 3D view: the picture as a surface that is higher where it is warmer.
// It is a way to look at the picture; nothing here is a reading, and nothing is
// read back from the GPU: docs/decisions/architecture.md#a-height-in-3d-is-the-place-in-the-colour-range
import type { TemperatureRange } from '@irvis/core';
import { CALM_RADIUS, fillMissing, withoutNoise } from './field.ts';
import { imageTransform, orientedPoint, type Orientation } from './pointer.ts';
import { surfaceMatrix, surfacePoint, type SurfaceView } from './surface-view.ts';
import { DeviceRenderer } from './webgl.ts';

/** One frame as the 3D view draws it. The image is unrotated, row-major. */
export interface SurfaceFrame {
  width: number;
  height: number;
  /** For each pixel its height, 0 (floor) to 1 (top), and 1 if it is a hole, else 0. */
  heights: Float32Array<ArrayBuffer>;
  /** The picture in Clear, RGBA. */
  rgba: Uint8ClampedArray<ArrayBuffer>;
  orientation: Orientation;
}

/** In kelvin, for a camera whose noise is unknown: a tenth of what `differenceLimit` assumes. */
const UNKNOWN_NOISE = 0.1;
/** Standard deviations of the noise from which a detail starts to show, and shows in full. */
const DETAIL = [3.5, 5] as const;
/** Standard deviations of the noise that a pixel has to change by to follow at once. */
const CHANGE = 3;
/** The part of a smaller change that a frame takes over. */
const FOLLOW = 0.1;

const deviation = ({ noise }: SurfaceValues) => (noise > 0 ? noise : UNKNOWN_NOISE);

/** The certain values, and for every other pixel the mean of its neighbours. Null without any. */
function certainValues({ width, height, values, certain }: SurfaceValues) {
  if (!certain.includes(1)) return null;
  const field = Float32Array.from(values, (value, i) => (certain[i] ? value : 0));
  fillMissing(field, width, height, certain);
  return field;
}

/**
 * `field` without its noise. The image goes on mirrored beyond its border, so
 * that border and corners are averaged too.
 */
function smoothed(
  field: Float32Array<ArrayBuffer>,
  { width, height }: SurfaceValues,
  noise: number,
): Float32Array<ArrayBuffer> {
  const wide = width + 2 * CALM_RADIUS,
    tall = height + 2 * CALM_RADIUS;
  const mirrored = (at: number, size: number) => {
    const inside = at < 0 ? -at : at >= size ? 2 * (size - 1) - at : at;
    return Math.min(size - 1, Math.max(0, inside));
  };
  const columns = Array.from({ length: wide }, (_, x) => mirrored(x - CALM_RADIUS, width));
  const padded = new Float32Array(wide * tall);
  for (let y = 0; y < tall; y++) {
    const row = mirrored(y - CALM_RADIUS, height) * width;
    for (let x = 0; x < wide; x++) padded[y * wide + x] = field[row + columns[x]!]!;
  }
  const known = new Uint8Array(padded.length).fill(1);
  const calm = withoutNoise(padded, wide, tall, known, noise);
  const [from, to] = DETAIL;
  return field.map((value, i) => {
    const x = i % width,
      y = (i - x) / width;
    const smooth = calm[(y + CALM_RADIUS) * wide + x + CALM_RADIUS]!;
    // `withoutNoise` keeps a detail or drops it. A pixel near that limit would
    // jump up and down with its noise, so here a detail grows out of the ground.
    const off = value - smooth;
    const t = Math.min(1, Math.max(0, (Math.abs(off) / noise - from) / (to - from)));
    return smooth + off * t * t * (3 - 2 * t);
  });
}

/** What one frame's heights are made of: its certain values without their noise, or null. */
export function calmValues(input: SurfaceValues): Float32Array<ArrayBuffer> | null {
  const field = certainValues(input);
  return field && smoothed(field, input, deviation(input));
}

/** What the heights are made of. */
export interface SurfaceValues {
  width: number;
  height: number;
  /** What the colours show: temperatures, differences or peaks. */
  values: Float64Array;
  /** 1 for a pixel whose value makes its height; the others follow those around them. */
  certain: Uint8Array;
  /** The standard deviation of the values' noise, in kelvin; 0 when unknown. */
  noise: number;
}

/** The part of a change that a frame takes over; `limit` is the change that it follows at once. */
const followed = (change: number, limit: number) =>
  FOLLOW + (1 - FOLLOW) * Math.min(1, (change / limit) ** 2);

/** What the heights of one frame come from. */
interface Calm {
  values: Float32Array<ArrayBuffer> | null;
  range: TemperatureRange;
  /** The range follows the frames, so the next one may be held to it. */
  automatic: boolean;
}

/**
 * The values that heights are made of and the range they stand in, frame after
 * frame. What is left of the noise in one frame differs in the next, and a still
 * scene would tremble with it. So a change within the noise is followed slowly
 * and a larger one at once.
 */
export class CalmValues {
  private last: { frame: object; kind: string } | null = null;
  /** Up to the frame before, and with the last one. */
  private before: Calm | null = null;
  private now: Calm | null = null;

  /**
   * `frame` tells a new frame from the same one drawn again, which gives the
   * same values. `kind` says where the values come from and what they mean;
   * another one starts anew. An `automatic` range has the coldest and warmest
   * pixel as bounds, whose noise would move all heights together; a range that
   * the user holds is taken as it is.
   */
  next(
    frame: object,
    kind: string,
    input: SurfaceValues,
    range: TemperatureRange,
    automatic: boolean,
  ): Pick<Calm, 'values' | 'range'> {
    const key = `${kind}/${input.width}x${input.height}`;
    if (this.last?.kind !== key) this.before = null;
    else if (this.last.frame !== frame) this.before = this.now;
    this.last = { frame, kind: key };
    const limit = CHANGE * deviation(input);
    const calm = calmValues(input);
    const values = this.before?.values;
    this.now = {
      values:
        values && calm
          ? calm.map((value, i) => {
              const change = value - values[i]!;
              return values[i]! + change * followed(change, limit);
            })
          : calm,
      range:
        automatic && this.before?.automatic ? calmRange(this.before.range, range, limit) : range,
      automatic,
    };
    return this.now;
  }

  /** Forgets the frames so far. */
  clear() {
    this.last = this.before = this.now = null;
  }
}

/** Both bounds take over the same part, so the lower one always stays below the upper one. */
function calmRange(
  before: TemperatureRange,
  now: TemperatureRange,
  limit: number,
): TemperatureRange {
  const low = now.minCelsius - before.minCelsius,
    high = now.maxCelsius - before.maxCelsius;
  const share = followed(Math.max(Math.abs(low), Math.abs(high)), limit);
  return {
    minCelsius: before.minCelsius + low * share,
    maxCelsius: before.maxCelsius + high * share,
  };
}

/**
 * What the shader reads for each pixel: its height, which is the place of its
 * value in the colour range, held at the floor and the top outside it, and
 * whether it is a hole. Without `values` everything lies on the floor.
 */
export function surfaceHeights(
  values: Float32Array | null,
  { minCelsius, maxCelsius }: TemperatureRange,
  holes: ArrayLike<number>,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(holes.length * 2);
  for (let i = 0; i < holes.length; i++) {
    const place = values ? (values[i]! - minCelsius) / (maxCelsius - minCelsius) : 0;
    out[i * 2] = Math.min(1, Math.max(0, place));
    out[i * 2 + 1] = holes[i] ? 1 : 0;
  }
  return out;
}

/** The size of the image as presented, rotated. */
function presented({ width, height, orientation }: SurfaceFrame) {
  return orientation.rotation % 180 ? { width: height, height: width } : { width, height };
}

/**
 * Where points of the unrotated image, in image pixels, lie on the drawn
 * surface, in canvas pixels. A pixel's centre is at +0.5, and has its height.
 */
export function onSurface(
  frame: SurfaceFrame,
  view: SurfaceView,
  canvas: { width: number; height: number },
): (x: number, y: number) => { x: number; y: number } {
  const { width, height, heights, orientation } = frame;
  const matrix = surfaceMatrix(view, presented(frame), canvas);
  const between = (at: number, size: number) => {
    const inside = Math.min(size - 1, Math.max(0, at - 0.5));
    const first = Math.min(Math.max(0, size - 2), Math.floor(inside));
    return { first, second: Math.min(size - 1, first + 1), part: inside - first };
  };
  return (x, y) => {
    const [u, v] = [between(x, width), between(y, height)];
    const along = (row: number) =>
      heights[(row * width + u.first) * 2]! * (1 - u.part) +
      heights[(row * width + u.second) * 2]! * u.part;
    const z = along(v.first) * (1 - v.part) + along(v.second) * v.part;
    const at = orientedPoint({ x, y }, frame, orientation);
    return surfacePoint(matrix, canvas, [at.x, at.y, z]);
  };
}

/**
 * The surface stands on a grid of points in the presented image: the centres of
 * its pixels, its border, and the border again on the floor, which makes walls.
 */
const VERTEX = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D heights;
uniform vec2 origin, right, down; // from the presented image to the unrotated one
uniform ivec2 shown; // the size of the presented image
uniform mat4 view;
uniform float tall; // pixels of the image that the range is high, for the light
out vec2 point;
out vec3 normal;
out float wall; // 0 on the surface, more on the way down a wall

float heightAt(vec2 at) {
  vec2 pixel = floor(origin + at.x * right + at.y * down);
  return texelFetch(heights, clamp(ivec2(pixel), ivec2(0), textureSize(heights, 0) - 1), 0).r;
}
// How steep the surface is along an axis, from the pixels on both sides.
float slope(vec2 at, vec2 axis) {
  vec2 low = max(at - axis, vec2(0.5)), high = min(at + axis, vec2(shown) - 0.5);
  float apart = dot(high - low, axis);
  return apart > 0.0 ? (heightAt(high) - heightAt(low)) * tall / apart : 0.0;
}
void main() {
  // Two triangles for each cell of the grid.
  ivec2 corners[6] = ivec2[6](ivec2(0, 0), ivec2(0, 1), ivec2(1, 0),
                              ivec2(1, 0), ivec2(0, 1), ivec2(1, 1));
  int cell = gl_VertexID / 6;
  ivec2 at = ivec2(cell % (shown.x + 3), cell / (shown.x + 3)) + corners[gl_VertexID % 6];
  point = clamp(vec2(at) - 1.5, vec2(0.0), vec2(shown));
  bool foot = any(equal(at, ivec2(0))) || any(equal(at, shown + 3));
  wall = foot ? 1.0 : 0.0;
  // y points down in the image and away from the viewer on the surface.
  normal = vec3(-slope(point, vec2(1.0, 0.0)), slope(point, vec2(0.0, 1.0)), 1.0);
  gl_Position = view * vec4(point, foot ? 0.0 : heightAt(point), 1.0);
}`;

/** Level ground has exactly the colours of the flat picture. */
const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D heights;
uniform sampler2D blocks; // the picture in Clear
uniform vec2 origin, right, down;
uniform vec3 light; // towards it
in vec2 point;
in vec3 normal;
in float wall;
out vec4 colour;
void main() {
  ivec2 pixel = clamp(ivec2(floor(origin + point.x * right + point.y * down)),
                      ivec2(0), textureSize(heights, 0) - 1);
  if (texelFetch(heights, pixel, 0).g > 0.0) discard;
  vec3 paint = texelFetch(blocks, pixel, 0).rgb;
  // How much light a place gets, compared with level ground.
  float lit = max(0.0, dot(normalize(normal), light)) / light.z;
  if (!gl_FrontFacing) paint *= 0.25;
  else if (wall > 0.0) paint *= 0.45;
  else if (lit < 1.0) paint *= mix(0.4, 1.0, lit);
  // White, not a stronger colour: it also shows the shape of black peaks.
  else paint = mix(paint, vec3(1.0), 0.25 * (lit - 1.0) / (1.0 / light.z - 1.0));
  colour = vec4(paint, 1.0);
}`;

/** Towards the light as the viewer sees it, from the left: right, away and up. */
const LIGHT = [-0.64, 0.1, 0.76] as const;

/** Draws frames as a surface, seen from the `SurfaceView` it is given. */
export class SurfaceRenderer extends DeviceRenderer<SurfaceFrame, SurfaceView> {
  constructor(canvas: HTMLCanvasElement, onLost: () => void) {
    super(canvas, onLost, {
      vertex: VERTEX,
      fragment: FRAGMENT,
      textures: ['heights', 'blocks'],
      solid: true,
    });
  }

  protected override upload({ width, height, heights, rgba }: SurfaceFrame) {
    this.texture('heights', 'RG32F', width, height, heights);
    this.texture('blocks', 'RGBA8', width, height, rgba);
  }

  protected override render(frame: SurfaceFrame, view: SurfaceView) {
    const { gl } = this;
    const shown = presented(frame);
    const { origin, right, down } = imageTransform(frame, frame.orientation);
    gl.uniform2f(this.uniform('origin'), ...origin);
    gl.uniform2f(this.uniform('right'), ...right);
    gl.uniform2f(this.uniform('down'), ...down);
    gl.uniform2i(this.uniform('shown'), shown.width, shown.height);
    // As if half as tall: otherwise what is left of the noise takes all the light and shade.
    gl.uniform1f(this.uniform('tall'), 0.5 * view.height * Math.max(shown.width, shown.height));
    gl.uniformMatrix4fv(this.uniform('view'), false, surfaceMatrix(view, shown, this.canvas));
    // The light stays with the viewer, or hills would look like hollows from the other side.
    const angle = (view.turn * Math.PI) / 180;
    const [x, y, z] = LIGHT;
    const [cos, sin, length] = [Math.cos(angle), Math.sin(angle), Math.hypot(...LIGHT)];
    gl.uniform3f(
      this.uniform('light'),
      (x * cos + y * sin) / length,
      (y * cos - x * sin) / length,
      z / length,
    );
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6 * (shown.width + 3) * (shown.height + 3));
  }
}
