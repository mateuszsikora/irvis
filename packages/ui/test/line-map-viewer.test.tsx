import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cameraProfiles,
  exportSnapshot,
  IrvisReader,
  memoryByteSource,
  type CameraBackend,
  type RawFrame,
  type RecordingPlayer,
  type ThermalFrame,
  type YuyvFrame,
} from '@irvis/core';
import { Viewer } from '../src/Viewer.tsx';
import type { LineHistory } from '../src/line-history.ts';
import type { RecordingControlsProps } from '../src/RecordingControls.tsx';
import { recordCanvases, type Drawing } from './fake-canvas.ts';

const controls = vi.hoisted(() => ({ current: null as RecordingControlsProps | null }));
const history = vi.hoisted(() => ({ current: null as LineHistory | null }));
vi.mock('../src/RecordingControls.tsx', () => ({
  RecordingControls: (props: RecordingControlsProps) => {
    controls.current = props;
    return null;
  },
}));
// The history of the map that the viewer created last.
vi.mock('../src/line-history.ts', async (original) => {
  const module = await original<typeof import('../src/line-history.ts')>();
  return {
    ...module,
    LineHistory: class extends module.LineHistory {
      constructor() {
        super();
        history.current = this;
      }
    },
  };
});

let drawingOf: (canvas: HTMLCanvasElement) => Drawing;
beforeEach(() => {
  drawingOf = recordCanvases();
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(464);
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(306);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const profile = cameraProfiles[0]!;
/** 5 × 5 pixels, or as high as `height`, warmer to the right by a degree per pixel from `celsius`. */
const thermal = (timestamp: number, celsius = 20, height = 5): ThermalFrame => ({
  width: 5,
  height,
  raw: Uint16Array.from({ length: 5 * height }, (_, i) => celsius + (i % 5)),
  timestamp,
  conversion: { kind: 'linear', scale: 1, offset: 0 },
  uncertain: null,
  cameraState: { origin: 'assumed', values: {} },
});
const analysis = {
  objects: [{ id: 1, kind: 'Line', x: 0, y: 0, x2: 100, y2: 0 }],
  tracking: { min: false, max: false, centre: false },
  selected: null,
  highlight: false,
  unit: 'C',
  correction: null,
  alarm: false,
  threshold: 40,
  isotherm: false,
};
/** A photo, or a recording of one frame, with a line. */
const snapshot = () =>
  exportSnapshot(thermal(0), { profile, path: 'exact', fps: 25, viewState: { analysis } });

function setup() {
  let emit: (frame: RawFrame) => void = () => {};
  let busy = false;
  const backend: CameraBackend = {
    id: 'electron',
    capabilities: { exactRaw: true, deviceControl: false, concurrentWith: [] },
    listDevices: () => Promise.resolve([]),
    open: () => {
      if (busy) return Promise.reject(new Error('Camera is busy'));
      return Promise.resolve({
        device: { id: 'cam', label: 'Camera' },
        profile,
        mode: profile.videoModes.find((m) => m.layout)!,
        frames: {
          subscribe: (listener) => {
            emit = listener;
            return () => {};
          },
        },
        close: () => Promise.resolve(),
      });
    },
  };
  const commits = vi.fn();
  render(
    <Profiler id="viewer" onRender={commits}>
      <Viewer
        files={{ saveAs: () => Promise.resolve() }}
        device="cam"
        modeId={profile.videoModes.find((m) => m.layout)!.id}
        backend={backend}
        profile={profile}
      />
    </Profiler>,
  );
  const send = async (frame: ThermalFrame | YuyvFrame) => {
    act(() => emit('kind' in frame ? frame : { kind: 'thermal', frame }));
    await waitFor(() => expect(times().at(-1)).toBe(frame.timestamp));
  };
  return {
    commits,
    send,
    setBusy: (value: boolean) => (busy = value),
    start: () => press('Start'),
    frame: (...frame: Parameters<typeof thermal>) => send(thermal(...frame)),
  };
}
async function press(text: string) {
  await act(async () => {
    fireEvent.click(screen.getByText(text, { selector: 'button' }));
    await Promise.resolve();
  });
}
/** A camera with a line and frames at 0, 40 and 80 ms. */
async function running() {
  const viewer = setup();
  fireEvent.click(screen.getByText('Add line'));
  await viewer.start();
  for (const time of [0, 40, 80]) await viewer.frame(time);
  return viewer;
}
async function openPhoto() {
  const photo = await snapshot();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Open thermal photo'), {
      target: { files: [new File([photo.slice().buffer], 'photo.irvis')] },
    });
    await Promise.resolve();
  });
}
async function openPlayer() {
  const listeners = new Set<(frame: ThermalFrame) => void>();
  const player: RecordingPlayer = {
    reader: await IrvisReader.open(memoryByteSource(await snapshot())),
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    setRate: vi.fn(),
    close: vi.fn(),
    viewState: {
      getSnapshot: () => ({ position: 0, duration: 0, paused: true, rate: 1, jumps: 0 }),
      subscribe: () => () => {},
    },
    recordedViewState: { subscribe: () => () => {} },
    frames: {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    errors: { subscribe: () => () => {} },
  };
  await act(() => controls.current!.onPlayback(player));
  return async (time: number) => {
    act(() => listeners.forEach((listener) => listener(thermal(time))));
    await waitFor(() => expect(times().at(-1)).toBe(time));
  };
}
/** Two animation frames, so that the viewer has drawn every change before them. */
const settled = () =>
  act(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
const times = () => history.current!.frames.map((frame) => frame.time);
const mapCanvas = () => document.querySelector<HTMLCanvasElement>('.line-map canvas')!;
const profileCanvas = () => document.querySelector<HTMLCanvasElement>('.line-profile canvas')!;
const views = () => document.querySelector<HTMLElement>('.line-views')!;
const button = (text: string) =>
  screen.getByText<HTMLButtonElement>(text, { selector: '.line-views button' });
/** Which of the two is on screen. */
const shown = () =>
  [['profile', profileCanvas()] as const, ['map', mapCanvas()] as const].flatMap(
    ([name, canvas]) => (canvas.closest('figure')!.hidden ? [] : [name]),
  );

describe('line map in the viewer', () => {
  it('starts with the profile, and the map shows what was collected meanwhile', async () => {
    const { frame, commits } = await running();
    expect(shown()).toEqual(['profile']);
    expect(views().hidden).toBe(false);
    expect(button('Profile').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('Last minute'));
    await waitFor(() => expect(shown()).toEqual(['map']));
    expect(button('Last minute').getAttribute('aria-pressed')).toBe('true');
    expect(times()).toEqual([0, 40, 80]);
    expect(screen.getByRole('slider', { name: /^Temperature map of Line 1/ })).toBe(mapCanvas());
    const before = commits.mock.calls.length;
    await frame(120);
    await frame(160, 30);
    expect(commits.mock.calls.length).toBe(before);
    expect([...history.current!.frames.at(-1)!.celsius]).toEqual([31, 32, 33]);
    fireEvent.click(button('Profile'));
    await waitFor(() => expect(shown()).toEqual(['profile']));
    expect(times()).toEqual([0, 40, 80, 120, 160]);
  });
  it('marks the position pointed at on the image, for the view that is shown', async () => {
    await running();
    const overlay = document.querySelector<HTMLCanvasElement>('.measurement-overlay')!;
    const stage = overlay.parentElement!;
    const box = { left: 0, top: 0, width: 400, height: 400 } as DOMRect;
    for (const element of [stage, screen.getByLabelText('Thermal image')])
      vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(box);
    Object.defineProperties(stage, { clientWidth: { value: 400 }, clientHeight: { value: 400 } });
    // Measures the place of the picture again.
    fireEvent.scroll(stage);
    fireEvent.click(button('Last minute'));
    await settled();
    const rings = () => drawingOf(overlay).arcs.filter((a) => a.radius === 6);
    expect(rings()).toEqual([]);
    act(() => mapCanvas().focus());
    await waitFor(() => expect(rings()).toHaveLength(1));
    expect(mapCanvas().closest('figure')!.textContent).toBe('Line 1now · 0.0 px · 21.0 °C');
    fireEvent.click(button('Profile'));
    await waitFor(() => expect(rings()).toEqual([]));
  });
  it('goes on through changes of the palette, range, unit, colours, rotation and mirroring', async () => {
    const { frame } = await running();
    fireEvent.click(button('Last minute'));
    await settled();
    const pixels = () => drawingOf(mapCanvas()).images[0]!.pixels!.data;
    const before = pixels();
    fireEvent.click(screen.getByText('White Hot', { selector: 'button span' }));
    await settled();
    expect(pixels()).not.toEqual(before);
    fireEvent.click(screen.getByText('Manual'));
    fireEvent.click(screen.getByText('Apply bounds'));
    fireEvent.change(screen.getByLabelText('Temperature unit'), { target: { value: 'K' } });
    fireEvent.click(screen.getByLabelText('Lock scale'));
    fireEvent.click(screen.getByText('90°'));
    fireEvent.click(screen.getByLabelText('Mirror horizontally'));
    fireEvent.click(screen.getByLabelText('Mirror vertically'));
    await settled();
    for (const mode of ['Difference', 'Peak hold', 'Temperature']) {
      fireEvent.click(screen.getByText(mode, { selector: 'button' }));
      await settled();
    }
    expect(times()).toEqual([0, 40, 80]);
    expect(drawingOf(mapCanvas()).texts.map((t) => t.text)).toContain('293.1 K');
    await frame(120);
    expect(times()).toEqual([0, 40, 80, 120]);
  });
  it('starts again for another line, a line that is moved and another frame size', async () => {
    const { frame } = await running();
    fireEvent.change(screen.getByLabelText('x2 (%)'), { target: { value: '100' } });
    await waitFor(() => expect(times()).toEqual([80]));
    await frame(120);
    fireEvent.click(screen.getByText('Add line'));
    await waitFor(() => expect(times()).toEqual([120]));
    await frame(160);
    // Another object leaves the line that is shown.
    fireEvent.click(screen.getByText('Add point'));
    await frame(200);
    expect(times()).toEqual([120, 160, 200]);
    await frame(240, 20, 6);
    expect(times()).toEqual([240]);
    fireEvent.click(screen.getByText('Clear measurements'));
    await waitFor(() => expect(times()).toEqual([]));
    await waitFor(() => expect(views().hidden).toBe(true));
    expect(shown()).toEqual([]);
  });
  it('stays after Stop and starts again with the next session', async () => {
    const { start, frame } = await running();
    await press('Stop');
    await settled();
    expect(times()).toEqual([0, 40, 80]);
    await start();
    expect(times()).toEqual([]);
    // A later time on the same clock: only the session tells the two apart.
    await frame(120);
    expect(times()).toEqual([120]);
  });
  it('follows a recording, stands still while paused, and starts again when moved back or for another file', async () => {
    await running();
    fireEvent.click(button('Last minute'));
    const first = await openPlayer();
    await first(1000);
    await first(1400);
    await waitFor(() => expect(shown()).toEqual(['map']));
    await settled();
    expect(times()).toEqual([1000, 1400]);
    await press('Stop');
    await settled();
    await first(1500);
    expect(times()).toEqual([1000, 1400, 1500]);
    await first(1400);
    expect(times()).toEqual([1400]);
    const second = await openPlayer();
    await second(2000);
    expect(times()).toEqual([2000]);
  });
  it('is unavailable for a photo, and back with the camera', async () => {
    const { start, frame, setBusy } = await running();
    fireEvent.click(button('Last minute'));
    await waitFor(() => expect(shown()).toEqual(['map']));
    await openPhoto();
    await waitFor(() => expect(shown()).toEqual(['profile']));
    expect(times()).toEqual([]);
    expect(button('Last minute').disabled).toBe(true);
    expect(button('Profile').getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById(button('Last minute').getAttribute('aria-describedby')!)).toBe(
      screen.getByText('The last minute needs more than one frame; a photo has one.'),
    );
    // The profile stays the photo's when the camera does not open.
    setBusy(true);
    await start();
    await settled();
    expect(screen.getByRole('alert').textContent).toContain('Camera is busy');
    expect(shown()).toEqual(['profile']);
    expect(button('Last minute').disabled).toBe(true);
    expect(button('Profile').getAttribute('aria-pressed')).toBe('true');
    setBusy(false);
    await start();
    await frame(1000);
    await waitFor(() => expect(shown()).toEqual(['map']));
    expect(button('Last minute').disabled).toBe(false);
  });
  it('is back with the first frame of a recording opened after a photo', async () => {
    await running();
    fireEvent.click(button('Last minute'));
    await openPhoto();
    await waitFor(() => expect(button('Last minute').disabled).toBe(true));
    const play = await openPlayer();
    expect(button('Last minute').disabled).toBe(true);
    await play(1000);
    await waitFor(() => expect(shown()).toEqual(['map']));
    expect(button('Last minute').disabled).toBe(false);
    expect(screen.getByText<HTMLButtonElement>('Difference').disabled).toBe(false);
  });
  it('leaves a frame that cannot be measured empty, survives one without colours, and goes on', async () => {
    const { frame, send } = await running();
    fireEvent.click(button('Last minute'));
    await settled();
    await send({ ...thermal(120), raw: new Uint16Array(3) });
    expect([...history.current!.frames.at(-1)!.celsius]).toEqual([NaN, NaN, NaN]);
    // Equal temperatures so large that no range of colours can be made around them.
    const conversion = { kind: 'linear', scale: 1, offset: 2e17 } as const;
    await send({ ...thermal(160), raw: new Uint16Array(25), conversion });
    await settled();
    expect(drawingOf(mapCanvas()).images).toEqual([]);
    await frame(200);
    await settled();
    expect(times()).toEqual([0, 40, 80, 120, 160, 200]);
    expect(drawingOf(mapCanvas()).images).toHaveLength(2);
  });
  it('stays on screen with its place and focus through a frame without readings', async () => {
    const { start, send } = setup();
    fireEvent.click(screen.getByText('Add line'));
    await start();
    // As the desktop app sends them: the gain is unknown while a command runs.
    const { width, height } = profile.videoModes.find((m) => m.layout)!;
    const yuyv = (timestamp: number, gain: string): YuyvFrame => ({
      kind: 'yuyv',
      width,
      height,
      timestamp,
      data: new Uint8Array(width * height * 2).fill(0x48),
      cameraState: { origin: 'camera', values: { gain } },
    });
    await send(yuyv(0, 'high'));
    await waitFor(() => expect(shown()).toEqual(['profile']));
    await send(yuyv(1000, 'unknown'));
    await settled();
    // The profile has nothing to show; the way to the map stays.
    expect(shown()).toEqual([]);
    expect(views().hidden).toBe(false);
    fireEvent.click(button('Last minute'));
    await waitFor(() => expect(shown()).toEqual(['map']));
    act(() => mapCanvas().focus());
    fireEvent.keyDown(mapCanvas(), { key: 'ArrowLeft' });
    await settled();
    const text = () => mapCanvas().closest('figure')!.textContent;
    const before = text();
    expect(before).toMatch(/−1\.0 s · 0\.0 px · .*°C$/);
    await send(yuyv(1040, 'unknown'));
    await settled();
    expect(shown()).toEqual(['map']);
    expect(document.activeElement).toBe(mapCanvas());
    expect(text()).toBe(before);
    expect(history.current!.frames.map((f) => Number.isNaN(f.celsius[0]))).toEqual([
      false,
      true,
      true,
    ]);
    fireEvent.click(screen.getByText('Clear measurements'));
    await waitFor(() => expect(views().hidden).toBe(true));
    expect(shown()).toEqual([]);
  });
});
