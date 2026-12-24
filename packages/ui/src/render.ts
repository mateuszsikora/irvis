import {
  analyze,
  geometry,
  initialAnalysis,
  type AnalysisSettings,
  type Reading,
} from './measurements.ts';
import { drawOverlay, type Overlay } from './overlay.ts';
import {
  autoRange,
  exportSnapshot,
  type JsonValue,
  type ThermalFrame,
  type SnapshotOptions,
  correctFrame,
  temperatureCorrection,
  correctionFor,
  cameraCorrection,
  settingsFromCamera,
  evaluateAlarms,
  paintIsotherms,
  formatTemperature,
  type AlarmState,
  decodeYuyvRaw,
  reconstructPlanar,
  renderPalette,
  toCelsiusArray,
  type CameraProfile,
  type CameraStateSnapshot,
  type RawFrame,
  type VideoMode,
  type TemperatureRange,
  type PaletteId,
  yuv420ToRgba,
  yuyvToRgba,
} from '@irvis/core';

export interface ViewSettings {
  palette: PaletteId;
  range: TemperatureRange | null;
  locked: boolean;
  rotation: number;
  mirrorX: boolean;
  mirrorY: boolean;
  smooth: boolean;
  uncertain: boolean;
  gain: string;
  analysis?: AnalysisSettings;
  receivedAt?: number;
  captureMetadata?: Pick<SnapshotOptions, 'profile' | 'fps' | 'path'>;
  /** Identity of the frame source; a new source starts without alarm hysteresis. */
  alarmGeneration?: number;
}

/** The viewer's display before the user changes anything. */
export const initialSettings: ViewSettings = {
  palette: 'iron',
  range: null,
  locked: false,
  rotation: 0,
  mirrorX: false,
  mirrorY: false,
  smooth: false,
  uncertain: false,
  gain: 'high',
  analysis: initialAnalysis,
};

/** Shown while a frame's camera emissivity or reflected temperature is unknown. */
export const CAMERA_CORRECTION_UNKNOWN =
  'Camera correction could not be read. Readings are shown as the camera reported them; Host correction is not applied.';

/**
 * False when `cameraCorrection` rejects the state, e.g. when a failed USB read
 * left `emissivity` or `reflected-temperature` as `unknown`. Host correction
 * relative to such a state would guess the camera's correction.
 */
function cameraCorrectionKnown(state: CameraStateSnapshot): boolean {
  try {
    cameraCorrection(state);
    return true;
  } catch {
    return false;
  }
}

/** Mutable frame state belongs to the canvas subscription, never React state. */
export class FrameRenderer {
  range: TemperatureRange = { minCelsius: 20, maxCelsius: 40 };
  private recorded: { frame: ThermalFrame; options: SnapshotOptions; receivedAt: number } | null =
    null;
  private marks: Overlay | null = null;
  private readouts: HTMLElement | undefined;
  private onAlarm: ((active: boolean) => void) | undefined;
  private alarmGeneration: number | undefined;
  private alarmState: AlarmState | null = null;
  private source: HTMLCanvasElement;
  private canvas: HTMLCanvasElement;
  private scale: HTMLCanvasElement;
  private bounds: HTMLElement;
  private warning: HTMLElement;
  private overlay: HTMLCanvasElement | undefined;
  /**
   * `canvas` gets the picture at the image's own resolution. `overlay`, when
   * given, is a canvas laid over it on screen, where `redrawOverlay` draws the
   * measurements at screen resolution.
   */
  constructor(
    canvas: HTMLCanvasElement,
    scale: HTMLCanvasElement,
    bounds: HTMLElement,
    warning: HTMLElement,
    readouts?: HTMLElement,
    onAlarm?: (active: boolean) => void,
    overlay?: HTMLCanvasElement,
  ) {
    this.overlay = overlay;
    this.readouts = readouts;
    this.onAlarm = onAlarm;
    this.canvas = canvas;
    this.scale = scale;
    this.bounds = bounds;
    this.warning = warning;
    this.source = document.createElement('canvas');
  }
  /**
   * Draws a frame and returns the values its readings show: none when the
   * frame cannot be converted, null for a mode without temperature data.
   */
  draw(
    input: RawFrame,
    profile: CameraProfile,
    mode: VideoMode,
    settings: ViewSettings,
  ): Reading[] | null {
    this.recorded = null;
    this.marks = null;
    if (settings.alarmGeneration !== this.alarmGeneration) {
      this.alarmState = null;
      this.alarmGeneration = settings.alarmGeneration;
    }
    if (input.kind !== 'thermal' && !mode.layout) {
      this.drawImage(input, settings);
      return null;
    }
    const selectedConversion = profile.conversions.find(
      (c) =>
        c.gain ===
        (input.kind === 'yuyv'
          ? (input.cameraState?.values['gain'] ??
            (input.cameraState?.origin === 'camera' ? 'unknown' : settings.gain))
          : settings.gain),
    );
    const conversion = selectedConversion?.conversion;
    if (input.kind !== 'thermal' && (!conversion || !mode.layout)) {
      this.warning.textContent = 'No verified conversion for this mode. Readings unavailable.';
      this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.redrawOverlay();
      this.bounds.textContent = 'Readings unavailable';
      if (this.readouts) this.readouts.textContent = '';
      this.alarmState = null;
      this.onAlarm?.(false);
      return [];
    }
    let decoded =
      input.kind === 'thermal'
        ? input.frame
        : input.kind === 'yuyv'
          ? {
              width: input.width,
              height: mode.layout!.thermal.rows,
              raw: decodeYuyvRaw(input, mode.layout!.thermal),
              uncertain: null,
            }
          : (input.reconstructed ?? reconstructPlanar(input, { thermal: mode.layout!.thermal }));
    let celsius = toCelsiusArray(
      decoded.raw,
      input.kind === 'thermal' ? input.frame.conversion : conversion!,
    );
    let outsideRange = false;
    if (input.kind !== 'thermal' && selectedConversion) {
      const { minCelsius, maxCelsius } = selectedConversion;
      if (minCelsius !== undefined || maxCelsius !== undefined) {
        const uncertain = decoded.uncertain?.slice() ?? new Uint8Array(decoded.raw.length);
        for (let i = 0; i < celsius.length; i++) {
          const value = celsius[i]!;
          if (
            (minCelsius !== undefined && value < minCelsius) ||
            (maxCelsius !== undefined && value > maxCelsius)
          ) {
            uncertain[i] = 1;
            outsideRange = true;
          }
        }
        if (outsideRange) decoded = { ...decoded, uncertain };
      }
    }
    const frameState =
      input.kind === 'thermal'
        ? input.frame.cameraState
        : input.kind === 'yuyv'
          ? input.cameraState
          : undefined;
    // The camera's readings stay usable; only a correction relative to them is blocked.
    const correctionUnknown = frameState !== undefined && !cameraCorrectionKnown(frameState);
    const analysis = settings.analysis;
    if (analysis && !correctionUnknown) {
      if (input.kind === 'thermal')
        celsius = correctFrame(
          input.frame,
          analysis.correction ?? settingsFromCamera(input.frame.cameraState),
        );
      else if (analysis.correction)
        celsius = celsius.map(
          input.kind === 'yuyv' && input.cameraState
            ? correctionFor(analysis.correction, input.cameraState)
            : temperatureCorrection(analysis.correction),
        );
    }
    const image = { ...decoded, celsius };
    const result = analysis ? analyze(image, analysis) : null;
    if (this.readouts) this.readouts.textContent = result?.text ?? '';
    this.alarmState = evaluateAlarms(
      celsius,
      decoded.uncertain,
      {
        highCelsius: analysis?.alarm ? analysis.threshold : null,
        lowCelsius: null,
        hysteresis: 0.5,
      },
      this.alarmState,
    );
    this.onAlarm?.(this.alarmState.high.active);
    const automatic = autoRange(image);
    if (settings.range) this.range = settings.range;
    else if (!settings.locked && automatic) this.range = automatic;
    const expected = profile.sensor.ranges.find((r) => r.gain === settings.gain);
    const readingsWarning = !automatic
      ? 'No certain temperature readings.'
      : expected &&
          (automatic.minCelsius < expected.minCelsius || automatic.maxCelsius > expected.maxCelsius)
        ? 'Data look inconsistent with the declared camera mode. Check gain and factory settings.'
        : outsideRange
          ? 'Readings outside this sensor range are uncertain and excluded from measurements.'
          : '';
    this.warning.textContent = correctionUnknown
      ? [CAMERA_CORRECTION_UNKNOWN, readingsWarning].filter(Boolean).join(' ')
      : readingsWarning;
    const rgba = renderPalette(celsius, this.range, settings.palette);
    if (analysis?.isotherm)
      paintIsotherms(rgba, celsius, decoded.uncertain, [
        { kind: 'above', celsius: analysis.threshold, color: [255, 0, 0] },
      ]);
    const selected = analysis?.objects.find((o) => o.id === analysis.selected && o.kind === 'Area');
    if (analysis?.highlight && selected) {
      const { area } = geometry(selected, image);
      const grey = renderPalette(celsius, this.range, 'white-hot');
      for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width; x++) {
          if (x < area.x || x >= area.x + area.width || y < area.y || y >= area.y + area.height) {
            const i = (y * image.width + x) * 4;
            rgba.set(grey.subarray(i, i + 4), i);
          }
        }
    }
    if (settings.uncertain && decoded.uncertain)
      for (let i = 0; i < decoded.uncertain.length; i++) {
        if (decoded.uncertain[i]) rgba.set([255, 0, 255, 255], i * 4);
      }
    this.source.width = decoded.width;
    this.source.height = decoded.height;
    this.source
      .getContext('2d')
      ?.putImageData(new ImageData(rgba, decoded.width, decoded.height), 0, 0);
    if (analysis && result)
      this.marks = {
        image: { width: image.width, height: image.height },
        orientation: {
          rotation: settings.rotation,
          mirrorX: settings.mirrorX,
          mirrorY: settings.mirrorY,
        },
        shapes: analysis.objects
          .filter((o) => o.kind !== 'Point')
          .map((o) => ({
            kind: o.kind as 'Line' | 'Area',
            ...geometry(o, image),
            selected: o.id === analysis.selected,
          })),
        markers: result.markers.map((m) => ({
          ...m,
          // A marker of the selected object is green, like its shape.
          selected: m.object !== undefined && m.object === analysis.selected,
        })),
      };
    this.present(decoded.width, decoded.height, settings);
    this.redrawOverlay();
    this.scale.width = 256;
    this.scale.height = 1;
    const values = Float64Array.from(
      { length: 256 },
      (_, i) => this.range.minCelsius + (i / 255) * (this.range.maxCelsius - this.range.minCelsius),
    );
    this.scale
      .getContext('2d')
      ?.putImageData(
        new ImageData(renderPalette(values, this.range, settings.palette), 256, 1),
        0,
        0,
      );
    const thermal: ThermalFrame =
      input.kind === 'thermal'
        ? input.frame
        : {
            ...decoded,
            timestamp: input.timestamp,
            conversion: conversion!,
            cameraState:
              input.kind === 'yuyv' && input.cameraState
                ? input.cameraState
                : { origin: 'assumed', values: {} },
          };
    this.recorded = {
      receivedAt: settings.receivedAt ?? thermal.timestamp,
      frame: structuredClone(thermal),
      options: {
        profile: settings.captureMetadata?.profile ?? {
          id: profile.id,
          version: profile.version,
          name: profile.name,
        },
        fps: settings.captureMetadata?.fps ?? mode.fps,
        path:
          settings.captureMetadata?.path ??
          (input.kind === 'yuv420' || (input.kind === 'thermal' && thermal.uncertain)
            ? 'reconstructed'
            : 'exact'),
        viewState: {
          palette: settings.palette,
          range: { ...this.range },
          // null: no Host correction and the camera's own is unknown, so nothing to restore.
          correction: analysis?.correction
            ? { ...analysis.correction }
            : correctionUnknown
              ? null
              : { ...settingsFromCamera(thermal.cameraState) },
          unit: analysis?.unit ?? 'C',
          rotation: settings.rotation,
          mirrorX: settings.mirrorX,
          mirrorY: settings.mirrorY,
          analysis: JSON.parse(JSON.stringify(analysis ?? null)) as JsonValue,
        },
      },
    };
    this.bounds.textContent = `${formatTemperature(this.range.minCelsius, analysis?.unit ?? 'C')} — ${formatTemperature(this.range.maxCelsius, analysis?.unit ?? 'C')}`;
    return result?.readings ?? [];
  }
  /**
   * A frame of a mode without temperature data: the camera's picture, oriented
   * as set, with no readings, alarm, photo or recording frame.
   */
  private drawImage(input: Exclude<RawFrame, { kind: 'thermal' }>, settings: ViewSettings) {
    const rgba = input.kind === 'yuyv' ? yuyvToRgba(input) : yuv420ToRgba(input);
    this.source.width = input.width;
    this.source.height = input.height;
    this.source
      .getContext('2d')
      ?.putImageData(new ImageData(rgba, input.width, input.height), 0, 0);
    this.present(input.width, input.height, settings);
    this.redrawOverlay();
    this.warning.textContent = '';
    this.bounds.textContent = 'No temperature data';
    if (this.readouts) this.readouts.textContent = '';
    this.alarmState = null;
    this.onAlarm?.(false);
  }
  /** Draws the source canvas onto the visible one, rotated, mirrored and smoothed as set. */
  private present(width: number, height: number, settings: ViewSettings) {
    const quarter = settings.rotation % 180 !== 0;
    this.canvas.width = quarter ? height : width;
    this.canvas.height = quarter ? width : height;
    const ctx = this.canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = settings.smooth;
      ctx.translate(this.canvas.width / 2, this.canvas.height / 2);
      ctx.rotate((settings.rotation * Math.PI) / 180);
      ctx.scale(settings.mirrorX ? -1 : 1, settings.mirrorY ? -1 : 1);
      ctx.drawImage(this.source, -width / 2, -height / 2);
    }
    this.canvas.style.imageRendering = settings.smooth ? 'auto' : 'pixelated';
  }
  /**
   * Where the overlay canvas goes, measured from the page: the part of the
   * picture (the visible canvas's content after `object-fit: contain`) that
   * its scrolling parent shows, in the parent's content pixels, and where the
   * whole picture lies on the overlay's bitmap. Kept until `relayoutOverlay`,
   * or until the picture's size or `devicePixelRatio` changes.
   */
  private layout: {
    picture: string;
    ratio: number;
    left: number;
    top: number;
    width: number;
    height: number;
    placement: { left: number; top: number; scale: number };
  } | null = null;
  private measureOverlay(overlay: HTMLCanvasElement, parent: HTMLElement) {
    const ratio = window.devicePixelRatio || 1;
    const box = this.canvas.getBoundingClientRect();
    const outer = parent.getBoundingClientRect();
    const fit = Math.min(box.width / this.canvas.width, box.height / this.canvas.height);
    const picture = {
      left:
        box.left -
        outer.left -
        parent.clientLeft +
        parent.scrollLeft +
        (box.width - this.canvas.width * fit) / 2,
      top:
        box.top -
        outer.top -
        parent.clientTop +
        parent.scrollTop +
        (box.height - this.canvas.height * fit) / 2,
      width: this.canvas.width * fit,
      height: this.canvas.height * fit,
    };
    // Only what the parent shows gets a bitmap: at 200% most of the picture is scrolled away.
    const left = Math.max(picture.left, parent.scrollLeft),
      top = Math.max(picture.top, parent.scrollTop);
    const right = Math.min(picture.left + picture.width, parent.scrollLeft + parent.clientWidth),
      bottom = Math.min(picture.top + picture.height, parent.scrollTop + parent.clientHeight);
    const width = Math.max(0, Math.round((right - left) * ratio)),
      height = Math.max(0, Math.round((bottom - top) * ratio));
    this.layout = {
      picture: `${this.canvas.width}x${this.canvas.height}`,
      ratio,
      left,
      top,
      width,
      height,
      placement: {
        left: (picture.left - left) * ratio,
        top: (picture.top - top) * ratio,
        scale: (Number.isFinite(fit) ? fit : 0) * ratio,
      },
    };
    Object.assign(overlay.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width / ratio}px`,
      height: `${height / ratio}px`,
    });
    if (overlay.width !== width) overlay.width = width;
    if (overlay.height !== height) overlay.height = height;
  }
  /**
   * Measures the overlay's place again and redraws it. Call it when the
   * picture's box, its parent's scroll position or size, or the screen's
   * `devicePixelRatio` changes without a new frame.
   */
  relayoutOverlay() {
    this.layout = null;
    this.redrawOverlay();
  }
  /**
   * Draws the last frame's measurements on the overlay canvas, over the
   * picture as the page lays it out, at the screen's device pixels; see
   * `measureOverlay`. Runs after every draw.
   */
  redrawOverlay() {
    const overlay = this.overlay;
    const parent = overlay?.parentElement;
    if (!overlay || !parent) return;
    const ratio = window.devicePixelRatio || 1;
    if (
      !this.layout ||
      this.layout.ratio !== ratio ||
      this.layout.picture !== `${this.canvas.width}x${this.canvas.height}`
    )
      this.measureOverlay(overlay, parent);
    const layout = this.layout!;
    if (!layout.width || !layout.height) return;
    const ctx = overlay.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const marks = this.marks;
    if (!marks || !layout.placement.scale) return;
    // A label is 12 CSS pixels tall at any zoom.
    // Labels stay inside the part of the picture on screen, the overlay itself.
    drawOverlay(ctx, marks, {
      ...layout.placement,
      unit: 1.5 * ratio,
      labels: { left: 0, top: 0, width: layout.width, height: layout.height },
    });
  }
  /**
   * Draws the last frame on `target` for an export: the picture `factor` times
   * larger, smoothed or not, and then, if `measurements`, the measurements at
   * that size, so they stay sharp. At 1× they look as on a picture of the
   * sensor's size; larger factors scale them with the picture.
   */
  exportFrame(target: HTMLCanvasElement, factor: number, smooth: boolean, measurements: boolean) {
    target.width = this.canvas.width * factor;
    target.height = this.canvas.height * factor;
    const ctx = target.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is unavailable.');
    ctx.imageSmoothingEnabled = smooth;
    ctx.drawImage(this.canvas, 0, 0, target.width, target.height);
    if (measurements && this.marks)
      drawOverlay(ctx, this.marks, { left: 0, top: 0, scale: factor, unit: factor });
  }
  recordingFrame() {
    return this.recorded;
  }
  /**
   * The last frame as a one-frame .irvis snapshot: its temperatures as they
   * came, unrotated, with the display and the measurements in its view state.
   */
  captureSnapshot(): Promise<Uint8Array> {
    const recorded = this.recorded;
    if (!recorded) throw new Error('No rendered thermal frame is available.');
    return exportSnapshot(recorded.frame, recorded.options);
  }
}
