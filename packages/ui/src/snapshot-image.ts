import { encodePng, IrvisReader, memoryByteSource, type CameraProfile } from '@irvis/core';
import type { ExportOptions } from './ExportOptions.tsx';
import { recordedView } from './recorded-view.ts';
import { FrameRenderer, initialSettings } from './render.ts';

/**
 * A photo (a one-frame .irvis snapshot) drawn as it was captured: its palette,
 * range, units, orientation and measurements, `options.factor` times larger,
 * with the measurements only if `options.measurements`.
 */
export async function renderSnapshot(
  bytes: Uint8Array,
  profile: CameraProfile,
  options: ExportOptions,
): Promise<HTMLCanvasElement> {
  const reader = await IrvisReader.open(memoryByteSource(bytes));
  if (reader.frames.length !== 1) throw new Error('Choose a photo containing one thermal frame.');
  const { frame } = await reader.readFrame(0);
  const renderer = new FrameRenderer(
    document.createElement('canvas'),
    document.createElement('canvas'),
    document.createElement('output'),
    document.createElement('p'),
    document.createElement('output'),
  );
  renderer.draw(
    { kind: 'thermal', frame },
    profile,
    profile.videoModes.find((m) => m.layout) ?? profile.videoModes[0]!,
    {
      ...recordedView(reader.header.viewState, initialSettings),
      captureMetadata: {
        profile: reader.header.profile,
        fps: reader.header.fps,
        path: reader.header.path,
      },
    },
  );
  const target = document.createElement('canvas');
  renderer.exportFrame(target, options.factor, options.smooth, options.measurements);
  return target;
}

/** `renderSnapshot` as a plain PNG: the picture only, no temperatures or metadata. */
export async function snapshotPng(
  bytes: Uint8Array,
  profile: CameraProfile,
  options: ExportOptions,
): Promise<Uint8Array> {
  const canvas = await renderSnapshot(bytes, profile, options);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D is unavailable.');
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return encodePng(canvas.width, canvas.height, data);
}
