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
} from '@irvis/core';
import { Viewer } from '../src/Viewer.tsx';
import type { RecordingControlsProps } from '../src/RecordingControls.tsx';
import type { Measurement } from '../src/measurements.ts';
import { recordCanvases, type Drawing } from './fake-canvas.ts';

const controls = vi.hoisted(() => ({ current: null as RecordingControlsProps | null }));
vi.mock('../src/RecordingControls.tsx', () => ({
  RecordingControls: (props: RecordingControlsProps) => {
    controls.current = props;
    return null;
  },
}));

let drawingOf: (canvas: HTMLCanvasElement) => Drawing;
beforeEach(() => {
  drawingOf = recordCanvases();
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(464);
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(162);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const profile = cameraProfiles[0]!;
/** 5 × 5 pixels, warmer to the right by a degree per pixel from `celsius`. */
const thermal = (celsius: number, timestamp = 0): ThermalFrame => ({
  width: 5,
  height: 5,
  raw: Uint16Array.from({ length: 25 }, (_, i) => celsius + (i % 5)),
  timestamp,
  conversion: { kind: 'linear', scale: 1, offset: 0 },
  uncertain: null,
  cameraState: { origin: 'assumed', values: {} },
});

function setup(modeId = 'yuyv-256x384') {
  let emit: (frame: RawFrame) => void = () => {};
  const mode = profile.videoModes.find((m) => m.id === modeId)!;
  const backend: CameraBackend = {
    id: 'electron',
    capabilities: { exactRaw: true, deviceControl: false, concurrentWith: [] },
    listDevices: () => Promise.resolve([]),
    open: () =>
      Promise.resolve({
        device: { id: 'cam', label: 'Camera' },
        profile,
        mode,
        frames: {
          subscribe: (listener) => {
            emit = listener;
            return () => {};
          },
        },
        close: () => Promise.resolve(),
      }),
  };
  const commits = vi.fn();
  render(
    <Profiler id="viewer" onRender={commits}>
      <Viewer
        files={{ saveAs: () => Promise.resolve() }}
        device="cam"
        modeId={modeId}
        backend={backend}
        profile={profile}
      />
    </Profiler>,
  );
  let time = 0;
  return {
    commits,
    start: async () => {
      await act(async () => {
        fireEvent.click(screen.getByText('Start', { selector: 'button' }));
        await Promise.resolve();
      });
    },
    frame: (celsius: number) =>
      act(() => emit({ kind: 'thermal', frame: thermal(celsius, (time += 40)) })),
    image: () =>
      act(() =>
        emit({
          kind: 'yuyv',
          width: mode.width,
          height: mode.height,
          timestamp: 0,
          data: new Uint8Array(mode.width * mode.height * 2),
        }),
      ),
  };
}
const canvas = () => document.querySelector<HTMLCanvasElement>('.line-profile canvas')!;
const figure = () => canvas().closest('figure')!;
/** The line named on the visible profile, or null while it is hidden. */
const shown = () => (figure().hidden ? null : figure().querySelector('strong')!.textContent);
const labels = () => drawingOf(canvas()).texts.map((t) => t.text);
const select = (id: string) =>
  fireEvent.change(screen.getByLabelText('Selected object'), { target: { value: id } });
const add = (kind: string) => fireEvent.click(screen.getByText(`Add ${kind}`));
const line = (id: number): Measurement => ({ id, kind: 'Line', x: 0, y: 0, x2: 100, y2: 0 });
/** A photo with `objects`, of a frame or of `thermal` from a temperature. */
const snapshot = (
  photo: number | ThermalFrame,
  objects: Measurement[],
  selected: number | null = null,
) =>
  exportSnapshot(typeof photo === 'number' ? thermal(photo) : photo, {
    profile,
    path: 'exact',
    fps: 25,
    viewState: {
      analysis: {
        objects: objects.map((o) => ({ ...o })),
        tracking: { min: false, max: false, centre: false },
        selected,
        highlight: false,
        unit: 'C',
        correction: null,
        alarm: false,
        threshold: 40,
        isotherm: false,
      },
    },
  });
async function openPhoto(bytes: Uint8Array) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Open thermal photo'), {
      target: { files: [new File([bytes.slice().buffer], 'photo.irvis')] },
    });
    await Promise.resolve();
  });
}

describe('line profile in the viewer', () => {
  it('follows a live camera without a React commit, and a line that is moved', async () => {
    const { start, frame, commits } = setup();
    add('line');
    await start();
    frame(20);
    await waitFor(() => expect(labels()).toContain('max 23.0 °C'));
    expect(screen.getByRole('slider', { name: 'Temperature profile of Line 1' })).toBe(canvas());
    const before = commits.mock.calls.length;
    frame(40);
    await waitFor(() => expect(labels()).toContain('max 43.0 °C'));
    expect(commits.mock.calls.length).toBe(before);
    // Moved while no new frame comes.
    fireEvent.change(screen.getByLabelText('x2 (%)'), { target: { value: '100' } });
    await waitFor(() => expect(labels()).toContain('max 44.0 °C'));
  });
  it('stays with a line through other selections, until another is selected or it is deleted', async () => {
    const { start, frame } = setup();
    await start();
    frame(20);
    add('point');
    expect(shown()).toBeNull();
    add('line');
    await waitFor(() => expect(shown()).toBe('Line 2'));
    add('line');
    await waitFor(() => expect(shown()).toBe('Line 3'));
    add('area');
    select('1');
    frame(21);
    await waitFor(() => expect(labels()).toContain('max 24.0 °C'));
    expect(shown()).toBe('Line 3');
    select('3');
    fireEvent.click(screen.getByText('Delete selected'));
    await waitFor(() => expect(shown()).toBe('Line 2'));
    fireEvent.click(screen.getByText('Clear measurements'));
    await waitFor(() => expect(shown()).toBeNull());
  });
  it('shows the lines of a photo, and the line of the camera again after Start', async () => {
    const { start, frame } = setup();
    add('line');
    add('line');
    add('point');
    await start();
    frame(20);
    await waitFor(() => expect(shown()).toBe('Line 2'));
    // Its Line 2 is another one than the camera's: the first line is shown.
    await openPhoto(await snapshot(30, [line(1), line(2)]));
    await waitFor(() => expect(shown()).toBe('Line 1'));
    await waitFor(() => expect(labels()).toContain('max 34.0 °C'));
    canvas().focus();
    fireEvent.keyDown(canvas(), { key: 'End' });
    await waitFor(() => expect(figure().textContent).toContain('4 px · 34.0 °C'));
    canvas().blur();
    await waitFor(() => expect(figure().textContent).toBe('Line 1'));
    await openPhoto(await snapshot(30, [line(1), line(2)], 2));
    await waitFor(() => expect(shown()).toBe('Line 2'));
    await openPhoto(await snapshot(30, []));
    await waitFor(() => expect(shown()).toBeNull());
    await start();
    frame(20);
    await waitFor(() => expect(labels()).toContain('max 23.0 °C'));
    expect(shown()).toBe('Line 2');
  });
  it('shows a photo whose temperatures are too large for the axis to count in steps', async () => {
    setup();
    const huge: ThermalFrame = {
      ...thermal(0),
      raw: new Uint16Array(25),
      conversion: { kind: 'linear', scale: 1, offset: 2e15 },
    };
    await openPhoto(await snapshot(huge, [line(1)]));
    await waitFor(() => expect(labels()).toContain('max 2000000000000000.0 °C'));
    expect(shown()).toBe('Line 1');
  });
  it('follows a playing recording and stays while it is paused', async () => {
    setup();
    const listeners = new Set<(frame: ThermalFrame) => void>();
    const player: RecordingPlayer = {
      reader: await IrvisReader.open(memoryByteSource(await snapshot(20, [line(7)]))),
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
    for (const celsius of [20, 30]) {
      act(() => listeners.forEach((listener) => listener(thermal(celsius))));
      await waitFor(() => expect(labels()).toContain(`max ${celsius + 4}.0 °C`));
      expect(shown()).toBe('Line 7');
    }
    fireEvent.change(screen.getByLabelText('Temperature unit'), { target: { value: 'K' } });
    await waitFor(() => expect(labels()).toContain('max 307.1 K'));
  });
  it('is hidden in a mode without temperature data', async () => {
    const { start, image } = setup(profile.videoModes.find((m) => !m.layout)!.id);
    await start();
    image();
    await waitFor(() =>
      expect(screen.getByLabelText('Colour bounds').textContent).toBe('No temperature data'),
    );
    expect(shown()).toBeNull();
  });
});
