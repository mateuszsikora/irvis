import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cameraProfiles,
  exportSnapshot,
  memoryByteSource,
  type CameraBackend,
  type RawFrame,
  type ThermalFrame,
} from '@irvis/core';
import { Viewer } from '../src/Viewer.tsx';
import { NO_WEBGL2 } from '../src/sharp.ts';
import type { RecordingControlsProps } from '../src/RecordingControls.tsx';
import { fake2d, fakeWebGl, type FakeWebGl } from './fake-webgl.ts';

const controls = vi.hoisted(() => ({ current: null as RecordingControlsProps | null }));
vi.mock('../src/RecordingControls.tsx', () => ({
  RecordingControls: (props: RecordingControlsProps) => {
    controls.current = props;
    return null;
  },
}));
const exported = vi.hoisted(() => vi.fn());
vi.mock('@irvis/media', async (original) => ({
  ...(await original<typeof import('@irvis/media')>()),
  exportMp4: exported,
}));

let contexts: Map<HTMLCanvasElement, FakeWebGl | null>;
let next: () => FakeWebGl | null;
beforeEach(() => {
  contexts = new Map();
  next = () => fakeWebGl();
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('ImageData', function (data: Uint8ClampedArray, width: number, height: number) {
    return { data, width, height };
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string,
  ) {
    if (kind !== 'webgl2') return fake2d();
    if (!contexts.has(this)) contexts.set(this, next());
    return contexts.get(this)?.context ?? null;
  });
});
afterEach(() => {
  cleanup();
  exported.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const profile = cameraProfiles[0]!;
const frame: ThermalFrame = {
  width: 2,
  height: 1,
  raw: new Uint16Array([30, 40]),
  timestamp: 0,
  conversion: { kind: 'linear', scale: 1, offset: 0 },
  uncertain: null,
  cameraState: { origin: 'assumed', values: {} },
};

async function start(modeId = 'yuyv-256x384') {
  let emit: (frame: RawFrame) => void = () => {};
  const close = vi.fn(() => Promise.resolve());
  const backend: CameraBackend = {
    id: 'replay',
    capabilities: { exactRaw: true, deviceControl: false, concurrentWith: [] },
    listDevices: () => Promise.resolve([]),
    open: () =>
      Promise.resolve({
        device: { id: 'demo', label: 'Demo' },
        profile,
        mode: profile.videoModes.find((m) => m.id === modeId)!,
        frames: {
          subscribe: (listener) => {
            emit = listener;
            return () => {};
          },
        },
        close,
      }),
  };
  const view = render(
    <Viewer
      files={{ saveAs: () => Promise.resolve() }}
      device="demo"
      modeId={modeId}
      backend={backend}
      profile={profile}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByText('Start', { selector: 'button' }));
    await Promise.resolve();
  });
  let tick = 0;
  return {
    ...view,
    close,
    /** Delivers a frame whose first pixel reads `celsius`. */
    emit: (celsius = 30) =>
      act(() =>
        emit({
          kind: 'thermal',
          frame: { ...frame, raw: new Uint16Array([celsius, 40]), timestamp: tick++ },
        }),
      ),
    sharp: () => view.container.querySelector<HTMLCanvasElement>('.sharp-picture'),
  };
}
const rendering = (name: string) =>
  within(screen.getByRole('group', { name: 'Rendering' })).getByText<HTMLButtonElement>(name);
const pressed = () =>
  ['Clear', 'Smooth', 'Sharp'].filter((n) => rendering(n).getAttribute('aria-pressed') === 'true');
const contours = () => screen.getByLabelText<HTMLSelectElement>('Contours');
const readings = () => screen.getByLabelText('Measurement readings').textContent;

describe('rendering controls', () => {
  it('offer Clear, Smooth and Sharp, and contours in the selected unit in Sharp only', async () => {
    const view = await start();
    view.emit();
    expect(pressed()).toEqual(['Clear']);
    expect(contours().disabled).toBe(true);
    expect(contours().value).toBe('0');
    const why = screen.getByText('Contours are available in Sharp only.');
    expect(contours().getAttribute('aria-describedby')).toBe(why.id);
    fireEvent.click(rendering('Sharp'));
    await waitFor(() => expect(view.sharp()).not.toBeNull());
    expect(pressed()).toEqual(['Sharp']);
    expect(screen.getByText(/Sharp · 0°/)).toBeTruthy();
    expect(contours().disabled).toBe(false);
    expect(screen.queryByText('Contours are available in Sharp only.')).toBeNull();
    const options = () => [...contours().options].map((o) => o.text);
    expect(options()).toEqual(['Off', '0.5 °C', '1 °C', '2 °C', '5 °C']);
    fireEvent.change(screen.getByLabelText('Temperature unit'), { target: { value: 'F' } });
    expect(options()).toEqual(['Off', '0.5 °F', '1 °F', '2 °F', '5 °F']);
    fireEvent.change(contours(), { target: { value: '0.5' } });
    const gl = contexts.get(view.sharp()!)!;
    fireEvent.click(rendering('Smooth'));
    await waitFor(() => expect(view.sharp()).toBeNull());
    expect(gl.loseContext).toHaveBeenCalledOnce();
    expect(contours().disabled).toBe(true);
    expect(screen.getByLabelText('Thermal image').style.imageRendering).toBe('auto');
  });

  it('disable Sharp and say why without WebGL 2', async () => {
    next = () => null;
    const view = await start();
    view.emit();
    expect(rendering('Sharp').disabled).toBe(true);
    expect(rendering('Sharp').getAttribute('aria-describedby')).toBe(
      screen.getByText(NO_WEBGL2).id,
    );
    expect(contours().disabled).toBe(true);
    fireEvent.click(rendering('Smooth'));
    expect(pressed()).toEqual(['Smooth']);
  });

  it('disable Sharp and say why in a video mode without temperatures', async () => {
    await start('yuyv-256x192');
    expect(rendering('Sharp').disabled).toBe(true);
    expect(
      screen.getByText('Sharp needs temperatures, and this video mode has none.'),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Contours')).toBeNull();
  });

  it('return to Clear with a message when Sharp does not start, while the camera goes on', async () => {
    const view = await start();
    fireEvent.click(screen.getByText('Track min', { selector: 'button' }));
    view.emit();
    next = () => null;
    fireEvent.click(rendering('Sharp'));
    const alert = await screen.findByText(
      'Sharp could not start: WebGL 2 is unavailable. The view is back to Clear.',
    );
    expect(pressed()).toEqual(['Clear']);
    view.emit(25);
    await waitFor(() => expect(readings()).toBe('min: 25.0 °C'));
    expect(view.close).not.toHaveBeenCalled();
    // Choosing a rendering dismisses the message, and Sharp can be tried again.
    next = () => fakeWebGl();
    fireEvent.click(rendering('Sharp'));
    await waitFor(() => expect(view.sharp()).not.toBeNull());
    expect(alert.isConnected).toBe(false);
  });

  it('return to Clear with a message when the device is lost, while the camera goes on', async () => {
    const view = await start();
    fireEvent.click(screen.getByText('Track min', { selector: 'button' }));
    view.emit();
    fireEvent.click(rendering('Sharp'));
    await waitFor(() => expect(view.sharp()).not.toBeNull());
    act(() => void view.sharp()!.dispatchEvent(new Event('webglcontextlost')));
    expect(
      screen.getByText('Sharp stopped: the graphics device was lost. The view is back to Clear.'),
    ).toBeTruthy();
    expect(pressed()).toEqual(['Clear']);
    expect(view.sharp()).toBeNull();
    // What a recording takes from the viewer goes on too.
    expect(controls.current!.live).toBe(true);
    expect(controls.current!.failure).toBe('');
    view.emit(25);
    await waitFor(() => expect(readings()).toBe('min: 25.0 °C'));
    expect(controls.current!.frame()!.frame.raw[0]).toBe(25);
  });

  it('release the graphics device when the viewer closes', async () => {
    const view = await start();
    view.emit();
    fireEvent.click(rendering('Sharp'));
    await waitFor(() => expect(view.sharp()).not.toBeNull());
    const gl = contexts.get(view.sharp()!)!;
    view.unmount();
    expect(gl.loseContext).toHaveBeenCalledOnce();
  });

  it('do not reach an MP4 export', async () => {
    const view = await start();
    view.emit();
    fireEvent.click(rendering('Sharp'));
    await waitFor(() => expect(view.sharp()).not.toBeNull());
    fireEvent.change(contours(), { target: { value: '1' } });
    const before = contexts.size;
    exported.mockImplementation(
      (_source, _canvas, drawFrame: (frame: ThermalFrame, view: Record<string, never>) => void) => {
        drawFrame(frame, {});
        return Promise.resolve(new Uint8Array(1));
      },
    );
    const bytes = await exportSnapshot(frame, { profile, path: 'exact', fps: 1, viewState: {} });
    for (const recorded of [true, false])
      await act(() =>
        controls.current!.onExport(
          { name: 'a.irvis', source: memoryByteSource(bytes) },
          { factor: 2, smooth: false, measurements: true, recorded },
        ),
      );
    expect(exported).toHaveBeenCalledTimes(2);
    // No new graphics context: the export drew its frames in Clear.
    expect(contexts.size).toBe(before);
  });
});
