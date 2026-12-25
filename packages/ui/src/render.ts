import {
  analyze,
  geometry,
  initialAnalysis,
  type AnalysisSettings,
  type Reading,
} from './measurements.ts';
import { drawOverlay, type LineTrace, type Overlay } from './overlay.ts';
import { pixelAt, sampleAt } from './line-profile.ts';
import { contourLevels, PIXEL, SharpRenderer, type ContourStep, type SharpFrame } from './sharp.ts';
import { noiseGain } from './field.ts';
import type { Placement } from './pointer.ts';
import {
  CalmValues,
  onSurface,
  surfaceHeights,
  SurfaceRenderer,
  type SurfaceFrame,
} from './surface.ts';
import { FIRST_VIEW, type SurfaceView } from './surface-view.ts';
import { DevicePicture } from './webgl.ts';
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
  formatTemperatureDifference,
  certainReadings,
  differenceFrom,
  differenceLimit,
  differenceRange,
  isothermMask,
  measureFrame,
  raisePeaks,
  type AlarmState,
  type CelsiusImage,
  type Conversion,
  type Isotherm,
  type LineProfile,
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
  uncertain: boolean;
  gain: string;
  analysis?: AnalysisSettings;
  receivedAt?: number;
  captureMetadata?: Pick<SnapshotOptions, 'profile' | 'fps' | 'path'>;
  /** Identity of the frame source; a new source starts without alarm hysteresis. */
  alarmGeneration?: number;
}

/**
 * What the colours of the live picture mean: each pixel's temperature, its
 * change since a reference frame, or its highest temperature so far.
 */
export type ColourMode = 'temperature' | 'difference' | 'peak';

/**
 * Passed to `draw` beside `ViewSettings`, never as a part of them: photos,
 * recordings and exports copy the settings, and they are always Temperature.
 */
export interface Colours {
  mode: ColourMode;
  /**
   * Another value starts the reference or the peaks again from the frame being
   * drawn. It has to change with the frame source: `alarmGeneration` does not
   * tell one, because Stop raises it too.
   */
  start: string;
}

const TEMPERATURE: Colours = { mode: 'temperature', start: '' };

/** How the image's pixels become the screen's. */
export type Rendering = 'clear' | 'smooth' | 'sharp';

/**
 * What only the screen shows. Passed to `draw` beside `ViewSettings` for the
 * same reason as `Colours`: photos, recordings and exports never depend on it.
 */
export interface Display {
  rendering: Rendering;
  /** Drawn in Sharp only. */
  contours: ContourStep;
  /** The 3D surface instead of the flat picture, which keeps the two above for later. */
  surface?: boolean;
}

export const initialDisplay: Display = { rendering: 'clear', contours: 0 };

/** Shown when Difference has nothing to colour although the frame has readings. */
export const NO_DIFFERENCE =
  'No pixel has a certain reading both now and in the reference frame. Take a new reference.';

/**
 * Values in a camera state that say nothing about its readings: the desktop's
 * command counter, the camera's own palette, and its internal temperature,
 * which is read about once a second.
 */
const NOT_READINGS = new Set(['command-generation', 'usb-pseudo_color', 'usb-cur_vtemp']);

/** A JSON text that changes when the readings of an unchanged scene could change. */
function readingsKey(
  source: { profile: CameraProfile; mode: VideoMode },
  image: { width: number; height: number },
  gain: string | undefined,
  state: CameraStateSnapshot | undefined,
  analysis: AnalysisSettings | undefined,
): string {
  const host = analysis?.correction;
  return JSON.stringify([
    source.profile.id,
    source.profile.version,
    source.mode.id,
    image.width,
    image.height,
    gain,
    Object.entries(state?.values ?? {})
      .filter(([id]) => !NOT_READINGS.has(id))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
    host ? [host.emissivity, host.reflectedCelsius, host.offsetKelvin] : null,
  ]);
}

/** The viewer's display before the user changes anything. */
export const initialSettings: ViewSettings = {
  palette: 'iron',
  range: null,
  locked: false,
  rotation: 0,
  mirrorX: false,
  mirrorY: false,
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
  /** The range of temperatures, which photos and recordings store in every colour mode. */
  range: TemperatureRange = { minCelsius: 20, maxCelsius: 40 };
  /** The range last shown in Temperature or Peak hold; Lock scale holds it. */
  private shownRange = this.range;
  private locked = false;
  /** The reference readings or the peaks, NaN without one; null in Temperature. */
  private compared: { key: string; conversion: Conversion; readings: Float64Array } | null = null;
  private recorded: { frame: ThermalFrame; options: SnapshotOptions; receivedAt: number } | null =
    null;
  private marks: Overlay | null = null;
  /** The last frame's lines by id, as its readings measured them. */
  private lines: ReadonlyMap<number, LineProfile> = new Map();
  /** The line marked on the overlay, and the place pointed at; see `followLine`. */
  private followed: { line: number | null; at: number | null } = { line: null, at: null };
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
  private sharp: DevicePicture<SharpFrame, Placement>;
  /** Null when the renderer was given no place for it. */
  private surface: DevicePicture<SurfaceFrame, SurfaceView> | null;
  private surfaceHost: HTMLElement | undefined;
  private surfaceView = FIRST_VIEW;
  /** Where the heights come from; kept from frame to frame. */
  private calm = new CalmValues();
  /**
   * `canvas` gets the picture at the image's own resolution. `overlay`, when
   * given, is a canvas laid over it on screen, where `redrawOverlay` draws the
   * measurements at screen resolution; Sharp needs it too. `onSharpStopped`
   * hears why Sharp did not start or stopped; Clear is then on screen.
   * `surface` is for the 3D view: `host`, below the overlay in the same parent,
   * gets its canvas and is laid over all that the parent shows, and
   * `onStopped` hears why it did not start or stopped; the flat picture is
   * then on screen.
   */
  constructor(
    canvas: HTMLCanvasElement,
    scale: HTMLCanvasElement,
    bounds: HTMLElement,
    warning: HTMLElement,
    readouts?: HTMLElement,
    onAlarm?: (active: boolean) => void,
    overlay?: HTMLCanvasElement,
    onSharpStopped?: (message: string) => void,
    surface?: { host: HTMLElement; onStopped: (message: string) => void },
  ) {
    this.overlay = overlay;
    this.sharp = new DevicePicture({
      name: 'Sharp',
      fallback: 'Clear',
      className: 'sharp-picture',
      start: (picture, onLost) => new SharpRenderer(picture, onLost),
      // Exactly where the overlay lies, below it.
      insert: (picture) => overlay?.before(picture),
      onStopped: onSharpStopped,
    });
    this.surfaceHost = surface?.host;
    this.surface =
      surface && overlay
        ? new DevicePicture({
            name: '3D',
            fallback: 'the flat picture',
            className: 'surface-picture',
            start: (picture, onLost) => new SurfaceRenderer(picture, onLost),
            insert: (picture) => surface.host.append(picture),
            onStopped: (message) => {
              this.layout = null;
              surface.onStopped(message);
            },
          })
        : null;
    this.readouts = readouts;
    this.onAlarm = onAlarm;
    this.canvas = canvas;
    this.scale = scale;
    this.bounds = bounds;
    this.warning = warning;
    this.source = document.createElement('canvas');
  }
  /**
   * The values the colours show: null for the temperatures themselves, else
   * the differences in kelvin or the peaks, NaN for a pixel without a value.
   * The image is the new reference or the first peaks when `key` or the
   * conversion is not the one of the frames before.
   */
  private compare(
    image: CelsiusImage,
    conversion: Conversion,
    mode: ColourMode,
    key: string,
  ): Float64Array | null {
    if (mode === 'temperature') {
      this.compared = null;
      return null;
    }
    const kept = this.compared;
    if (
      !kept ||
      kept.key !== key ||
      (kept.conversion !== conversion &&
        JSON.stringify(kept.conversion) !== JSON.stringify(conversion))
    )
      this.compared = { key, conversion, readings: certainReadings(image) };
    else if (mode === 'peak') raisePeaks(kept.readings, image);
    const { readings } = this.compared!;
    return mode === 'peak' ? readings : differenceFrom(readings, image);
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
    colours: Colours = TEMPERATURE,
    display: Display = initialDisplay,
  ): Reading[] | null {
    this.recorded = null;
    this.marks = null;
    this.lines = new Map();
    const solid = this.surface?.next(display.surface === true, display) ?? false;
    const sharp = this.sharp.next(display.rendering === 'sharp', display) && !solid;
    if (!solid) this.calm.clear();
    this.canvas.style.imageRendering = display.rendering === 'smooth' ? 'auto' : 'pixelated';
    if (settings.alarmGeneration !== this.alarmGeneration) {
      this.alarmState = null;
      this.alarmGeneration = settings.alarmGeneration;
    }
    if (input.kind !== 'thermal' && !mode.layout) {
      this.drawImage(input, settings);
      return null;
    }
    const gain =
      input.kind === 'yuyv'
        ? (input.cameraState?.values['gain'] ??
          (input.cameraState?.origin === 'camera' ? 'unknown' : settings.gain))
        : settings.gain;
    const selectedConversion = profile.conversions.find((c) => c.gain === gain);
    const conversion = selectedConversion?.conversion;
    if (input.kind !== 'thermal' && (!conversion || !mode.layout)) {
      this.compared = null;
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
    if (result) this.lines = result.lines;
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
    const used = input.kind === 'thermal' ? input.frame.conversion : conversion!;
    // Another key: the values are no longer to be compared with those before.
    const start = JSON.stringify([
      colours,
      readingsKey(
        { profile, mode },
        image,
        // A decoded frame has its gain in its camera state and conversion.
        input.kind === 'thermal' ? undefined : String(gain),
        frameState,
        analysis,
      ),
    ]);
    const compared = this.compare(image, used, colours.mode, start);
    // Lock scale holds the bounds on screen, which in Peak hold are those of the peaks.
    if (settings.locked && !this.locked) this.range = this.shownRange;
    this.locked = settings.locked;
    if (settings.range) this.range = settings.range;
    else if (!settings.locked && automatic) this.range = automatic;
    const following = !settings.range && !settings.locked;
    if (colours.mode !== 'peak' || !following) this.shownRange = this.range;
    else
      this.shownRange =
        autoRange({ ...image, celsius: compared!, uncertain: null }) ?? this.shownRange;
    const difference = colours.mode === 'difference';
    // What the colours show and between which bounds; readings never use these.
    const shown = compared ?? celsius;
    const range = difference
      ? differenceRange(shown, differenceLimit(profile.sensor.netd?.kelvin))
      : this.shownRange;
    const expected = profile.sensor.ranges.find((r) => r.gain === settings.gain);
    const readingsWarning = !automatic
      ? 'No certain temperature readings.'
      : expected &&
          (automatic.minCelsius < expected.minCelsius || automatic.maxCelsius > expected.maxCelsius)
        ? 'Data look inconsistent with the declared camera mode. Check gain and factory settings.'
        : outsideRange
          ? 'Readings outside this sensor range are uncertain and excluded from measurements.'
          : difference && !shown.some(Number.isFinite)
            ? NO_DIFFERENCE
            : '';
    this.warning.textContent = correctionUnknown
      ? [CAMERA_CORRECTION_UNKNOWN, readingsWarning].filter(Boolean).join(' ')
      : readingsWarning;
    const rgba = renderPalette(shown, range, settings.palette);
    const kinds = new Uint8Array(shown.length).fill(PIXEL.palette);
    if (analysis?.isotherm) {
      const above: Isotherm = {
        kind: 'above',
        celsius: analysis.threshold,
        color: [255, 0, 0],
      };
      paintIsotherms(rgba, celsius, decoded.uncertain, [above]);
      isothermMask(celsius, decoded.uncertain, above).forEach((inside, i) => {
        if (!inside) return;
        kinds[i] = PIXEL.block;
        // A pixel without a difference is transparent, but its temperature can be above.
        rgba[i * 4 + 3] = 255;
      });
    }
    const selected = analysis?.objects.find((o) => o.id === analysis.selected && o.kind === 'Area');
    if (analysis?.highlight && selected) {
      const { area } = geometry(selected, image);
      const grey = renderPalette(shown, range, 'white-hot');
      for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width; x++) {
          if (x < area.x || x >= area.x + area.width || y < area.y || y >= area.y + area.height) {
            const i = y * image.width + x;
            rgba.set(grey.subarray(i * 4, i * 4 + 4), i * 4);
            kinds[i] = PIXEL.grey;
          }
        }
    }
    if (settings.uncertain)
      for (let i = 0; i < shown.length; i++) {
        // Compared values mark the pixels without one: a peak may be older than an uncertain reading.
        if (compared ? !Number.isFinite(compared[i]) : decoded.uncertain?.[i]) {
          rgba.set([255, 0, 255, 255], i * 4);
          kinds[i] = PIXEL.block;
        }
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
    if (sharp || solid) {
      // The profile's noise is that of readings of a black body.
      const correction = correctionUnknown
        ? null
        : (analysis?.correction ?? (frameState ? settingsFromCamera(frameState) : null));
      const gain = correction ? noiseGain(correction, measureFrame(image).mean) : 1;
      const { width, height } = image;
      const orientation = {
        rotation: settings.rotation,
        mirrorX: settings.mirrorX,
        mirrorY: settings.mirrorY,
      };
      // Both frames of a difference have noise.
      const noise = (profile.sensor.netd?.kelvin ?? 0) * gain * (difference ? Math.SQRT2 : 1);
      if (sharp)
        this.sharp.frame = {
          ...{ width, height, values: shown, kinds, rgba, range, orientation, noise },
          palette: settings.palette,
          contours: contourLevels(display.contours, analysis?.unit ?? 'C', difference),
        };
      if (solid) {
        // A compared value comes from certain readings only, now or earlier.
        const certain = Uint8Array.from(shown, (value, i) =>
          Number.isFinite(value) && (compared || !decoded.uncertain?.[i]) ? 1 : 0,
        );
        const values = { width, height, values: shown, certain, noise };
        // A hole is what the flat picture leaves transparent, and what has no temperature at all.
        const holes = Uint8Array.from(celsius, (value, i) =>
          Number.isFinite(value) && rgba[i * 4 + 3] ? 0 : 1,
        );
        const calm = this.calm.next(
          input,
          start + JSON.stringify(used),
          values,
          range,
          // The range of a difference follows its values whatever the settings.
          difference || following,
        );
        const heights = surfaceHeights(calm.values, calm.range, holes);
        this.surface!.frame = { width, height, heights, rgba, orientation };
      }
    }
    this.present(decoded.width, decoded.height, settings);
    this.redrawOverlay();
    this.scale.width = 256;
    this.scale.height = 1;
    const values = Float64Array.from(
      { length: 256 },
      (_, i) => range.minCelsius + (i / 255) * (range.maxCelsius - range.minCelsius),
    );
    this.scale
      .getContext('2d')
      ?.putImageData(new ImageData(renderPalette(values, range, settings.palette), 256, 1), 0, 0);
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
    const format = difference ? formatTemperatureDifference : formatTemperature;
    const unit = analysis?.unit ?? 'C';
    this.bounds.textContent = `${format(range.minCelsius, unit)} — ${format(range.maxCelsius, unit)}`;
    return result?.readings ?? [];
  }
  /**
   * A frame of a mode without temperature data: the camera's picture, oriented
   * as set, with no readings, alarm, photo or recording frame.
   */
  private drawImage(input: Exclude<RawFrame, { kind: 'thermal' }>, settings: ViewSettings) {
    this.compared = null;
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
  /** Draws the source canvas onto the visible one, rotated and mirrored as set. */
  private present(width: number, height: number, settings: ViewSettings) {
    const quarter = settings.rotation % 180 !== 0;
    this.canvas.width = quarter ? height : width;
    this.canvas.height = quarter ? width : height;
    const ctx = this.canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
      ctx.translate(this.canvas.width / 2, this.canvas.height / 2);
      ctx.rotate((settings.rotation * Math.PI) / 180);
      ctx.scale(settings.mirrorX ? -1 : 1, settings.mirrorY ? -1 : 1);
      ctx.drawImage(this.source, -width / 2, -height / 2);
    }
  }
  /** Releases the graphics device; the last call to the renderer. */
  dispose() {
    this.sharp.dispose();
    this.surface?.dispose();
  }
  /**
   * Where the overlay canvas goes, measured from the page: the part of the
   * picture (the visible canvas's content after `object-fit: contain`) that
   * its scrolling parent shows, in the parent's content pixels, and where the
   * whole picture lies on the overlay's bitmap. A surface gets all that the
   * parent shows. Kept until `relayoutOverlay`, or until the picture's size,
   * `devicePixelRatio` or the change between flat and 3D.
   */
  private layout: {
    picture: string;
    solid: boolean;
    ratio: number;
    left: number;
    top: number;
    width: number;
    height: number;
    placement: Placement;
  } | null = null;
  private measureOverlay(overlay: HTMLCanvasElement, parent: HTMLElement, solid: boolean) {
    const ratio = window.devicePixelRatio || 1;
    const box = this.canvas.getBoundingClientRect();
    const outer = parent.getBoundingClientRect();
    const fit = Math.min(box.width / this.canvas.width, box.height / this.canvas.height);
    const shown = {
      left: parent.scrollLeft,
      top: parent.scrollTop,
      width: parent.clientWidth,
      height: parent.clientHeight,
    };
    const flat = {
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
    const picture = solid ? shown : flat;
    // Only what the parent shows gets a bitmap: at 200% most of the picture is scrolled away.
    const left = Math.max(picture.left, shown.left),
      top = Math.max(picture.top, shown.top);
    const right = Math.min(picture.left + picture.width, shown.left + shown.width),
      bottom = Math.min(picture.top + picture.height, shown.top + shown.height);
    const width = Math.max(0, Math.round((right - left) * ratio)),
      height = Math.max(0, Math.round((bottom - top) * ratio));
    this.layout = {
      picture: `${this.canvas.width}x${this.canvas.height}`,
      solid,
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
    const style = {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width / ratio}px`,
      height: `${height / ratio}px`,
    };
    Object.assign(overlay.style, style);
    if (solid) Object.assign(this.surfaceHost!.style, style);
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
   * Looks at the surface from `view`, from the next drawing on. Whether that
   * makes a drawing due: `redrawOverlay`, unless a frame is drawn anyway.
   */
  lookFrom(view: SurfaceView): boolean {
    const changed = view !== this.surfaceView && !!this.surface?.frame;
    this.surfaceView = view;
    return changed;
  }
  /**
   * Draws the last frame in Sharp or 3D, when that is on, and its measurements on
   * the overlay canvas, over the picture as the page lays it out, at the
   * screen's device pixels; see `measureOverlay`. Runs after every draw.
   */
  redrawOverlay() {
    const overlay = this.overlay;
    const parent = overlay?.parentElement;
    if (!overlay || !parent) return;
    const ratio = window.devicePixelRatio || 1;
    const solid = !!this.surface?.frame;
    if (
      !this.layout ||
      this.layout.solid !== solid ||
      this.layout.ratio !== ratio ||
      this.layout.picture !== `${this.canvas.width}x${this.canvas.height}`
    )
      this.measureOverlay(overlay, parent, solid);
    const { width, height, placement } = this.layout!;
    const { left, top, width: wide, height: tall } = overlay.style;
    // Without a frame each releases its graphics device.
    this.sharp.draw({ style: { left, top, width: wide, height: tall }, width, height }, placement);
    this.surface?.draw(
      { style: { left: '0px', top: '0px', width: wide, height: tall }, width, height },
      this.surfaceView,
    );
    this.drawMarks(overlay);
  }
  /** The measurements' part of `redrawOverlay`, at the place it last measured. */
  private drawMarks(overlay: HTMLCanvasElement) {
    const layout = this.layout;
    if (!layout?.width || !layout.height) return;
    const ctx = overlay.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const marks = this.marks;
    const surface = this.surface?.frame;
    if (!marks || (!surface && !layout.placement.scale)) return;
    // A label is 12 CSS pixels tall at any zoom.
    // Labels stay inside the part of the picture on screen, the overlay itself.
    drawOverlay(
      ctx,
      marks,
      {
        ...layout.placement,
        unit: 1.5 * layout.ratio,
        labels: { left: 0, top: 0, width: layout.width, height: layout.height },
        ...(surface && { onSurface: onSurface(surface, this.surfaceView, layout) }),
      },
      this.trace(),
    );
  }
  private trace(): LineTrace | null {
    const { line, at } = this.followed;
    const profile = line === null ? undefined : this.lines.get(line);
    if (!profile) return null;
    return {
      start: pixelAt(profile, 0),
      end: pixelAt(profile, profile.x.length - 1),
      at: at === null ? null : pixelAt(profile, sampleAt(profile, at)),
    };
  }
  /**
   * Marks the ends of the line with id `line` on the overlay, and the place at
   * `at` of its way from start to end (0 to 1), until the next call; null marks
   * nothing. Only the screen shows the marks, never an export. Returns the
   * line's pixels as the last drawn frame's readings measured them, or null
   * when that frame has no such line or no readings.
   */
  followLine(line: number | null, at: number | null): LineProfile | null {
    if (line !== this.followed.line || at !== this.followed.at) {
      this.followed = { line, at };
      if (this.overlay) this.drawMarks(this.overlay);
    }
    return (line === null ? undefined : this.lines.get(line)) ?? null;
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
