// What the pictures that the graphics device draws share, Sharp and the 3D
// surface: the context and its loss, the program and textures, and the canvas
// on the page. docs/features/ui-technical.md#pictures-on-the-graphics-device

/**
 * Only a real graphics processor: software WebGL would hold up the page, the
 * camera and a recording with it.
 */
const CONTEXT: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  failIfMajorPerformanceCaveat: true,
};

/** Why `view` is disabled without the GPU support it needs. */
export const noWebGl2 = (view: string) =>
  `${view} needs WebGL 2 on a graphics processor, which this browser or computer does not offer.`;

function release(gl: WebGL2RenderingContext) {
  gl.getExtension('WEBGL_lose_context')?.loseContext();
}

/** Whether the pictures here can be offered. Tries a context and releases it. */
export function webGl2Available(): boolean {
  if (typeof WebGL2RenderingContext === 'undefined') return false;
  const gl = document.createElement('canvas').getContext('webgl2', CONTEXT);
  if (!gl) return false;
  release(gl);
  return true;
}

/** A texture's format: its texels' type and how many numbers each has. */
type TextureFormat = 'RGBA32F' | 'RG32F' | 'RGBA8';

/**
 * Draws frames on `canvas`, which belongs to it and cannot be used again after
 * `dispose`. The constructor throws when the graphics device does not start.
 */
export abstract class DeviceRenderer<
  Frame extends { width: number; height: number } = { width: number; height: number },
  Place = unknown,
> {
  protected canvas: HTMLCanvasElement;
  protected gl: WebGL2RenderingContext;
  private lost: () => void;
  private program: WebGLProgram;
  private vertices: WebGLVertexArrayObject;
  /** Each stays bound to the unit of its place here. */
  private textures: { name: string; texture: WebGLTexture }[];
  private frame: Frame | null = null;

  /**
   * `onLost` hears when the browser takes the graphics device away; `dispose`
   * is then due. `textures` names the samplers of the shaders; with `solid` the
   * picture has depth and smooth outlines.
   */
  constructor(
    canvas: HTMLCanvasElement,
    onLost: () => void,
    source: { vertex: string; fragment: string; textures: readonly string[]; solid?: boolean },
  ) {
    const { solid = false } = source;
    const gl = canvas.getContext('webgl2', { ...CONTEXT, depth: solid, antialias: solid });
    if (!gl) throw new Error('WebGL 2 is unavailable.');
    this.canvas = canvas;
    this.gl = gl;
    this.lost = onLost;
    canvas.addEventListener('webglcontextlost', this.lost);
    try {
      this.program = this.link(source.vertex, source.fragment);
      this.vertices = gl.createVertexArray();
      gl.useProgram(this.program);
      gl.bindVertexArray(this.vertices);
      if (solid) gl.enable(gl.DEPTH_TEST);
      this.textures = source.textures.map((name, unit) => {
        const texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        for (const [key, value] of [
          [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
          [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
          [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
          [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
        ] as const)
          gl.texParameteri(gl.TEXTURE_2D, key, value);
        gl.uniform1i(this.uniform(name), unit);
        return { name, texture };
      });
      if (gl.isContextLost()) throw new Error('The graphics device was lost.');
    } catch (e) {
      canvas.removeEventListener('webglcontextlost', this.lost);
      release(gl);
      throw e;
    }
  }

  private link(vertex: string, fragment: string): WebGLProgram {
    const { gl } = this;
    const program = gl.createProgram();
    const shaders = (
      [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment],
      ] as const
    ).map(([type, source]) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('The graphics device was lost.');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    if (gl.isContextLost()) throw new Error('The graphics device was lost.');
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(
        [gl.getProgramInfoLog(program), ...shaders.map((s) => gl.getShaderInfoLog(s))]
          .map((log) => log?.trim())
          .filter(Boolean)
          .join(' ') || 'The graphics program did not link.',
      );
    // The program keeps them for as long as it lives.
    for (const shader of shaders) gl.deleteShader(shader);
    return program;
  }

  protected uniform(name: string) {
    return this.gl.getUniformLocation(this.program, name);
  }

  /** Uploads the texture `name`. */
  protected texture(
    name: string,
    format: TextureFormat,
    width: number,
    height: number,
    data: Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer> | Uint8ClampedArray<ArrayBuffer>,
  ) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + this.textures.findIndex((t) => t.name === name));
    gl.texImage2D(
      ...([gl.TEXTURE_2D, 0, gl[format], width, height, 0] as const),
      format === 'RG32F' ? gl.RG : gl.RGBA,
      format === 'RGBA8' ? gl.UNSIGNED_BYTE : gl.FLOAT,
      // WebGL takes a Uint8Array for bytes; this is a view of the same ones.
      data instanceof Uint8ClampedArray
        ? new Uint8Array(data.buffer, data.byteOffset, data.length)
        : data,
    );
  }

  /** Uploads the frame's textures. */
  protected abstract upload(frame: Frame): void;
  /** Draws the uploaded frame over the whole canvas. */
  protected abstract render(frame: Frame, place: Place): void;

  /**
   * Draws `frame`, uploading it unless it is the one drawn last, over the whole
   * canvas. Throws when the graphics device does not take it.
   */
  draw(frame: Frame, place: Place) {
    const { gl } = this;
    if (frame !== this.frame) {
      const { width, height } = frame;
      this.upload(frame);
      // A refused texture leaves an old or empty picture without a word. Asking
      // makes the page wait for the device, so only for textures of a new size.
      if (width !== this.frame?.width || height !== this.frame.height) {
        const error = gl.getError();
        if (gl.isContextLost()) throw new Error('The graphics device was lost.');
        if (error !== gl.NO_ERROR)
          throw new Error(`The graphics device refused a picture of ${width} × ${height} pixels.`);
      }
      this.frame = frame;
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.render(frame, place);
  }

  /** Frees the graphics memory and the context at once, not when the canvas is collected. */
  dispose() {
    const { gl } = this;
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    for (const { texture } of this.textures) gl.deleteTexture(texture);
    gl.deleteVertexArray(this.vertices);
    gl.deleteProgram(this.program);
    release(gl);
  }
}

/** Where a picture lies on the page, as CSS lengths, and the size of its bitmap. */
export interface PicturePlace {
  style: { left: string; top: string; width: string; height: string };
  width: number;
  height: number;
}

/**
 * The life of a `DeviceRenderer` on the page. It starts with the first frame,
 * on a canvas of its own, and ends when there is none to draw. After a failure
 * `onStopped` hears why, and it is not tried again until it is chosen again.
 */
export class DevicePicture<Frame extends { width: number; height: number }, Place> {
  /** The picture of the last frame; null when it has none or another view is on. */
  frame: Frame | null = null;
  /** The choice it was last drawn for, and the one it failed for. */
  private choice: object | null = null;
  private failed: object | null = null;
  private running: { canvas: HTMLCanvasElement; renderer: DeviceRenderer<Frame, Place> } | null =
    null;
  private options: {
    /** The view's name and what is on screen without it, for the messages. */
    name: string;
    fallback: string;
    className: string;
    start: (canvas: HTMLCanvasElement, onLost: () => void) => DeviceRenderer<Frame, Place>;
    /** Puts a new canvas on the page. */
    insert: (canvas: HTMLCanvasElement) => void;
    onStopped: ((message: string) => void) | undefined;
  };
  constructor(options: DevicePicture<Frame, Place>['options']) {
    this.options = options;
  }

  /**
   * Forgets the last frame. Whether the next one is to be drawn here: when it is
   * `chosen` and has not failed since. `choice` is what the user chose; another
   * object is another choice, even if no frame was drawn in between.
   */
  next(chosen: boolean, choice: object): boolean {
    this.frame = null;
    this.choice = choice;
    if (!chosen) this.failed = null;
    return chosen && this.failed !== choice;
  }

  /** Draws the frame, or releases the graphics device when there is none. */
  draw(at: PicturePlace, place: Place) {
    if (!this.frame) {
      this.stop();
      return;
    }
    try {
      this.running ??= this.start();
      const { canvas, renderer } = this.running;
      Object.assign(canvas.style, at.style);
      if (canvas.width !== at.width) canvas.width = at.width;
      if (canvas.height !== at.height) canvas.height = at.height;
      if (at.width && at.height) renderer.draw(this.frame, place);
    } catch (e) {
      this.fail(`could not start: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private start() {
    // A new canvas each time: one whose context was released never gets another.
    const canvas = document.createElement('canvas');
    canvas.className = this.options.className;
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, { position: 'absolute', pointerEvents: 'none', margin: '0' });
    const renderer = this.options.start(canvas, () =>
      this.fail('stopped: the graphics device was lost.'),
    );
    this.options.insert(canvas);
    return { canvas, renderer };
  }

  private fail(what: string) {
    this.dispose();
    this.failed = this.choice;
    const { name, fallback, onStopped } = this.options;
    onStopped?.(`${name} ${what} The view is back to ${fallback}.`);
  }

  private stop() {
    this.running?.renderer.dispose();
    this.running?.canvas.remove();
    this.running = null;
  }

  /** Releases the graphics device; a frame drawn later starts it again. */
  dispose() {
    this.frame = null;
    this.stop();
  }
}
