import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import type { Colours, ViewSettings } from '../src/render.ts';

const controls = vi.hoisted(() => ({ current: null as RecordingControlsProps | null }));
const draw = vi.hoisted(() => vi.fn());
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
    recordingFrame = () => null;
    exportFrame = () => {};
    dispose = () => {};
  },
}));
vi.mock('@irvis/media', async (original) => ({
  ...(await original<typeof import('@irvis/media')>()),
  // Draws one frame, as the export does for each frame of the file.
  exportMp4: (
    _source: unknown,
    _canvas: unknown,
    drawFrame: (frame: ThermalFrame, view: Record<string, never>) => void,
  ) => {
    drawFrame(frame, {});
    return Promise.resolve(new Uint8Array(1));
  },
}));
afterEach(() => {
  cleanup();
  draw.mockReset();
});

const profile = cameraProfiles[0]!;
const frame: ThermalFrame = {
  width: 1,
  height: 1,
  raw: new Uint16Array([30]),
  timestamp: 0,
  conversion: { kind: 'linear', scale: 1, offset: 0 },
  uncertain: null,
  cameraState: { origin: 'assumed', values: {} },
};
const file = () => exportSnapshot(frame, { profile, path: 'exact', fps: 1, viewState: {} });

async function start() {
  let emit: (frame: RawFrame) => void = () => {};
  const backend: CameraBackend = {
    id: 'replay',
    capabilities: { exactRaw: true, deviceControl: false, concurrentWith: [] },
    listDevices: () => Promise.resolve([]),
    open: () =>
      Promise.resolve({
        device: { id: 'demo', label: 'Demo' },
        profile,
        mode: profile.videoModes[0]!,
        frames: {
          subscribe: (listener) => {
            emit = listener;
            return () => {};
          },
        },
        close: () => Promise.resolve(),
      }),
  };
  const { container } = render(
    <Viewer
      files={{ saveAs: () => Promise.resolve() }}
      device="demo"
      modeId="yuyv-256x384"
      backend={backend}
      profile={profile}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByText('Start', { selector: 'button' }));
    await Promise.resolve();
  });
  act(() => emit({ kind: 'thermal', frame }));
  await waitFor(() => expect(draw).toHaveBeenCalled());
  return { container, emit: () => emit({ kind: 'thermal', frame }) };
}
const button = (name: string) =>
  within(screen.getByRole('group', { name: 'Colours show' })).getByText<HTMLButtonElement>(name);
const colours = () => draw.mock.lastCall?.[4] as Colours | undefined;
const badge = (container: HTMLElement) =>
  container.querySelector('.colour-mode-badge')?.textContent ?? null;
/** Clicks and waits for the draw that follows. */
async function click(element: HTMLElement) {
  const calls = draw.mock.calls.length;
  fireEvent.click(element);
  await waitFor(() => expect(draw.mock.calls.length).toBeGreaterThan(calls));
}
async function openPhoto(container: HTMLElement) {
  const input = container.querySelector<HTMLInputElement>('[aria-label="Tools"] input[type=file]')!;
  const bytes = await file();
  fireEvent.change(input, {
    target: { files: [new File([bytes.slice().buffer], 'photo.irvis')] },
  });
  await screen.findByText('Photo analysis', { selector: 'h2' });
}

describe('colour mode controls', () => {
  it('start in Temperature and say when another mode is on', async () => {
    const { container } = await start();
    expect(button('Temperature').getAttribute('aria-pressed')).toBe('true');
    expect(colours()?.mode).toBe('temperature');
    expect(badge(container)).toBeNull();
    await click(button('Difference'));
    expect(colours()?.mode).toBe('difference');
    expect(button('Difference').getAttribute('aria-pressed')).toBe('true');
    expect(badge(container)).toBe('Difference');
    expect(container.querySelector('.scale-caption')?.textContent).toContain('Symmetric range');
    await click(button('Peak hold'));
    expect(colours()?.mode).toBe('peak');
    expect(badge(container)).toBe('Peak hold');
    await click(button('Temperature'));
    expect(colours()?.mode).toBe('temperature');
    expect(badge(container)).toBeNull();
  });

  it('start again with their button, not with the palette or the unit', async () => {
    await start();
    for (const [mode, action] of [
      ['Difference', 'Take new reference'],
      ['Peak hold', 'Restart peaks'],
    ] as const) {
      expect(screen.queryByText(action)).toBeNull();
      await click(button(mode));
      const first = colours()!.start;
      await click(screen.getByText('Viridis', { selector: 'button span' }));
      fireEvent.change(screen.getByLabelText('Temperature unit'), { target: { value: 'F' } });
      await waitFor(() =>
        expect((draw.mock.lastCall![3] as ViewSettings).analysis?.unit).toBe('F'),
      );
      // Pressing the mode that is on changes nothing either.
      fireEvent.click(button(mode));
      await click(screen.getByText('Magma', { selector: 'button span' }));
      expect(colours()!.start).toBe(first);
      await click(screen.getByText(action));
      expect(colours()!.start).not.toBe(first);
      fireEvent.change(screen.getByLabelText('Temperature unit'), { target: { value: 'C' } });
    }
  });

  it('keep the reference on Stop and start again with the next session', async () => {
    const { emit } = await start();
    await click(button('Difference'));
    const first = colours()!.start;
    await act(async () => {
      fireEvent.click(screen.getByText('Stop', { selector: 'button' }));
      await Promise.resolve();
    });
    await click(screen.getByText('Viridis', { selector: 'button span' }));
    expect(colours()!.start).toBe(first);
    await act(async () => {
      fireEvent.click(screen.getByText('Start', { selector: 'button' }));
      await Promise.resolve();
    });
    const calls = draw.mock.calls.length;
    act(emit);
    await waitFor(() => expect(draw.mock.calls.length).toBeGreaterThan(calls));
    expect(colours()?.mode).toBe('difference');
    expect(colours()!.start).not.toBe(first);
  });

  it('keep the manual range and Lock scale while Difference hides them', async () => {
    await start();
    fireEvent.click(screen.getByText('Manual'));
    fireEvent.change(screen.getByLabelText('Lower bound (°C)'), { target: { value: '5' } });
    fireEvent.click(screen.getByText('Apply bounds'));
    await click(screen.getByLabelText('Lock scale'));
    await click(button('Difference'));
    expect(screen.queryByText('Manual')).toBeNull();
    expect(screen.queryByLabelText('Lock scale')).toBeNull();
    expect(screen.getByText(/Difference has its own range, symmetric around zero/)).toBeTruthy();
    await click(button('Temperature'));
    expect(screen.getByText('Manual').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText<HTMLInputElement>('Lower bound (°C)').value).toBe('5');
    expect(screen.getByLabelText<HTMLInputElement>('Lock scale').checked).toBe(true);
    expect(draw.mock.lastCall?.[3]).toMatchObject({
      range: { minCelsius: 5, maxCelsius: 40 },
      locked: true,
    });
  });

  it('open a photo in Temperature, with the other modes unavailable until the next frame of a camera', async () => {
    const { container, emit } = await start();
    await click(button('Difference'));
    draw.mockClear();
    await openPhoto(container);
    await waitFor(() => expect(draw).toHaveBeenCalled());
    const photos = draw.mock.calls.filter(
      ([input]) => (input as { frame: ThermalFrame }).frame !== frame,
    );
    expect(photos.length).toBeGreaterThan(0);
    expect(photos.every((call) => (call[4] as Colours).mode === 'temperature')).toBe(true);
    expect(badge(container)).toBeNull();
    expect(button('Difference').disabled).toBe(true);
    expect(button('Peak hold').disabled).toBe(true);
    expect(
      screen.getByText('Difference and Peak hold need more than one frame; a photo has one.'),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText('Start', { selector: 'button' }));
      await Promise.resolve();
    });
    // Until then the readings are the photo's.
    expect(button('Difference').disabled).toBe(true);
    act(emit);
    expect(button('Difference').disabled).toBe(false);
  });

  it('open a recording in Temperature and start again when it moves to another time, not on Stop', async () => {
    const { container } = await start();
    await click(button('Peak hold'));
    const reader = await IrvisReader.open(memoryByteSource(await file()));
    let jumps = 0;
    let deliver: (frame: ThermalFrame) => void = () => {};
    const player: RecordingPlayer = {
      reader,
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setRate: vi.fn(),
      close: vi.fn(),
      viewState: {
        getSnapshot: () => ({ position: 0, duration: 9, paused: true, rate: 1, jumps }),
        subscribe: () => () => {},
      },
      recordedViewState: { subscribe: () => () => {} },
      frames: {
        subscribe: (listener) => {
          deliver = listener;
          return () => {};
        },
      },
      errors: { subscribe: () => () => {} },
    };
    await act(() => controls.current!.onPlayback(player));
    const next = async () => {
      const calls = draw.mock.calls.length;
      act(() => deliver({ ...frame }));
      await waitFor(() => expect(draw.mock.calls.length).toBeGreaterThan(calls));
    };
    await next();
    expect(colours()?.mode).toBe('temperature');
    expect(badge(container)).toBeNull();
    await click(button('Difference'));
    const first = colours()!.start;
    await next();
    expect(colours()!.start).toBe(first);
    // Stop pauses the recording; its frame, and those after Play, go on with the same reference.
    await act(async () => {
      fireEvent.click(screen.getByText('Stop', { selector: 'button' }));
      await Promise.resolve();
    });
    await click(screen.getByText('Viridis', { selector: 'button span' }));
    expect(colours()!.start).toBe(first);
    await next();
    expect(colours()!.start).toBe(first);
    jumps++;
    await next();
    expect(colours()?.mode).toBe('difference');
    expect(colours()!.start).not.toBe(first);
  });

  it('export an MP4 in Temperature whatever is on screen', async () => {
    await start();
    await click(button('Difference'));
    for (const recorded of [true, false]) {
      draw.mockClear();
      await act(() =>
        controls.current!.onExport(
          { name: 'a.irvis', source: memoryByteSource(new Uint8Array()) },
          { factor: 1, smooth: false, measurements: true, recorded },
        ),
      );
      // No colours: the renderer's default is Temperature.
      expect(draw.mock.calls[0]).toHaveLength(4);
      expect(JSON.stringify(draw.mock.calls[0]![3])).not.toContain('difference');
    }
  });
});
