import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cameraProfiles,
  exportSnapshot,
  IrvisReader,
  memoryByteSource,
  type CameraBackend,
  type CameraSession,
  type RawFrame,
  type RecordingPlayer,
  type ThermalFrame,
} from '@irvis/core';
import { Viewer } from '../src/Viewer.tsx';
import { ReadingsChart } from '../src/readings-chart.ts';
import type { ReadingsHistory } from '../src/readings-history.ts';
import type { RecordingControlsProps } from '../src/RecordingControls.tsx';
import type { Measurement } from '../src/measurements.ts';
import type { ViewSettings } from '../src/render.ts';

const controls = vi.hoisted(() => ({ current: null as RecordingControlsProps | null }));
const draw = vi.hoisted(() => vi.fn());
const history = vi.hoisted(() => ({ current: null as ReadingsHistory | null }));
vi.mock('../src/RecordingControls.tsx', () => ({
  RecordingControls: (props: RecordingControlsProps) => {
    controls.current = props;
    return null;
  },
}));
vi.mock('../src/render.ts', async (original) => ({
  ...(await original<typeof import('../src/render.ts')>()),
  FrameRenderer: class {
    followLine = () => null;
    lookFrom = () => false;
    draw = draw;
    relayoutOverlay = () => {};
    dispose = () => {};
  },
}));

// The history of the chart that the viewer created last.
vi.mock('../src/readings-history.ts', async (original) => {
  const module = await original<typeof import('../src/readings-history.ts')>();
  return {
    ...module,
    ReadingsHistory: class extends module.ReadingsHistory {
      constructor() {
        super();
        history.current = this;
      }
    },
  };
});

const profile = cameraProfiles[0]!;
const thermal = (timestamp: number): ThermalFrame => ({
  width: 1,
  height: 1,
  raw: new Uint16Array([30]),
  timestamp,
  conversion: { kind: 'linear', scale: 1, offset: 0 },
  uncertain: null,
  cameraState: { origin: 'assumed', values: {} },
});
const samples = () => history.current!.samples.map((s) => s.time);
beforeEach(() => {
  // A reading per tracking shortcut that is on and per point, named as the real renderer does.
  draw.mockImplementation((_frame, _profile, mode: { layout: unknown }, settings: ViewSettings) => {
    if (!mode.layout) return null;
    const { tracking, objects } = settings.analysis!;
    return [
      ...Object.entries(tracking).flatMap(([name, on]) => (on ? [name] : [])),
      ...objects.map((o) => `${o.kind} ${o.id}`),
    ].map((name) => ({ name, celsius: 25 }));
  });
});
afterEach(() => {
  cleanup();
  draw.mockReset();
  controls.current = null;
});

function setup(modeId = 'yuyv-256x384') {
  let emit: (frame: RawFrame) => void = () => {};
  const backend: CameraBackend = {
    id: 'electron',
    capabilities: { exactRaw: true, deviceControl: true, concurrentWith: [] },
    listDevices: () => Promise.resolve([]),
    open: () =>
      Promise.resolve<CameraSession>({
        device: { id: 'cam', label: 'Camera' },
        profile,
        mode: profile.videoModes.find((m) => m.id === modeId)!,
        frames: {
          subscribe: (listener) => {
            emit = listener;
            return () => {};
          },
        },
        command: () => Promise.resolve(),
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
  return {
    commits,
    start: async () => {
      await act(async () => {
        fireEvent.click(screen.getByText('Start', { selector: 'button' }));
        await Promise.resolve();
      });
    },
    frame: (timestamp: number) => drawn(() => emit({ kind: 'thermal', frame: thermal(timestamp) })),
  };
}
/** Runs `change` and waits until the viewer has drawn what it changed. */
async function drawn(change: () => void) {
  const before = draw.mock.calls.length;
  act(change);
  await waitFor(() => expect(draw.mock.calls.length).toBeGreaterThan(before));
}
const canvas = () => screen.getByLabelText('Readings of the last minute');
const hidden = () => canvas().closest('figure')!.hidden;
const objectNames = () =>
  [...screen.getByLabelText<HTMLSelectElement>('Selected object').options].map((o) => o.text);
async function openPlayer(objects: Measurement[] = []) {
  const reader = await IrvisReader.open(
    memoryByteSource(
      await exportSnapshot(thermal(0), {
        profile,
        path: 'exact',
        fps: 1,
        viewState: {
          analysis: {
            objects: objects.map((o) => ({ ...o })),
            tracking: { min: true, max: false, centre: false },
            selected: null,
            highlight: false,
            unit: 'C',
            correction: null,
            alarm: false,
            threshold: 40,
            isotherm: false,
          },
        },
      }),
    ),
  );
  const listeners = new Set<(frame: ThermalFrame) => void>();
  const player: RecordingPlayer = {
    reader,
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
        return () => {
          listeners.delete(listener);
        };
      },
    },
    errors: { subscribe: () => () => {} },
  };
  await act(() => controls.current!.onPlayback(player));
  return (timestamp: number) =>
    drawn(() => {
      for (const listener of listeners) listener(thermal(timestamp));
    });
}

describe('readings chart in the viewer', () => {
  it('adds a sample per frame of the camera, none for a redraw, and commits nothing to React', async () => {
    const { start, frame, commits } = setup();
    fireEvent.click(screen.getByText('Track min'));
    await start();
    await frame(1000);
    expect(hidden()).toBe(true);
    const before = commits.mock.calls.length;
    await frame(1040);
    await frame(1080);
    await waitFor(() => expect(hidden()).toBe(false));
    expect(commits.mock.calls.length).toBe(before);
    expect(samples()).toEqual([1000, 1040, 1080]);
    expect(canvas().getAttribute('role')).toBe('img');
    expect(screen.getByLabelText('Chart legend').textContent).toBe('min');

    await drawn(() => fireEvent.click(screen.getByText('White Hot')));
    expect(samples()).toEqual([1000, 1040, 1080]);
    // React renders of the card leave the chart as it is.
    expect(hidden()).toBe(false);
    await drawn(() => fireEvent.click(screen.getByText('Track max')));
    await waitFor(() =>
      expect(
        [...screen.getByLabelText('Chart legend').children].map((item) => item.textContent),
      ).toEqual(['min', 'max']),
    );
  });
  it('keeps the chart after Stop and starts again with the next session', async () => {
    const { start, frame } = setup();
    fireEvent.click(screen.getByText('Track min'));
    await start();
    await frame(1000);
    await frame(1040);
    await waitFor(() => expect(hidden()).toBe(false));
    await act(async () => {
      fireEvent.click(screen.getByText('Stop', { selector: 'button' }));
      await Promise.resolve();
    });
    expect(hidden()).toBe(false);
    await start();
    await waitFor(() => expect(hidden()).toBe(true));
    // A later time on the same clock: only the session tells the two apart.
    await frame(1080);
    expect(samples()).toEqual([1080]);
  });
  it('follows a recording, through Stop, and starts again when moved back or for another file', async () => {
    const { start, frame } = setup();
    fireEvent.click(screen.getByText('Track min'));
    await start();
    await frame(0);
    const first = await openPlayer();
    await first(100);
    await first(200);
    expect(samples()).toEqual([100, 200]);
    // Stop pauses a recording; playing on continues the same history.
    await drawn(() => fireEvent.click(screen.getByText('Stop', { selector: 'button' })));
    await first(300);
    expect(samples()).toEqual([100, 200, 300]);
    await first(200);
    expect(samples()).toEqual([200]);
    await first(300);
    await waitFor(() => expect(hidden()).toBe(false));
    const second = await openPlayer();
    await waitFor(() => expect(hidden()).toBe(true));
    await second(400);
    expect(samples()).toEqual([400]);
  });
  it('never gives a new measurement the name, and so the line, of a deleted one in a session', async () => {
    const { start, frame } = setup();
    await start();
    await frame(0);
    fireEvent.click(screen.getByText('Add point'));
    expect(objectNames()).toEqual(['None', 'Point 1']);
    fireEvent.click(screen.getByText('Delete selected'));
    fireEvent.change(screen.getByLabelText('Offset (°C)'), { target: { value: '7' } });
    fireEvent.click(screen.getByText('Reset camera correction'));
    // The reset remounts the measurement controls, which clears the draft.
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('Offset (°C)').value).toBe('0'),
    );
    fireEvent.click(screen.getByText('Add point'));
    expect(objectNames()).toEqual(['None', 'Point 2']);
  });
  it('counts the measurements a recording brings, so a new one does not take the line of a deleted one', async () => {
    setup();
    const frame = await openPlayer([{ id: 3, kind: 'Point', x: 10, y: 10, x2: 10, y2: 10 }]);
    await frame(0);
    await frame(40);
    // Deleted and added on the same, paused frame: no gap would separate the two.
    fireEvent.change(screen.getByLabelText('Selected object'), { target: { value: '3' } });
    fireEvent.click(screen.getByText('Delete selected'));
    await drawn(() => fireEvent.click(screen.getByText('Add point')));
    expect(objectNames()).toEqual(['None', 'Point 4']);
    await frame(80);
    expect(history.current!.samples.map((s) => [...s.values.keys()])).toEqual([
      ['min', 'Point 3'],
      ['min', 'Point 4'],
      ['min', 'Point 4'],
    ]);
  });
  it('counts the measurements that Start brings back to the camera', async () => {
    const { start, frame } = setup();
    fireEvent.click(screen.getByText('Add point'));
    fireEvent.click(screen.getByText('Add point'));
    await openPlayer();
    expect(objectNames()).toEqual(['None']);
    await start();
    await frame(0);
    expect(objectNames()).toEqual(['None', 'Point 1', 'Point 2']);
    fireEvent.change(screen.getByLabelText('Selected object'), { target: { value: '2' } });
    fireEvent.click(screen.getByText('Delete selected'));
    fireEvent.click(screen.getByText('Add point'));
    expect(objectNames()).toEqual(['None', 'Point 1', 'Point 3']);
  });
  it('leaves a gap for a frame that cannot be drawn', async () => {
    const { start, frame } = setup();
    fireEvent.click(screen.getByText('Track min'));
    await start();
    await frame(0);
    draw.mockImplementationOnce(() => {
      throw new Error('Broken frame');
    });
    await frame(40);
    await frame(80);
    expect(history.current!.samples.map((s) => s.values.size)).toEqual([1, 0, 1]);
  });
  it('measures the chart again when its canvas or the pixel density changes', () => {
    const resized = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private callback: () => void;
        constructor(callback: () => void) {
          this.callback = callback;
        }
        observe(element: Element) {
          resized.set(element, this.callback);
        }
        disconnect() {}
      },
    );
    let densityChanged = () => {};
    vi.stubGlobal('matchMedia', () => ({
      addEventListener: (_type: string, listener: () => void) => (densityChanged = listener),
      removeEventListener: () => {},
    }));
    const relayout = vi.spyOn(ReadingsChart.prototype, 'relayout');
    try {
      setup();
      resized.get(canvas())!();
      expect(relayout).toHaveBeenCalledTimes(1);
      densityChanged();
      expect(relayout).toHaveBeenCalledTimes(2);
    } finally {
      cleanup();
      relayout.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it('is hidden for a photo and in a mode without temperature data', async () => {
    const { start, frame } = setup();
    fireEvent.click(screen.getByText('Track min'));
    await start();
    await frame(0);
    await frame(40);
    await waitFor(() => expect(hidden()).toBe(false));
    const photo = await exportSnapshot(thermal(80), {
      profile,
      path: 'exact',
      fps: 25,
      viewState: {},
    });
    await drawn(() =>
      fireEvent.change(screen.getByLabelText('Open thermal photo'), {
        target: { files: [new File([photo.slice().buffer], 'photo.irvis')] },
      }),
    );
    await waitFor(() => expect(hidden()).toBe(true));
    cleanup();

    const image = setup(profile.videoModes.find((m) => !m.layout)!.id);
    await image.start();
    await image.frame(0);
    await image.frame(40);
    expect(hidden()).toBe(true);
  });
});
