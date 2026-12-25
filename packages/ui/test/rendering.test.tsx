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
import { FrameRenderer } from '../src/render.ts';
import { FIRST_VIEW, type SurfaceView } from '../src/surface-view.ts';
import { noWebGl2 } from '../src/webgl.ts';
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
    surface: () => view.container.querySelector<HTMLCanvasElement>('.surface-picture'),
  };
}
const rendering = (name: string) =>
  within(screen.getByRole('group', { name: 'Rendering' })).getByText<HTMLButtonElement>(name);
const pressed = () =>
  ['Clear', 'Smooth', 'Sharp'].filter((n) => rendering(n).getAttribute('aria-pressed') === 'true');
const contours = () => screen.getByLabelText<HTMLSelectElement>('Contours');
const readings = () => screen.getByLabelText('Measurement readings').textContent;

/** Runs the MP4 export of one frame, with and without its recorded appearance. */
async function exportFrame() {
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
}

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
      screen.getByText(noWebGl2('Sharp')).id,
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
    await exportFrame();
    expect(exported).toHaveBeenCalledTimes(2);
    // No new graphics context: the export drew its frames in Clear.
    expect(contexts.size).toBe(before);
  });
});

const view3d = () => screen.getByLabelText('Thermal image in 3D');
const choose = (name: 'Flat' | '3D') =>
  within(screen.getByRole('group', { name: 'View' })).getByText<HTMLButtonElement>(name);
const height = () => screen.getByLabelText<HTMLInputElement>('Height');

/** What `lookFrom` gets, which is where the surface is seen from. */
function looks() {
  const seen = vi.spyOn(FrameRenderer.prototype, 'lookFrom');
  return () =>
    new Promise<SurfaceView>((resolve) => {
      seen.mockClear();
      const wait = () =>
        seen.mock.calls.length ? resolve(seen.mock.calls.at(-1)![0]) : setTimeout(wait, 5);
      wait();
    });
}

describe('3D controls', () => {
  it('switch between flat and 3D, and leave what is for the flat picture unchanged', async () => {
    const view = await start();
    view.emit();
    expect(choose('Flat').getAttribute('aria-pressed')).toBe('true');
    expect(view3d().hidden).toBe(true);
    fireEvent.click(rendering('Sharp'));
    fireEvent.change(contours(), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Scale'), { target: { value: '2' } });
    await waitFor(() => expect(view.sharp()).not.toBeNull());
    const sharp = contexts.get(view.sharp()!)!;
    fireEvent.click(choose('3D'));
    await waitFor(() => expect(view.surface()).not.toBeNull());
    expect(view.sharp()).toBeNull();
    expect(sharp.loseContext).toHaveBeenCalledOnce();
    expect(view3d().hidden).toBe(false);
    expect(screen.getByLabelText('Thermal image').style.visibility).toBe('hidden');
    expect(screen.getByText(/3D · 0°/)).toBeTruthy();
    const why = screen.getByText(
      'Clear, Smooth, Sharp, Contours and Scale apply to the flat picture only.',
    );
    const flat = [
      ...['Clear', 'Smooth', 'Sharp'].map(rendering),
      contours(),
      screen.getByLabelText<HTMLSelectElement>('Scale'),
    ];
    for (const control of flat) {
      expect(control.disabled).toBe(true);
      expect(control.getAttribute('aria-describedby')).toBe(why.id);
    }
    expect(
      screen.getByText(/To add, move or select measurements on the image, switch to Flat\./).id,
    ).toBe(view3d().getAttribute('aria-describedby'));
    const surface = contexts.get(view.surface()!)!;
    fireEvent.click(choose('Flat'));
    await waitFor(() => expect(view.sharp()).not.toBeNull());
    expect(surface.loseContext).toHaveBeenCalledOnce();
    expect(pressed()).toEqual(['Sharp']);
    expect(contours().value).toBe('2');
    expect(screen.getByLabelText<HTMLSelectElement>('Scale').value).toBe('2');
    for (const control of flat) expect(control.disabled).toBe(false);
  });

  it('turn, zoom and raise with the pointer, the wheel, the keys and the slider, and reset', async () => {
    const look = looks();
    const view = await start();
    view.emit();
    fireEvent.click(choose('3D'));
    const { turn, tilt, zoom } = FIRST_VIEW;
    expect(await look()).toEqual(FIRST_VIEW);
    const at = (x: number, y: number, pointerId = 1, pointerType = 'mouse') => ({
      clientX: x,
      clientY: y,
      pointerId,
      pointerType,
      button: 0,
      buttons: 1,
    });
    // A click turns nothing.
    fireEvent.pointerDown(view3d(), at(100, 100));
    fireEvent.pointerMove(view3d(), at(101, 101));
    expect(await look()).toEqual(FIRST_VIEW);
    fireEvent.pointerMove(view3d(), at(150, 125));
    fireEvent.pointerUp(view3d(), at(150, 125));
    fireEvent.pointerMove(view3d(), at(300, 300));
    const dragged = await look();
    expect([dragged.turn, dragged.tilt]).toEqual([turn + 20, tilt + 10]);
    fireEvent.wheel(view3d(), { deltaY: -100 });
    expect((await look()).zoom).toBeCloseTo(zoom * Math.exp(0.2), 9);
    fireEvent.keyDown(view3d(), { key: 'PageUp' });
    expect(height().value).toBe('35');
    fireEvent.change(height(), { target: { value: '80' } });
    expect((await look()).height).toBe(0.8);
    // The browser's own shortcuts stay its own.
    expect(fireEvent.keyDown(view3d(), { key: '+', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(view3d(), { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(view3d(), { key: 'ArrowUp' })).toBe(false);
    fireEvent.click(screen.getByText('Reset view'));
    expect(await look()).toEqual(FIRST_VIEW);
    expect(height().value).toBe('30');
    // Two fingers apart zoom.
    fireEvent.pointerDown(view3d(), at(100, 100, 2, 'touch'));
    fireEvent.pointerDown(view3d(), at(200, 100, 3, 'touch'));
    fireEvent.pointerMove(view3d(), at(300, 100, 3, 'touch'));
    expect((await look()).zoom).toBeCloseTo(2, 9);
  });

  it('do not turn with a mouse whose release was lost, nor from a press for the context menu', async () => {
    const look = looks();
    const view = await start();
    view.emit();
    fireEvent.click(choose('3D'));
    const mouse = (clientX: number, buttons: number, ctrlKey = false) => ({
      ...{ clientX, clientY: 100, pointerId: 1, pointerType: 'mouse', button: 0 },
      ...{ buttons, ctrlKey },
    });
    fireEvent.pointerDown(view3d(), mouse(100, 1));
    fireEvent.pointerMove(view3d(), mouse(150, 1));
    const turned = await look();
    expect(turned.turn).toBe(FIRST_VIEW.turn + 20);
    for (const x of [200, 300]) fireEvent.pointerMove(view3d(), mouse(x, 0));
    // Pressed again elsewhere, it still belongs to no gesture.
    fireEvent.pointerMove(view3d(), mouse(400, 1));
    expect(await look()).toEqual(turned);
    fireEvent.pointerDown(view3d(), mouse(100, 1, true));
    fireEvent.pointerMove(view3d(), mouse(150, 1, true));
    expect(await look()).toEqual(turned);
  });

  it('keep what two fingers did when the browser takes the one that is left', async () => {
    const look = looks();
    const view = await start();
    view.emit();
    fireEvent.click(choose('3D'));
    const finger = (pointerId: number, clientX: number, clientY = 100) => ({
      ...{ pointerId, clientX, clientY, pointerType: 'touch', button: 0, buttons: 1 },
    });
    fireEvent.pointerDown(view3d(), finger(1, 100));
    fireEvent.pointerDown(view3d(), finger(2, 200));
    fireEvent.pointerMove(view3d(), finger(2, 300));
    fireEvent.pointerUp(view3d(), finger(2, 300));
    const pinched = await look();
    expect(pinched.zoom).toBeCloseTo(2, 9);
    fireEvent.pointerMove(view3d(), finger(1, 100, 80));
    expect((await look()).tilt).toBeLessThan(pinched.tilt);
    fireEvent.pointerCancel(view3d(), finger(1, 100, 80));
    expect(await look()).toEqual(pinched);
  });

  it('let a finger scroll the page past the view, which then does not turn', async () => {
    const look = looks();
    const view = await start();
    view.emit();
    fireEvent.click(choose('3D'));
    expect(view3d().style.touchAction).toBe('pan-y');
    const finger = { pointerId: 5, pointerType: 'touch', clientX: 100, button: 0 };
    fireEvent.pointerDown(view3d(), { ...finger, clientY: 100 });
    fireEvent.pointerMove(view3d(), { ...finger, clientY: 90 });
    expect((await look()).tilt).toBeLessThan(FIRST_VIEW.tilt);
    // The browser takes the finger over.
    fireEvent.pointerCancel(view3d(), { ...finger, clientY: 90 });
    expect(await look()).toEqual(FIRST_VIEW);
    const touches = (count: number) => {
      const event = new Event('touchmove', { bubbles: true, cancelable: true });
      Object.assign(event, { touches: new Array(count).fill({}) });
      view3d().dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect([touches(1), touches(2)]).toEqual([false, true]);
  });

  it('keep angle, zoom and height through the flat picture, and add no measurement', async () => {
    const look = looks();
    const view = await start();
    view.emit();
    fireEvent.click(choose('3D'));
    for (const key of ['ArrowRight', 'ArrowDown', '+', 'PageUp'])
      fireEvent.keyDown(view3d(), { key });
    const moved = await look();
    expect(moved).not.toEqual(FIRST_VIEW);
    fireEvent.pointerDown(view3d(), { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(view3d(), { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    expect(readings()).toBe('');
    fireEvent.click(choose('Flat'));
    fireEvent.click(choose('3D'));
    expect(await look()).toEqual(moved);
    expect(height().value).toBe('35');
    // Buttons in the panels keep working.
    fireEvent.click(screen.getByText('Track min', { selector: 'button' }));
    await waitFor(() => expect(readings()).toBe('min: 30.0 °C'));
  });

  it('are disabled and say why without WebGL 2 or without temperatures', async () => {
    next = () => null;
    const first = await start();
    first.emit();
    expect(choose('3D').disabled).toBe(true);
    expect(choose('3D').getAttribute('aria-describedby')).toBe(screen.getByText(noWebGl2('3D')).id);
    first.unmount();
    next = () => fakeWebGl();
    await start('yuyv-256x192');
    expect(choose('3D').disabled).toBe(true);
    expect(screen.getByText('3D needs temperatures, and this video mode has none.')).toBeTruthy();
  });

  it('return to the flat picture with a message when 3D does not start or the device is lost', async () => {
    const view = await start();
    fireEvent.click(screen.getByText('Track min', { selector: 'button' }));
    view.emit();
    next = () => null;
    fireEvent.click(choose('3D'));
    await screen.findByText(
      '3D could not start: WebGL 2 is unavailable. The view is back to the flat picture.',
    );
    expect(choose('Flat').getAttribute('aria-pressed')).toBe('true');
    next = () => fakeWebGl();
    fireEvent.click(choose('3D'));
    expect(screen.queryByText(/3D could not start/)).toBeNull();
    await waitFor(() => expect(view.surface()).not.toBeNull());
    act(() => void view.surface()!.dispatchEvent(new Event('webglcontextlost')));
    expect(
      screen.getByText(
        '3D stopped: the graphics device was lost. The view is back to the flat picture.',
      ),
    ).toBeTruthy();
    expect(view3d().hidden).toBe(true);
    expect(screen.getByLabelText('Thermal image').style.visibility).toBe('');
    // The camera and what a recording takes from the viewer go on.
    expect(controls.current!.live).toBe(true);
    view.emit(25);
    await waitFor(() => expect(readings()).toBe('min: 25.0 °C'));
    expect(controls.current!.frame()!.frame.raw[0]).toBe(25);
    expect(view.close).not.toHaveBeenCalled();
  });

  it('release the graphics device when the viewer closes, and do not reach an MP4 export', async () => {
    const view = await start();
    view.emit();
    fireEvent.click(choose('3D'));
    await waitFor(() => expect(view.surface()).not.toBeNull());
    const gl = contexts.get(view.surface()!)!;
    const before = contexts.size;
    await exportFrame();
    expect(contexts.size).toBe(before);
    view.unmount();
    expect(gl.loseContext).toHaveBeenCalledOnce();
  });
});
