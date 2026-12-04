import { describe, expect, it } from 'vitest';
import { unzlibSync } from 'fflate';
import {
  encodePng,
  exportCsv,
  exportSnapshot,
  IrvisReader,
  memoryByteSource,
  crc32,
} from '../index.ts';
import { staticScene, thermalFrame } from '../../test/irvis-scenes.ts';

const options = {
  profile: { id: 'test', name: 'Test', version: 1 },
  path: 'exact' as const,
  fps: 25,
};
const frame = () =>
  thermalFrame(staticScene({ width: 3, height: 2, frames: 1 }), 0, {
    uncertain: Uint8Array.of(0, 1, 0, 0, 0, 0),
  });
function chunks(bytes: Uint8Array) {
  const result: { type: string; data: Uint8Array; offset: number }[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 8; o < bytes.length;) {
    const n = view.getUint32(o);
    result.push({
      type: new TextDecoder().decode(bytes.subarray(o + 4, o + 8)),
      data: bytes.subarray(o + 8, o + 8 + n),
      offset: o,
    });
    expect(view.getUint32(o + 8 + n)).toBe(crc32(bytes.subarray(o + 4, o + 8 + n)));
    o += n + 12;
  }
  return result;
}
describe('photo export', () => {
  it('round trips a lossless snapshot with metadata and captures reused buffers', async () => {
    const input = frame();
    const original = input.raw.slice();
    const pending = exportSnapshot(input, {
      ...options,
      path: 'reconstructed',
      frameFields: ['sensor-temperature'],
      fields: { 'sensor-temperature': 30 },
      viewState: { units: 'fahrenheit' },
    });
    input.raw.fill(0);
    const reader = await IrvisReader.open(memoryByteSource(await pending));
    expect(reader.frameCount).toBe(1);
    expect(reader.header.threshold).toBe(0);
    expect(reader.header.path).toBe('reconstructed');
    expect(reader.header.viewState).toEqual({ units: 'fahrenheit' });
    const decoded = await reader.readFrame(0);
    expect(decoded.frame).toEqual({ ...input, raw: original });
    expect(decoded.fields).toEqual({ 'sensor-temperature': 30 });
  });
  it('writes a plain RGBA PNG with no thermal data or metadata', () => {
    const rgba = new Uint8ClampedArray(3 * 2 * 4).map((_, i) => i);
    const bytes = encodePng(3, 2, rgba);
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const parts = chunks(bytes);
    expect(parts.map((p) => p.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect([...parts[0]!.data]).toEqual([0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
    expect([...unzlibSync(parts[1]!.data)]).toEqual([
      0,
      ...rgba.subarray(0, 12),
      0,
      ...rgba.subarray(12),
    ]);
    expect(() => encodePng(3, 2, new Uint8ClampedArray(1))).toThrow('width × height × 4');
    expect(() => encodePng(0, 2, new Uint8ClampedArray())).toThrow('positive integers');
  });
  it('opens a PNG as no .irvis file', async () => {
    const bytes = encodePng(1, 1, new Uint8ClampedArray(4));
    await expect(IrvisReader.open(memoryByteSource(bytes))).rejects.toThrow(
      'not an .irvis file: the signature is missing',
    );
  });
  it('exports row-major Celsius without rounding and marks uncertain or missing readings', () => {
    expect(
      exportCsv({
        width: 2,
        height: 2,
        celsius: Float64Array.of(-1.23456789, NaN, Infinity, 20),
        uncertain: Uint8Array.of(0, 1, 0, 1),
      }),
    ).toBe('x,y,celsius,uncertain\r\n0,0,-1.23456789,0\r\n1,0,,1\r\n0,1,,0\r\n1,1,20,1\r\n');
    expect(() =>
      exportCsv({ width: 2, height: 2, celsius: new Float64Array(1), uncertain: null }),
    ).toThrow('expected 4');
  });
});
