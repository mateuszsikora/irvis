import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cameraProfiles, exportSnapshot, type CameraBackend, type RawFrame } from '@irvis/core';
import { Viewer, type HostFiles, type PhotoLibrary, type SavedPhoto } from '../src/index.ts';
const capture = vi.hoisted(() => vi.fn<() => Promise<Uint8Array>>());
const draw = vi.hoisted(() => vi.fn());
vi.mock('../src/render.ts', async (original) => ({
  ...(await original<typeof import('../src/render.ts')>()),
  FrameRenderer: class {
    followLine = () => null;
    lookFrom = () => false;
    draw = draw;
    captureSnapshot = capture;
    exportFrame = vi.fn();
    dispose = () => {};
  },
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  capture.mockReset();
  draw.mockReset();
});
const profile = cameraProfiles[0]!;
async function setup() {
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:photo', revokeObjectURL: vi.fn() });
  // A photo taken turned by 90°, with one point; opening it brings both back.
  const bytes = await exportSnapshot(
    {
      width: 1,
      height: 1,
      timestamp: 0,
      raw: new Uint16Array([50]),
      uncertain: null,
      conversion: { kind: 'linear', scale: 1, offset: 0 },
      cameraState: { origin: 'assumed', values: {} },
    },
    {
      profile: { id: profile.id, version: profile.version, name: profile.name },
      fps: 1,
      path: 'exact',
      viewState: {
        rotation: 90,
        analysis: {
          objects: [{ id: 1, kind: 'Point', x: 0, y: 0, x2: 0, y2: 0 }],
          tracking: { min: false, max: false, centre: false },
          selected: null,
          highlight: false,
          unit: 'C',
          correction: null,
          alarm: false,
          threshold: 40,
          isotherm: false,
        },
      },
    },
  );
  capture.mockResolvedValue(bytes);
  let emit!: (frame: RawFrame) => void;
  const backend: CameraBackend = {
    id: 'replay',
    capabilities: { exactRaw: true, deviceControl: false, concurrentWith: [] },
    listDevices: () => Promise.resolve([{ id: 'test', label: 'test' }]),
    open: () =>
      Promise.resolve({
        device: { id: 'test', label: 'test' },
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
  const items: SavedPhoto[] = [];
  const library: PhotoLibrary = {
    list: () => Promise.resolve([...items]),
    save: vi.fn<PhotoLibrary['save']>((photo) => {
      items.push(photo);
      return Promise.resolve();
    }),
    remove: vi.fn<PhotoLibrary['remove']>((id) => {
      items.splice(
        items.findIndex((p) => p.id === id),
        1,
      );
      return Promise.resolve();
    }),
  };
  const saveAs = vi.fn<HostFiles['saveAs']>(() => Promise.resolve());
  render(
    <Viewer
      device="test"
      modeId="yuyv-256x384"
      backend={backend}
      profile={profile}
      files={{ photos: library, saveAs }}
    />,
  );
  await waitFor(() => expect(screen.getByText<HTMLButtonElement>('Start').disabled).toBe(false));
  await act(async () => {
    fireEvent.click(screen.getByText('Start'));
    await Promise.resolve();
  });
  act(() =>
    emit({
      kind: 'thermal',
      frame: {
        width: 1,
        height: 1,
        timestamp: 0,
        raw: new Uint16Array([50]),
        uncertain: null,
        conversion: { kind: 'linear', scale: 1, offset: 0 },
        cameraState: { origin: 'assumed', values: {} },
      },
    }),
  );
  return { library, items, saveAs };
}
describe('photo workflow', () => {
  it('captures an .irvis into the gallery and opens its measurements, keeping its bytes', async () => {
    const { items, saveAs } = await setup();
    fireEvent.click(screen.getByText('Add point'));
    fireEvent.click(screen.getByText('Capture photo'));
    // By text: a first ByRole query on this tree costs about as much as the
    // whole wait on a slow runner (docs/guides/testing.md).
    const analyze = await screen.findByText(/^Analyze irvis-/, { selector: 'button' });
    const original = items[0]!.bytes.slice();
    expect(items[0]!.name).toMatch(/^irvis-.*\.irvis$/);
    fireEvent.click(analyze);
    // The photo's point replaces the live one, and its rotation comes back.
    await waitFor(() =>
      expect(
        [...screen.getByLabelText<HTMLSelectElement>('Selected object').options].map((o) => o.text),
      ).toEqual(['None', 'Point 1']),
    );
    expect(screen.getByRole('button', { name: '90°' }).getAttribute('aria-pressed')).toBe('true');
    for (const kind of ['point', 'line', 'area']) fireEvent.click(screen.getByText(`Add ${kind}`));
    expect(screen.getByLabelText<HTMLSelectElement>('Selected object').options).toHaveLength(5);
    expect(items[0]!.bytes).toEqual(original);
    // Download saves a copy of the original bytes where the user chooses.
    fireEvent.click(screen.getByText(/^Download irvis-/, { selector: 'button' }));
    await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
    const [name, copy] = saveAs.mock.calls[0]!;
    expect(name).toBe(items[0]!.name);
    expect(await copy.read(0, await copy.size())).toEqual(original);
    fireEvent.click(screen.getByRole('button', { name: /^Delete irvis-/ }));
    await screen.findByText('No saved photos.');
    expect(screen.getByLabelText<HTMLSelectElement>('Selected object').options).toHaveLength(5);
  });
  it('returns to the live orientation and measurements on Start after a photo', async () => {
    await setup();
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByText('Add point'));
    fireEvent.click(screen.getByText('Capture photo'));
    fireEvent.click(await screen.findByText(/^Analyze irvis-/, { selector: 'button' }));
    const names = () =>
      [...screen.getByLabelText<HTMLSelectElement>('Selected object').options].map((o) => o.text);
    await waitFor(() => expect(names()).toEqual(['None', 'Point 1']));
    expect(screen.getByRole('button', { name: '90°' }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByText('Start'));
      await Promise.resolve();
    });
    await waitFor(() => expect(names()).toEqual(['None', 'Point 1', 'Point 2']));
    expect(screen.getByRole('button', { name: '0°' }).getAttribute('aria-pressed')).toBe('true');
  });
  it('reports failed saves without claiming success and leaves failed deletions visible', async () => {
    const { library } = await setup();
    vi.spyOn(library, 'save').mockRejectedValueOnce(new Error('Storage full'));
    fireEvent.click(screen.getByText('Capture photo'));
    await screen.findByText(/Storage full/);
    expect(screen.queryByText(/^Saved /)).toBeNull();
    fireEvent.click(screen.getByText('Capture photo'));
    const remove = await screen.findByText(/^Delete irvis-/, { selector: 'button' });
    vi.spyOn(library, 'remove').mockRejectedValueOnce(new Error('Cannot delete'));
    fireEvent.click(remove);
    await screen.findByText(/Gallery error: Error: Cannot delete/);
    expect(screen.getByRole('button', { name: /^Analyze irvis-/ })).toBeTruthy();
  });
});
