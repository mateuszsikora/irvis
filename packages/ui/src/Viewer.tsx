import { CameraControls } from './CameraControls.tsx';
import { recordedView } from './recorded-view.ts';
import { exportMp4 } from '@irvis/media';
import { RecordingControls } from './RecordingControls.tsx';
import type { HostFiles } from './files.ts';
import type { ByteSource, RecordingPlayer } from '@irvis/core';
import { PhotoGallery } from './PhotoGallery.tsx';
import { photoCorrection } from './photos.ts';
import { AnalysisControls } from './AnalysisControls.tsx';
import { profileLine, type Measurement, type Reading } from './measurements.ts';
import { LineMapChart } from './line-map.ts';
import { LineProfileChart } from './line-profile.ts';
import { ReadingsChart } from './readings-chart.ts';
import {
  DRAG_PIXELS,
  findHandle,
  handlePixel,
  imagePixel,
  moveHandle,
  toPercent,
  type Handle,
} from './pointer.ts';
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  PALETTES,
  IrvisReader,
  memoryByteSource,
  unitSymbol,
  rangeProblems,
  findVideoMode,
  type CameraBackend,
  type CameraProfile,
  type CameraStateSnapshot,
  type CameraSession,
  type RawFrame,
  type VideoMode,
  type SnapshotOptions,
  type ViewStateValues,
} from '@irvis/core';
import { Icon } from './Icon.tsx';
import {
  FrameRenderer,
  initialDisplay,
  initialSettings,
  type ColourMode,
  type Colours,
  type Display,
  type Rendering,
  type ViewSettings,
} from './render.ts';
import { CONTOUR_STEPS, type ContourStep } from './sharp.ts';
import { SurfaceStage } from './SurfaceStage.tsx';
import { FIRST_VIEW, HEIGHT_STEP, VIEW_LIMITS, type SurfaceView } from './surface-view.ts';
import { noWebGl2, webGl2Available } from './webgl.ts';

const COLOUR_MODES: readonly { mode: ColourMode; label: string }[] = [
  { mode: 'temperature', label: 'Temperature' },
  { mode: 'difference', label: 'Difference' },
  { mode: 'peak', label: 'Peak hold' },
];

const RENDERINGS: readonly { rendering: Rendering; label: string }[] = [
  { rendering: 'clear', label: 'Clear' },
  { rendering: 'smooth', label: 'Smooth' },
  { rendering: 'sharp', label: 'Sharp' },
];

/** What the Readings card shows of a line: the current frame, or the last minute as a map. */
type LineView = 'profile' | 'map';
const LINE_VIEWS: readonly { view: LineView; label: string }[] = [
  { view: 'profile', label: 'Profile' },
  { view: 'map', label: 'Last minute' },
];

export interface ViewerProps {
  /** The host's libraries and how it saves a copy for the user. */
  files: HostFiles;
  openRecording?: (source: ByteSource) => Promise<RecordingPlayer>;
  backend: CameraBackend;
  profile: CameraProfile;
  /** The backend's id of the camera that Start opens; empty disables Start. */
  device: string;
  /** The video mode that Start opens; empty disables Start. */
  modeId: string;
  /** Shown before Start instead of the profile name, so the app can offer its profile choice there. */
  profilePicker?: ReactNode;
  /** Only supply when the backend actually implements command dispatch. */
  captureError?: string;
  command?: (id: string, value?: number) => Promise<void>;
}
export function Viewer({
  backend,
  profile,
  device,
  modeId,
  profilePicker,
  command,
  files,
  openRecording,
  captureError = '',
}: ViewerProps) {
  const photoLibrary = files.photos;
  const recordingStorage = files.recordings;
  const [session, setSession] = useState<CameraSession | null>(null);
  const [commandSession, setCommandSession] = useState(0);
  const [cameraState, setCameraState] = useState<CameraStateSnapshot>();
  const [hasFrame, setHasFrame] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [orientationLock, setOrientationLock] = useState(false);
  const [rangeMode, setRangeMode] = useState('auto');
  const [lower, setLower] = useState('20');
  const [upper, setUpper] = useState('40');
  const [zoom, setZoom] = useState('1');
  const [settings, setSettings] = useState<ViewSettings>(initialSettings);
  // Outside ViewSettings, which exports copy. The drawing loop reads the ref, so
  // that a photo or recording is never drawn in the mode of the view before it.
  const [colourMode, setColourMode] = useState<ColourMode>('temperature');
  const colours = useRef<Colours>({ mode: 'temperature', start: '0' });
  /** Colours by `mode`, with a new reference or new peaks from the frame drawn next. */
  function startColours(mode: ColourMode) {
    colours.current = { mode, start: String(Number(colours.current.start) + 1) };
    setColourMode(mode);
  }
  // Outside ViewSettings as well: it changes the screen only.
  const [display, setDisplay] = useState<Display>(initialDisplay);
  const [gpu] = useState(webGl2Available);
  /** Why Sharp did not start or stopped, until a rendering is chosen again. */
  const [sharpStopped, setSharpStopped] = useState('');
  /** The same for 3D, until Flat or 3D is chosen again. */
  const [surfaceStopped, setSurfaceStopped] = useState('');
  // From where 3D is seen: a ref for the drawing loop, as it changes with every
  // move of the pointer. Only the height has a control that shows it.
  const surfaceView = useRef<SurfaceView>(FIRST_VIEW);
  const [surfaceHeight, setSurfaceHeight] = useState(FIRST_VIEW.height);
  function lookFrom(view: SurfaceView) {
    surfaceView.current = view;
    setSurfaceHeight(view.height);
  }
  // The readings are a photo's, until the first frame of another source: one
  // frame, with nothing to compare it with.
  const [still, setStill] = useState(false);
  const [lineView, setLineView] = useState<LineView>('profile');
  const playbackCorrectionOverride = useRef(false);
  const playbackRef = useRef<RecordingPlayer | null>(null);
  const rendererRef = useRef<FrameRenderer | null>(null);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [galleryFilter, setGalleryFilter] = useState('all');
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryRevision, setGalleryRevision] = useState(0);
  const [photoStatus, setPhotoStatus] = useState('');
  const [saveError, setSaveError] = useState('');
  const [analysisRevision, setAnalysisRevision] = useState(0);
  // A reset of the correction remounts the controls too, but within the same source.
  const [correctionRevision, setCorrectionRevision] = useState(0);
  // One counter for objects added with the buttons and on the image; a new source starts at 1,
  // or above the objects that come with it.
  const nextObjectId = useRef(1);
  useEffect(() => {
    nextObjectId.current = 1;
  }, [analysisRevision]);
  // After the reset above: count the objects in use before any of them can be deleted.
  const objectsInUse = settings.analysis!.objects;
  useEffect(() => {
    nextObjectId.current = Math.max(nextObjectId.current, ...objectsInUse.map((o) => o.id + 1));
  }, [analysisRevision, objectsInUse]);
  function newObjectId(objects: Measurement[]) {
    const id = Math.max(nextObjectId.current, ...objects.map((o) => o.id + 1));
    nextObjectId.current = id + 1;
    return id;
  }
  /**
   * The one pointer measuring on the image: dragging a handle (from `start`,
   * keeping the `offset` between the handle and the pointer), or a finger or
   * pen that adds a point if it lifts without moving.
   */
  const gesture = useRef<
    | {
        kind: 'drag';
        pointerId: number;
        start: { x: number; y: number };
        moving: boolean;
        handle: Handle;
        image: { width: number; height: number };
        offset: { x: number; y: number };
      }
    | { kind: 'tap'; pointerId: number; start: { x: number; y: number } }
    | null
  >(null);
  // The object whose handle the mouse is over; the cursor falls back once it is deleted.
  const [overHandle, setOverHandle] = useState<number | null>(null);
  async function capturePhoto() {
    if (!photoLibrary || !rendererRef.current) return;
    setSavingPhoto(true);
    setPhotoError('');
    setPhotoStatus('');
    setSaveError('');
    try {
      const bytes = await rendererRef.current.captureSnapshot();
      const createdAt = Date.now();
      const id = crypto.randomUUID();
      const name = `irvis-${new Date(createdAt).toISOString().replaceAll(':', '-')}-${id.slice(0, 8)}.irvis`;
      await photoLibrary.save({ id, name, createdAt, bytes });
      setGalleryRevision((value) => value + 1);
      setGalleryOpen(true);
      setPhotoStatus(`Saved ${name}`);
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setSavingPhoto(false);
    }
  }
  const [triggered, setTriggered] = useState(false);
  const [photoName, setPhotoName] = useState('');
  const [photoError, setPhotoError] = useState('');
  const photoGeneration = useRef(0);
  const readouts = useRef<HTMLOutputElement>(null);
  const chartFigure = useRef<HTMLElement>(null),
    chartCanvas = useRef<HTMLCanvasElement>(null),
    chartLegend = useRef<HTMLUListElement>(null);
  const chartRef = useRef<ReadingsChart | null>(null);
  const profileFigure = useRef<HTMLElement>(null),
    profileName = useRef<HTMLElement>(null),
    profileValue = useRef<HTMLSpanElement>(null),
    profileCanvas = useRef<HTMLCanvasElement>(null);
  const lineViews = useRef<HTMLDivElement>(null),
    mapFigure = useRef<HTMLElement>(null),
    mapName = useRef<HTMLElement>(null),
    mapValue = useRef<HTMLSpanElement>(null),
    mapCanvas = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<LineMapChart | null>(null);
  /** The line whose profile or map is shown; the drawing loop reads it. */
  const shownLine = useRef<number | null>(null);
  const audio = useRef<AudioContext | null>(null);
  // Adapter capture errors belong to the camera, not a loaded photo.
  // Local errors (including photo rendering failures) still apply to the current view.
  const failure = error || (photoName ? '' : captureError);
  const sounding = settings.analysis!.alarm && triggered && (!!session || !!photoName) && !failure;
  useEffect(() => {
    if (!sounding || !audio.current) return;
    const context = audio.current;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    gain.gain.value = 0.05;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    return () => {
      oscillator.stop();
      oscillator.disconnect();
      gain.disconnect();
    };
  }, [sounding]);
  useEffect(
    () => () => {
      playbackRef.current?.close();
      photoGeneration.current++;
      void audio.current?.close();
    },
    [],
  );
  /**
   * The live view's orientation and measurements while a photo or recording
   * is open, so that Start brings them back; null while the camera's are shown.
   */
  const liveView = useRef<{
    view: Pick<ViewSettings, 'rotation' | 'mirrorX' | 'mirrorY' | 'analysis'>;
    /** The line whose profile was shown. */
    line: number | null;
  } | null>(null);
  /**
   * Shows a photo's or recording's saved orientation and measurements (objects,
   * tracking, highlight, isotherm, threshold, unit and correction), keeping the
   * live ones for Start. Palette and range stay as set; the alarm is off.
   */
  function showSaved(view: ViewStateValues) {
    const { rotation, mirrorX, mirrorY, analysis } = current.current;
    liveView.current ??= {
      view: { rotation, mirrorX, mirrorY, analysis: analysis! },
      line: shownLine.current,
    };
    // Its lines are others, even with the same numbers.
    shownLine.current = null;
    setSettings((s) => {
      const saved = recordedView(view, {
        ...s,
        analysis: { ...s.analysis!, objects: [], selected: null },
      });
      return {
        ...s,
        rotation: saved.rotation,
        mirrorX: saved.mirrorX,
        mirrorY: saved.mirrorY,
        analysis: saved.analysis!,
      };
    });
  }
  async function openPhoto(file: Pick<File, 'name' | 'arrayBuffer'>) {
    const token = ++photoGeneration.current;
    setPhotoError('');
    try {
      const reader = await IrvisReader.open(
        memoryByteSource(new Uint8Array(await file.arrayBuffer())),
      );
      if (reader.frames.length !== 1)
        throw new Error('Choose a photo containing one thermal frame.');
      const { frame } = await reader.readFrame(0);
      if (token !== photoGeneration.current) return;
      await stop();
      playbackRef.current?.close();
      playbackRef.current = null;
      if (token !== photoGeneration.current) return;
      startColours('temperature');
      setStill(true);
      latest.current = {
        frame: { kind: 'thermal', frame },
        captureMetadata: {
          profile: reader.header.profile,
          fps: reader.header.fps,
          path: reader.header.path,
        },
        generation: generation.current,
        opening: generation.current,
        mode: profile.videoModes.find((m) => m.layout)!,
        source: null,
      };
      showSaved(reader.header.viewState);
      setAnalysisRevision((value) => value + 1);
      setPhotoName(file.name);
      setHasFrame(true);
      setError('');
    } catch (e) {
      if (token === photoGeneration.current) setPhotoError(String(e));
    }
  }
  const canvas = useRef<HTMLCanvasElement>(null),
    overlay = useRef<HTMLCanvasElement>(null),
    surfaceHost = useRef<HTMLDivElement>(null),
    scale = useRef<HTMLCanvasElement>(null);
  const bounds = useRef<HTMLOutputElement>(null),
    warning = useRef<HTMLParagraphElement>(null);
  const current = useRef(settings);
  const currentDisplay = useRef(display);
  const currentLineView = useRef(lineView);
  const latest = useRef<{
    frame: RawFrame;
    mode: VideoMode;
    generation: number;
    /** The opened session, photo or recording: `generation` when it was opened, which Stop leaves. */
    opening: number;
    receivedAt?: number;
    /** `PlayerViewState.jumps` of a recording's frame. */
    jumps?: number;
    captureMetadata?: Pick<SnapshotOptions, 'profile' | 'fps' | 'path'>;
    /** The session or recording the frame is from, for the charts over time; null for a photo. */
    source: object | null;
  } | null>(null);
  const active = useRef<CameraSession | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    current.current = settings;
    shownLine.current = profileLine(settings.analysis!, shownLine.current);
  }, [settings]);
  useEffect(() => {
    currentDisplay.current = display;
  }, [display]);
  useEffect(() => {
    currentLineView.current = lineView;
  }, [lineView]);
  useEffect(() => {
    return () => {
      generation.current++;
      void active.current?.close().catch(() => {});
      active.current = null;
    };
  }, [backend]);
  useEffect(() => {
    if (!canvas.current || !scale.current || !bounds.current || !warning.current) return;
    if (!chartFigure.current || !chartCanvas.current || !chartLegend.current) return;
    if (!profileFigure.current || !profileName.current) return;
    if (!profileValue.current || !profileCanvas.current) return;
    const views = lineViews.current;
    if (!views || !mapFigure.current || !mapName.current) return;
    if (!mapValue.current || !mapCanvas.current) return;
    const renderer = new FrameRenderer(
      canvas.current,
      scale.current,
      bounds.current,
      warning.current,
      readouts.current ?? undefined,
      (active) => setTriggered(active && latest.current?.generation === generation.current),
      overlay.current ?? undefined,
      (message) => {
        setDisplay((d) => ({ ...d, rendering: 'clear' }));
        setSharpStopped(message);
      },
      surfaceHost.current
        ? {
            host: surfaceHost.current,
            onStopped: (message) => {
              setDisplay((d) => ({ ...d, surface: false }));
              setSurfaceStopped(message);
            },
          }
        : undefined,
    );
    rendererRef.current = renderer;
    const chart = new ReadingsChart(chartFigure.current, chartCanvas.current, chartLegend.current);
    chartRef.current = chart;
    const chartResized =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => chart.relayout());
    chartResized?.observe(chartCanvas.current);
    const lineChart = new LineProfileChart(
      profileFigure.current,
      profileName.current,
      profileValue.current,
      profileCanvas.current,
    );
    const lineChartResized =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => lineChart.relayout());
    lineChartResized?.observe(profileCanvas.current);
    const lineMap = new LineMapChart(
      mapFigure.current,
      mapName.current,
      mapValue.current,
      mapCanvas.current,
    );
    mapRef.current = lineMap;
    const lineMapResized =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => lineMap.relayout());
    lineMapResized?.observe(mapCanvas.current);
    // Zoom, window size, scrolling and moving to a screen of another pixel
    // density change where the overlay goes without a new frame.
    const relayout = () => renderer.relayoutOverlay();
    const stage = canvas.current.parentElement;
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(relayout);
    resized?.observe(canvas.current);
    if (stage) resized?.observe(stage);
    stage?.addEventListener('scroll', relayout, { passive: true });
    let density: MediaQueryList | null = null;
    const watchDensity = () => {
      density?.removeEventListener('change', densityChanged);
      density =
        typeof matchMedia === 'undefined'
          ? null
          : matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      density?.addEventListener('change', densityChanged);
    };
    function densityChanged() {
      watchDensity();
      relayout();
      chart.relayout();
      lineChart.relayout();
      lineMap.relayout();
    }
    watchDensity();
    let previousFrame = latest.current;
    let previousSettings = current.current;
    let previousColours = colours.current;
    let previousDisplay = currentDisplay.current;
    let request = 0;
    const draw = () => {
      const value = latest.current;
      const redraw =
        value !== null &&
        (value !== previousFrame ||
          previousSettings !== current.current ||
          previousColours !== colours.current ||
          previousDisplay !== currentDisplay.current);
      const turned = renderer.lookFrom(surfaceView.current);
      if (turned && !redraw) renderer.redrawOverlay();
      // A frame that cannot be drawn has no readings: a gap in the charts.
      let readings: Reading[] | null = [];
      if (redraw) {
        const { mode, start } = colours.current;
        try {
          readings = renderer.draw(
            value.frame,
            profile,
            value.mode,
            {
              ...current.current,
              alarmGeneration: value.generation,
              ...(value.receivedAt === undefined ? {} : { receivedAt: value.receivedAt }),
              ...(value.captureMetadata ? { captureMetadata: value.captureMetadata } : {}),
            },
            { mode, start: `${start}/${value.opening}/${value.jumps ?? 0}` },
            currentDisplay.current,
          );
        } catch (e) {
          setTriggered(false);
          if (readouts.current) readouts.current.textContent = 'Readings unavailable';
          setError(String(e));
        }
        previousFrame = value;
        previousSettings = current.current;
        previousColours = colours.current;
        previousDisplay = currentDisplay.current;
      }
      const line = shownLine.current;
      // A photo has one frame, so only its profile.
      const map = currentLineView.current === 'map' && !!value?.source;
      const followed = renderer.followLine(line, (map ? lineMap : lineChart).pointed);
      if (redraw) {
        const { source, frame } = value;
        const image = frame.kind === 'thermal' ? frame.frame : frame;
        if (source && readings) chart.add(source, image.timestamp, readings);
        else chart.clear();
        if (source && readings && line !== null) lineMap.add(source, image, line, followed);
        else lineMap.clear();
      }
      const { palette, analysis } = current.current;
      const { unit } = analysis!;
      chart.draw(unit);
      const name = `Line ${line}`;
      // A frame without readings has no profile, but the minute before it is still there.
      const measured = followed ?? lineMap.profile;
      views.hidden = !measured;
      lineChart.draw(name, map ? null : followed, unit);
      lineMap.draw(name, map ? measured : null, { palette, range: renderer.range, unit });
      request = requestAnimationFrame(draw);
    };
    request = requestAnimationFrame(draw);
    return () => {
      renderer.dispose();
      rendererRef.current = null;
      chartRef.current = null;
      resized?.disconnect();
      chartResized?.disconnect();
      lineChart.dispose();
      lineChartResized?.disconnect();
      mapRef.current = null;
      lineMap.dispose();
      lineMapResized?.disconnect();
      stage?.removeEventListener('scroll', relayout);
      density?.removeEventListener('change', densityChanged);
      cancelAnimationFrame(request);
    };
  }, [profile]);
  useEffect(() => {
    if (!session) return;
    const token = generation.current;
    let received = false;
    return session.frames.subscribe((frame) => {
      if (token !== generation.current) return;
      if (frame.kind === 'yuyv') {
        const snapshot = frame.cameraState;
        setCameraState((previous) =>
          JSON.stringify(previous) === JSON.stringify(snapshot) ? previous : snapshot,
        );
      }
      if (!received) {
        received = true;
        setHasFrame(true);
        setStill(false);
      }
      latest.current = {
        frame,
        mode: session.mode,
        generation: token,
        opening: token,
        receivedAt: performance.now(),
        source: session,
      };
    });
  }, [session]);
  async function connect() {
    // Back to the camera with the orientation and measurements it had before.
    const live = liveView.current;
    liveView.current = null;
    if (live) {
      // The alarm switch stays as it is.
      setSettings((s) => ({
        ...s,
        ...live.view,
        analysis: { ...live.view.analysis!, alarm: s.analysis!.alarm },
      }));
      shownLine.current = live.line;
      setAnalysisRevision((value) => value + 1);
    }
    setCommandSession((value) => value + 1);
    setCameraState(undefined);
    playbackRef.current?.close();
    playbackRef.current = null;
    photoGeneration.current++;
    setPhotoName('');
    setPhotoError('');
    setTriggered(false);
    chartRef.current?.clear();
    mapRef.current?.clear();
    const token = ++generation.current;
    setBusy(true);
    setError('');
    setHasFrame(false);
    setConfirmed(false);
    if (backend.id === 'browser') setSettings((s) => ({ ...s, gain: 'high' }));
    try {
      const opened = await backend.open({ deviceId: device, profile, modeId });
      if (token !== generation.current) {
        await opened.close();
        return;
      }
      active.current = opened;
      setSession(opened);
    } catch (e) {
      if (token === generation.current) setError(String(e));
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  async function stop() {
    setCommandSession((value) => value + 1);
    setCameraState(undefined);
    playbackRef.current?.pause();
    generation.current++;
    setTriggered(false);
    if (photoName) {
      setSettings((s) => ({ ...s, analysis: { ...s.analysis!, alarm: false } }));
      if (latest.current) latest.current = { ...latest.current, generation: generation.current };
    }
    setBusy(false);
    const opened = active.current;
    active.current = null;
    setSession(null);
    try {
      await opened?.close();
    } catch (e) {
      setError(String(e));
    }
  }
  const range = { minCelsius: Number(lower), maxCelsius: Number(upper) };
  const invalid = lower.trim() === '' || upper.trim() === '' || rangeProblems(range).length > 0;
  const update = (patch: Partial<ViewSettings>) => setSettings((s) => ({ ...s, ...patch }));
  const viewMode = session?.mode ?? findVideoMode(profile, modeId);
  // The camera's picture without temperatures; a photo or recording opened over it has them.
  const imageView = viewMode?.layout === null && !photoName;
  const unavailable = (view: string) =>
    !gpu
      ? noWebGl2(view)
      : imageView
        ? `${view} needs temperatures, and this video mode has none.`
        : null;
  const noSharp = unavailable('Sharp'),
    noSurface = unavailable('3D');
  const surface = !!display.surface && !noSurface;
  // Sharp chosen for a photo shows as Clear in an image-only view opened after it.
  const rendering = noSharp && display.rendering === 'sharp' ? 'clear' : display.rendering;
  // The profile's camera commands are for its own modes; another may be another camera's.
  const controls = !imageView || !viewMode || profile.videoModes.includes(viewMode);
  /** The unrotated image pixel at a client position, when the canvas shows temperatures. */
  function pointedPixel(x: number, y: number, clamp: boolean) {
    const image = rendererRef.current?.recordingFrame()?.frame;
    const element = canvas.current;
    if (imageView || !image || !element) return null;
    const at = imagePixel({ x, y }, element.getBoundingClientRect(), image, settings, clamp);
    return at && { at, image: { width: image.width, height: image.height } };
  }
  function handleAt(pointed: NonNullable<ReturnType<typeof pointedPixel>>) {
    const analysis = settings.analysis!;
    // About ten screen pixels around a handle grab it, at any zoom.
    const radius = Math.max(1.5, 10 / pointed.at.scale);
    return findHandle(analysis.objects, analysis.selected, pointed.image, pointed.at, radius);
  }
  function addPoint(pointed: NonNullable<ReturnType<typeof pointedPixel>>) {
    const id = newObjectId(settings.analysis!.objects);
    const x = toPercent(pointed.at.x, pointed.image.width),
      y = toPercent(pointed.at.y, pointed.image.height);
    const point: Measurement = { id, kind: 'Point', x, y, x2: x, y2: y };
    setSettings((s) => ({
      ...s,
      analysis: { ...s.analysis!, objects: [...s.analysis!.objects, point], selected: id },
    }));
    return id;
  }
  // A finger on a handle must drag it rather than scroll the page. Only a
  // non-passive touchstart can decide that per touch; React's is passive.
  const grabsHandle = useRef<(x: number, y: number) => boolean>(() => false);
  useEffect(() => {
    grabsHandle.current = (x, y) => {
      const pointed = pointedPixel(x, y, false);
      return !!pointed && !!handleAt(pointed);
    };
  });
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const touchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (event.touches.length === 1 && touch && grabsHandle.current(touch.clientX, touch.clientY))
        event.preventDefault();
    };
    element.addEventListener('touchstart', touchStart, { passive: false });
    return () => element.removeEventListener('touchstart', touchStart);
  }, []);
  function pointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    // One pointer at a time; a second finger is left to the browser. The same
    // pointer pressed again means its release was lost: start afresh.
    if (gesture.current && gesture.current.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (event.button !== 0) return;
    const pointed = pointedPixel(event.clientX, event.clientY, false);
    if (!pointed) return;
    const start = { x: event.clientX, y: event.clientY };
    let handle = handleAt(pointed);
    if (!handle && (event.pointerType === 'touch' || event.pointerType === 'pen')) {
      // A finger or pen may be starting to scroll: add the point when it lifts.
      gesture.current = { kind: 'tap', pointerId: event.pointerId, start };
      return;
    }
    event.preventDefault();
    let offset = { x: 0, y: 0 };
    if (handle) {
      const id = handle.id;
      const object = settings.analysis!.objects.find((o) => o.id === id)!;
      const spot = handlePixel(object, handle, pointed.image);
      offset = { x: spot.x - pointed.at.x, y: spot.y - pointed.at.y };
      setSettings((s) => ({ ...s, analysis: { ...s.analysis!, selected: id } }));
    } else handle = { id: addPoint(pointed), keys: ['x', 'y'] };
    gesture.current = {
      kind: 'drag',
      pointerId: event.pointerId,
      start,
      moving: false,
      handle,
      image: pointed.image,
      offset,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function pointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    const current = gesture.current;
    if (!current) {
      if (event.pointerType === 'touch') return;
      const pointed = pointedPixel(event.clientX, event.clientY, false);
      const over = (pointed && handleAt(pointed)?.id) ?? null;
      if (over !== overHandle) setOverHandle(over);
      return;
    }
    if (event.pointerId !== current.pointerId) return;
    // Below a few screen pixels a press is a click, which must not nudge anything.
    const moved =
      Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) >= DRAG_PIXELS;
    if (current.kind === 'tap') {
      if (moved) gesture.current = null;
      return;
    }
    if (!current.moving && !moved) return;
    current.moving = true;
    const pointed = pointedPixel(event.clientX, event.clientY, true);
    if (!pointed) return;
    const { image, offset } = current;
    const at = {
      x: Math.min(image.width - 1, Math.max(0, pointed.at.x + offset.x)),
      y: Math.min(image.height - 1, Math.max(0, pointed.at.y + offset.y)),
    };
    setSettings((s) => ({
      ...s,
      analysis: {
        ...s.analysis!,
        objects: moveHandle(s.analysis!.objects, current.handle, image, at),
      },
    }));
  }
  function pointerEnd(event: ReactPointerEvent<HTMLCanvasElement>) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    gesture.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (current.kind === 'tap' && event.type === 'pointerup') {
      const pointed = pointedPixel(event.clientX, event.clientY, false);
      if (pointed) addPoint(pointed);
    }
  }
  const gains = profile.state.find((f) => f.id === 'gain');
  const gainOptions = gains?.kind === 'enum' ? gains.values : ['high', 'low'];
  return (
    <section aria-label="Thermal viewer" className="viewer">
      <div className="viewer-topbar">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h2>
            {photoName ? 'Photo analysis' : 'Live view'}{' '}
            <span className={`status-badge ${session && hasFrame && !failure ? 'is-live' : ''}`}>
              <i />
              {failure
                ? 'Capture error'
                : busy
                  ? 'Connecting'
                  : session
                    ? hasFrame
                      ? backend.id === 'replay'
                        ? 'Demo running'
                        : 'Live'
                      : 'Waiting for frames'
                    : hasFrame
                      ? 'Paused'
                      : 'Ready'}
            </span>
          </h2>
        </div>
        <div className="transport">
          {backend.id === 'replay' ? (
            <span className="source-note">Synthetic scene · no camera needed</span>
          ) : (
            !profilePicker && <span className="source-note">{profile.name}</span>
          )}
          {profilePicker}
          <button
            className="primary-button"
            disabled={busy || !!session || !device || !modeId}
            onClick={() => void connect()}
          >
            <Icon name="play" />
            Start
          </button>
          <button
            className="stop-button"
            disabled={!busy && !session && !photoName}
            onClick={() => void stop()}
          >
            <Icon name="stop" />
            Stop
          </button>
        </div>
      </div>
      <div className="workspace-grid">
        <div className="preview-column">
          <div className="preview-card">
            <div className="preview-meta">
              <span>
                {backend.id === 'replay' ? 'DEMO' : imageView ? 'IMAGE ONLY' : 'THERMAL'}
                <span className="meta-divider">/</span>
                {imageView && viewMode
                  ? `${viewMode.width} × ${viewMode.height}`
                  : `${profile.sensor.width} × ${profile.sensor.height}`}
              </span>
              {colourMode !== 'temperature' && !imageView && (
                <strong className="colour-mode-badge">
                  {COLOUR_MODES.find(({ mode }) => mode === colourMode)?.label}
                </strong>
              )}
              <span>
                {surface ? '3D' : RENDERINGS.find((r) => r.rendering === rendering)?.label} ·{' '}
                {settings.rotation}°
              </span>
            </div>
            <div
              className={`view-stage ${hasFrame ? 'has-frame' : ''}`}
              // The flat picture keeps its size and place under the surface.
              style={surface ? { overflow: 'hidden' } : undefined}
            >
              <canvas
                ref={canvas}
                aria-label="Thermal image"
                onPointerDown={pointerDown}
                onPointerMove={pointerMove}
                onPointerUp={pointerEnd}
                onPointerCancel={pointerEnd}
                onLostPointerCapture={pointerEnd}
                onPointerLeave={() => setOverHandle(null)}
                style={{
                  width: `${Number(zoom) * 100}%`,
                  height: `${Number(zoom) * 100}%`,
                  maxWidth: Number(zoom) > 1 ? 'none' : '100%',
                  ...(surface ? { visibility: 'hidden' } : {}),
                  ...(imageView || !hasFrame
                    ? {}
                    : {
                        cursor: settings.analysis!.objects.some((o) => o.id === overHandle)
                          ? 'move'
                          : 'crosshair',
                        // Scrolling and pinch zoom stay; a double tap adds points, not zoom.
                        touchAction: 'manipulation',
                      }),
                }}
              />
              <SurfaceStage
                host={surfaceHost}
                hidden={!surface || !hasFrame}
                view={surfaceView}
                onView={lookFrom}
                help="surface-help"
              />
              {/* Measurements at screen resolution, over the picture; see FrameRenderer.redrawOverlay. */}
              <canvas
                ref={overlay}
                aria-hidden="true"
                className="measurement-overlay"
                style={{
                  position: 'absolute',
                  pointerEvents: 'none',
                  margin: 0,
                  width: 0,
                  height: 0,
                }}
              />
              {!hasFrame && (
                <div className="empty-view">
                  <span className="empty-icon">
                    <Icon name="image" />
                  </span>
                  <h3>
                    {busy || session ? 'Waiting for the first frame' : 'A different way to see'}
                  </h3>
                  <p>
                    {backend.id === 'replay'
                      ? 'Explore the thermal viewer with a synthetic scene.'
                      : imageView
                        ? 'This video mode has no temperature data: Start shows the camera’s image only.'
                        : 'Connect your camera and start a thermal view.'}
                  </p>
                  <span>{busy || session ? 'Capture is starting…' : 'Press Start to begin'}</span>
                </div>
              )}
            </div>
            {/* Hidden, not removed: the renderer holds these elements from its mount. */}
            <div className="scale-strip" hidden={imageView}>
              <canvas
                ref={scale}
                aria-label={
                  colourMode === 'difference' ? 'Temperature difference scale' : 'Temperature scale'
                }
                className="temperature-scale"
              />
              <div className="scale-caption">
                <output ref={bounds} aria-label="Colour bounds">
                  Waiting for frames
                </output>
                <span>
                  {colourMode === 'difference'
                    ? 'Symmetric range'
                    : settings.locked
                      ? 'Locked scale'
                      : rangeMode === 'manual'
                        ? 'Manual range'
                        : 'Auto range'}{' '}
                  · {unitSymbol(settings.analysis!.unit)}
                </span>
              </div>
            </div>
          </div>
          {saveError && (
            <p className="notice error-notice" role="alert">
              Photo capture failed: {saveError}
            </p>
          )}
          {photoError && (
            <p className="notice error-notice" role="alert">
              Photo import failed: {photoError}
            </p>
          )}
          {failure && (
            <p className="notice error-notice" role="alert">
              {failure}
            </p>
          )}
          <p ref={warning} className="notice" role="status" />
          {!imageView && (
            <div className="colour-toolbar">
              <div className="segmented" role="group" aria-label="Colours show">
                {COLOUR_MODES.map(({ mode, label }) => (
                  <button
                    key={mode}
                    aria-pressed={colourMode === mode}
                    disabled={still && mode !== 'temperature'}
                    onClick={() => {
                      if (mode !== colourMode) startColours(mode);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {colourMode !== 'temperature' && (
                <button className="chip" onClick={() => startColours(colourMode)}>
                  {colourMode === 'difference' ? 'Take new reference' : 'Restart peaks'}
                </button>
              )}
              {still && (
                <p className="panel-help">
                  Difference and Peak hold need more than one frame; a photo has one.
                </p>
              )}
            </div>
          )}
          <div className="preview-toolbar">
            <div className="segmented" role="group" aria-label="View">
              {[false, true].map((solid) => (
                <button
                  key={String(solid)}
                  aria-pressed={surface === solid}
                  disabled={solid && !!noSurface}
                  aria-describedby={solid && noSurface ? 'no-surface-help' : undefined}
                  onClick={() => {
                    setSurfaceStopped('');
                    setDisplay((d) => ({ ...d, surface: solid }));
                  }}
                >
                  {solid ? '3D' : 'Flat'}
                </button>
              ))}
            </div>
            <label className="zoom-control">
              Scale
              <select
                aria-label="Scale"
                aria-describedby={surface ? 'flat-help' : undefined}
                disabled={surface}
                value={zoom}
                onChange={(e) => setZoom(e.target.value)}
              >
                <option value="0.5">50%</option>
                <option value="1">Fit</option>
                <option value="2">200%</option>
              </select>
            </label>
            <div className="segmented" role="group" aria-label="Rendering">
              {RENDERINGS.map(({ rendering: value, label }) => (
                <button
                  key={value}
                  aria-pressed={rendering === value}
                  disabled={surface || (value === 'sharp' && !!noSharp)}
                  aria-describedby={
                    surface ? 'flat-help' : value === 'sharp' && noSharp ? 'sharp-help' : undefined
                  }
                  onClick={() => {
                    setSharpStopped('');
                    setDisplay((d) => ({ ...d, rendering: value }));
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {!imageView && (
              <label className="switch-label">
                <input
                  type="checkbox"
                  checked={settings.uncertain}
                  onChange={(e) => update({ uncertain: e.target.checked })}
                />
                <span>Uncertain pixels</span>
              </label>
            )}
            {!imageView && (
              <label className="zoom-control">
                Contours
                <select
                  aria-label="Contours"
                  aria-describedby={
                    surface ? 'flat-help' : rendering === 'sharp' ? undefined : 'contours-help'
                  }
                  disabled={surface || rendering !== 'sharp'}
                  value={display.contours}
                  onChange={(e) => {
                    const contours = Number(e.target.value) as ContourStep;
                    setDisplay((d) => ({ ...d, contours }));
                  }}
                >
                  {CONTOUR_STEPS.map((step) => (
                    <option key={step} value={step}>
                      {step ? `${step} ${unitSymbol(settings.analysis!.unit)}` : 'Off'}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {surface && (
            <>
              <div className="surface-toolbar">
                <label className="zoom-control">
                  Height
                  <input
                    type="range"
                    aria-label="Height"
                    min={VIEW_LIMITS.height.min * 100}
                    max={VIEW_LIMITS.height.max * 100}
                    step={HEIGHT_STEP * 100}
                    value={Math.round(surfaceHeight * 100)}
                    onChange={(e) =>
                      lookFrom({ ...surfaceView.current, height: Number(e.target.value) / 100 })
                    }
                  />
                </label>
                <button className="chip" onClick={() => lookFrom(FIRST_VIEW)}>
                  Reset view
                </button>
              </div>
              <p id="surface-help" className="panel-help">
                The height shows the temperature, not the shape of the object. Drag to turn, use the
                wheel or a pinch to zoom, or click the image and use the arrow keys, + and −, Page
                Up and Page Down for the height, and Home to reset the view. To add, move or select
                measurements on the image, switch to Flat.
              </p>
              <p id="flat-help" className="panel-help">
                Clear, Smooth, Sharp, Contours and Scale apply to the flat picture only.
              </p>
            </>
          )}
          {surfaceStopped && (
            <p className="notice" role="alert">
              {surfaceStopped}
            </p>
          )}
          {noSurface && (
            <p id="no-surface-help" className="panel-help">
              {noSurface}
            </p>
          )}
          {sharpStopped && (
            <p className="notice" role="alert">
              {sharpStopped}
            </p>
          )}
          {noSharp && (
            <p id="sharp-help" className="panel-help">
              {noSharp}
            </p>
          )}
          {!imageView && !surface && rendering !== 'sharp' && (
            <p id="contours-help" className="panel-help">
              Contours are available in Sharp only.
            </p>
          )}
          {/* Hidden, not removed: the renderer holds the readings output from its mount. */}
          <section className="panel-card" aria-label="Readings" hidden={imageView}>
            <div className="panel-heading">
              <h3>Readings</h3>
              {!imageView && (
                <div className="chip-group" role="group" aria-label="Tracking shortcuts">
                  {(['min', 'max', 'centre'] as const).map((key) => (
                    <button
                      key={key}
                      className="chip"
                      aria-pressed={settings.analysis!.tracking[key]}
                      onClick={() =>
                        update({
                          analysis: {
                            ...settings.analysis!,
                            tracking: {
                              ...settings.analysis!.tracking,
                              [key]: !settings.analysis!.tracking[key],
                            },
                          },
                        })
                      }
                    >
                      Track {key}
                    </button>
                  ))}
                </div>
              )}
              {!imageView && (
                <p
                  role="status"
                  className={`status-pill ${
                    !settings.analysis!.alarm ? '' : triggered ? 'is-alert' : 'is-armed'
                  }`}
                >
                  {!settings.analysis!.alarm
                    ? 'Alarm disabled'
                    : triggered
                      ? 'Alarm triggered'
                      : 'Alarm enabled — below threshold'}
                </p>
              )}
            </div>
            <output
              ref={readouts}
              className="readings"
              aria-label="Measurement readings"
              hidden={imageView}
            />
            {/* ReadingsChart shows and hides the figure and fills the legend, outside React. */}
            <figure ref={chartFigure} className="readings-chart" hidden>
              <canvas ref={chartCanvas} role="img" aria-label="Readings of the last minute" />
              <ul ref={chartLegend} className="chart-legend" aria-label="Chart legend" />
            </figure>
            {/* The drawing loop shows it with a line's profile or map. */}
            <div ref={lineViews} className="line-views" hidden>
              <div className="segmented" role="group" aria-label="Line shows">
                {LINE_VIEWS.map(({ view, label }) => (
                  <button
                    key={view}
                    aria-pressed={(still ? 'profile' : lineView) === view}
                    disabled={still && view === 'map'}
                    aria-describedby={still && view === 'map' ? 'line-map-help' : undefined}
                    onClick={() => setLineView(view)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {still && (
                <p id="line-map-help" className="panel-help">
                  The last minute needs more than one frame; a photo has one.
                </p>
              )}
            </div>
            {/* LineProfileChart shows, fills and names all of it, outside React. */}
            <figure ref={profileFigure} className="readings-chart line-profile" hidden>
              <figcaption>
                <strong ref={profileName} />
                <span ref={profileValue} />
              </figcaption>
              <canvas ref={profileCanvas} role="slider" tabIndex={0} />
            </figure>
            {/* LineMapChart does the same here; at most one of the two is shown. */}
            <figure ref={mapFigure} className="readings-chart line-profile line-map" hidden>
              <figcaption>
                <strong ref={mapName} />
                <span ref={mapValue} />
              </figcaption>
              <canvas ref={mapCanvas} role="slider" tabIndex={0} />
            </figure>
            {!imageView &&
              !Object.values(settings.analysis!.tracking).some(Boolean) &&
              settings.analysis!.objects.length === 0 && (
                <p className="panel-help">
                  Turn on a tracking shortcut or add a measurement to see readings.
                </p>
              )}
          </section>
          <section className="panel-card" aria-label="Photos">
            <div className="panel-heading">
              <h3>Photos</h3>
              <div className="segmented" role="group" aria-label="Gallery filter">
                {(
                  [
                    ['all', 'All'],
                    ['photos', 'Photos'],
                    ['videos', 'Videos'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    aria-pressed={galleryFilter === value}
                    onClick={() => {
                      setGalleryFilter(value);
                      setGalleryOpen(true);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="action-row" role="group" aria-label="Tools">
              <button
                disabled={!photoLibrary || !hasFrame || !!failure || savingPhoto || imageView}
                onClick={() => void capturePhoto()}
              >
                <Icon name="photo" />
                {savingPhoto ? 'Saving photo…' : 'Capture photo'}
              </button>
              <label className="file-button">
                <input
                  type="file"
                  accept=".irvis"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void openPhoto(file);
                    e.target.value = '';
                  }}
                />
                <Icon name="open" />
                Open thermal photo
              </label>
              <button
                disabled={!photoLibrary}
                aria-expanded={galleryOpen}
                onClick={() => setGalleryOpen((value) => !value)}
              >
                <Icon name="gallery" />
                Gallery
              </button>
            </div>
            {photoName && (
              <p className="panel-help">
                {photoName} · Measurements use the stored temperatures and can be edited.
              </p>
            )}
            {!photoLibrary && (
              <p className="panel-help">Photo storage is unavailable in this host.</p>
            )}
            {photoStatus && (
              <p className="panel-help" role="status">
                {photoStatus}
              </p>
            )}
            {galleryOpen && galleryFilter !== 'videos' && photoLibrary && (
              <PhotoGallery
                library={photoLibrary}
                profile={profile}
                saveAs={files.saveAs}
                revision={galleryRevision}
                onOpen={(photo) =>
                  void openPhoto({
                    name: photo.name,
                    arrayBuffer: () => Promise.resolve(photo.bytes.slice().buffer),
                  })
                }
              />
            )}
          </section>
          <RecordingControls
            {...(openRecording ? { openRecording } : {})}
            showFiles={galleryFilter !== 'photos'}
            {...(recordingStorage ? { storage: recordingStorage } : {})}
            saveAs={files.saveAs}
            profile={profile}
            live={!!session && hasFrame && !imageView}
            failure={failure}
            frame={() => rendererRef.current?.recordingFrame() ?? null}
            onExport={async (file, { factor, smooth, recorded, measurements }) => {
              const canvas = document.createElement('canvas');
              const exported = document.createElement('canvas');
              const renderer = new FrameRenderer(
                canvas,
                document.createElement('canvas'),
                document.createElement('output'),
                document.createElement('p'),
                document.createElement('output'),
              );
              const sidecar = (await recordingStorage?.list())?.find((item) =>
                ['.audio-v2.pcm', '.audio-v1.webm'].some(
                  (suffix) => item.name === file.name.replace(/\.irvis$/, suffix),
                ),
              );
              const audio = sidecar
                ? new Blob(
                    [(await sidecar.source.read(0, await sidecar.source.size())).slice().buffer],
                    {
                      type: sidecar.name.endsWith('.pcm')
                        ? 'application/x-irvis-audio'
                        : 'audio/webm',
                    },
                  )
                : undefined;
              const bytes = await exportMp4(
                file.source,
                exported,
                (frame, view) => {
                  const config = recorded
                    ? recordedView(view, current.current)
                    : structuredClone(current.current);
                  renderer.draw(
                    { kind: 'thermal', frame },
                    profile,
                    profile.videoModes.find((m) => m.layout)!,
                    config,
                  );
                  renderer.exportFrame(exported, factor, smooth, measurements);
                },
                audio,
              );
              // Only on request, and not kept by the app: the user chooses where it goes.
              await files.saveAs(file.name.replace(/\.irvis$/, '.mp4'), memoryByteSource(bytes));
            }}
            onPlayback={async (player) => {
              await stop();
              playbackRef.current?.close();
              playbackRef.current = player;
              chartRef.current?.clear();
              mapRef.current?.clear();
              photoGeneration.current++;
              startColours('temperature');
              const opening = generation.current;
              setPhotoName('Recording');
              setError('');
              playbackCorrectionOverride.current = false;
              const correction = photoCorrection(player.reader.header.viewState);
              let recordedCorrection = JSON.stringify(correction);
              setAnalysisRevision((value) => value + 1);
              player.recordedViewState.subscribe((view) => {
                if (playbackRef.current !== player || playbackCorrectionOverride.current) return;
                const correction = photoCorrection(view);
                const signature = JSON.stringify(correction);
                if (signature === recordedCorrection) return;
                recordedCorrection = signature;
                setSettings((s) => ({ ...s, analysis: { ...s.analysis!, correction } }));
              });
              showSaved(player.reader.header.viewState);
              player.frames.subscribe((frame) => {
                if (playbackRef.current !== player) return;
                latest.current = {
                  frame: { kind: 'thermal', frame },
                  mode: profile.videoModes.find((m) => m.layout)!,
                  generation: generation.current,
                  opening,
                  jumps: player.viewState.getSnapshot().jumps,
                  captureMetadata: {
                    profile: player.reader.header.profile,
                    fps: player.reader.header.fps,
                    path: player.reader.header.path,
                  },
                  source: player,
                };
                setHasFrame(true);
                setStill(false);
              });
            }}
          />
        </div>
        <aside className="settings-panel" aria-label="View settings">
          {imageView && (
            <section className="settings-section">
              <h3>Image only</h3>
              <p className="setting-help">
                This video mode carries no temperature data, so measurements, palettes, temperature
                ranges, photos and recordings are unavailable. Choose a mode without “image only” in
                Video mode to see temperatures.
              </p>
            </section>
          )}
          {!imageView && (
            <AnalysisControls
              key={`${analysisRevision}-${correctionRevision}`}
              value={settings.analysis!}
              newId={newObjectId}
              onChange={(analysis) => {
                if (playbackRef.current && analysis.correction !== settings.analysis!.correction)
                  playbackCorrectionOverride.current = true;
                if (
                  analysis.alarm &&
                  !settings.analysis!.alarm &&
                  typeof AudioContext !== 'undefined'
                ) {
                  audio.current ??= new AudioContext();
                  void audio.current.resume().catch(() => {});
                }
                if (
                  analysis.alarm !== settings.analysis!.alarm ||
                  analysis.threshold !== settings.analysis!.threshold
                )
                  setTriggered(false);
                update({ analysis });
              }}
            />
          )}

          {!imageView && (
            <>
              <section className="settings-section">
                <div className="section-heading">
                  <h3>Palette</h3>
                  <span>{PALETTES.find((p) => p.id === settings.palette)?.name}</span>
                </div>
                <div className="palette-grid" role="group" aria-label="Palette">
                  {PALETTES.map((p) => (
                    <button
                      className="palette-choice"
                      key={p.id}
                      aria-pressed={settings.palette === p.id}
                      onClick={() => update({ palette: p.id })}
                    >
                      <span
                        className="palette-swatch"
                        style={{
                          background: `linear-gradient(90deg, ${p.stops.map((s) => `rgb(${s.color.join(' ')}) ${(s.index / 255) * 100}%`).join(', ')})`,
                        }}
                      />
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              </section>
              <section className="settings-section">
                <div className="section-heading">
                  <h3>Temperature range</h3>
                  <span>°C</span>
                </div>
                {colourMode === 'difference' ? (
                  <p className="setting-help">
                    Difference has its own range, symmetric around zero. The range and Lock scale
                    you set apply again in Temperature and Peak hold.
                  </p>
                ) : (
                  <>
                    <div className="segmented full-width" role="group" aria-label="Range mode">
                      {['auto', 'manual'].map((value) => (
                        <button
                          key={value}
                          aria-pressed={rangeMode === value}
                          onClick={() => {
                            setRangeMode(value);
                            if (value === 'auto') update({ range: null });
                            else if (!invalid) update({ range });
                          }}
                        >
                          {value === 'auto' ? 'Automatic' : 'Manual'}
                        </button>
                      ))}
                    </div>
                    {rangeMode === 'manual' ? (
                      <div className="manual-range">
                        <label>
                          Lower bound (°C)
                          <input
                            type="number"
                            value={lower}
                            onChange={(e) => setLower(e.target.value)}
                          />
                        </label>
                        <label>
                          Upper bound (°C)
                          <input
                            type="number"
                            value={upper}
                            onChange={(e) => setUpper(e.target.value)}
                          />
                        </label>
                        <button
                          className="apply-button"
                          disabled={invalid}
                          onClick={() => update({ range })}
                        >
                          Apply bounds
                        </button>
                        {invalid && (
                          <p role="alert">
                            Lower bound must be below upper bound; both must be finite.
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="setting-help">
                        {colourMode === 'peak'
                          ? 'Colours follow the range of the peaks.'
                          : 'Colours follow the scene’s temperature range.'}
                      </p>
                    )}
                    <label className="switch-label">
                      <input
                        type="checkbox"
                        checked={settings.locked}
                        onChange={(e) => update({ locked: e.target.checked })}
                      />
                      <span>Lock scale</span>
                    </label>
                  </>
                )}
              </section>
            </>
          )}
          <section className="settings-section">
            <div className="section-heading">
              <h3>Orientation</h3>
              <Icon name="rotate" />
            </div>
            <div className="segmented full-width" role="group" aria-label="Rotation">
              {[0, 90, 180, 270].map((r) => (
                <button
                  key={r}
                  disabled={orientationLock}
                  aria-pressed={settings.rotation === r}
                  onClick={() => update({ rotation: r })}
                >
                  {r}°
                </button>
              ))}
            </div>
            <div className="orientation-toggles">
              {(['mirrorX', 'mirrorY'] as const).map((key, i) => (
                <label className="switch-label" key={key}>
                  <input
                    type="checkbox"
                    checked={settings[key]}
                    onChange={(e) => update({ [key]: e.target.checked })}
                  />
                  <span>{['Mirror horizontally', 'Mirror vertically'][i]}</span>
                </label>
              ))}
              <label className="switch-label">
                <input
                  type="checkbox"
                  checked={orientationLock}
                  onChange={(e) => setOrientationLock(e.target.checked)}
                />
                <span>Lock orientation</span>
              </label>
            </div>
          </section>
          {backend.id === 'browser' && !imageView && (
            <section className="settings-section camera-state">
              <h3>Camera state</h3>
              <p className="setting-help">
                {confirmed
                  ? 'Camera mode declared by user.'
                  : 'camera mode unknown, readings assume high gain'}
              </p>
              <p className="setting-help">
                Factory settings are assumed. This does not send a command to the camera.
              </p>
              <label>
                Declared gain
                <select
                  aria-label="Declared gain"
                  value={settings.gain}
                  onChange={(e) => {
                    update({ gain: e.target.value });
                    setConfirmed(true);
                  }}
                >
                  {gainOptions.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
              </label>
              <button className="apply-button" onClick={() => setConfirmed(true)}>
                Confirm camera mode and factory settings
              </button>
            </section>
          )}
          {controls && (
            <CameraControls
              key={backend.id + profile.id + commandSession}
              profile={profile}
              browser={backend.id === 'browser'}
              cameraState={cameraState}
              frames={session?.frames}
              mode={session?.mode}
              resetHostCorrection={() => {
                setSettings((s) => ({ ...s, analysis: { ...s.analysis!, correction: null } }));
                setCorrectionRevision((value) => value + 1);
              }}
              command={
                session && backend.capabilities.deviceControl
                  ? (command ?? session.command)
                  : undefined
              }
            />
          )}
        </aside>
      </div>
    </section>
  );
}
