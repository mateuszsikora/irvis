import { measureLine } from '@irvis/core';
import { describe, expect, it } from 'vitest';
import {
  analyze,
  geometry,
  initialAnalysis,
  profileLine,
  type Measurement,
} from '../src/measurements.ts';

describe('viewer measurements', () => {
  it('excludes uncertain markers and reports local extrema for multiple objects', () => {
    const image = {
      width: 3,
      height: 3,
      celsius: new Float64Array([1, 2, 3, 4, 100, 6, 7, 8, 9]),
      uncertain: new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0]),
    };
    const result = analyze(image, {
      ...initialAnalysis,
      tracking: { min: true, max: true, centre: true },
      objects: [
        { id: 1, kind: 'Point', x: 50, y: 50, x2: 0, y2: 0 },
        { id: 2, kind: 'Line', x: 0, y: 0, x2: 100, y2: 0 },
        { id: 3, kind: 'Area', x: 0, y: 0, x2: 100, y2: 100 },
      ],
    });
    expect(result.text).toContain('centre: –');
    expect(result.text).toContain('Point 1: –');
    expect(result.text).toContain('Line 2: min 1.0 °C, max 3.0 °C');
    expect(result.text).toContain('Area 3: min 1.0 °C, max 9.0 °C');
    // The same values for the chart, under their names, null where the text has a dash.
    expect(result.readings).toEqual([
      { name: 'min', celsius: 1 },
      { name: 'max', celsius: 9 },
      { name: 'centre', celsius: null },
      { name: 'Point 1', celsius: null },
      { name: 'Line 2 min', celsius: 1 },
      { name: 'Line 2 max', celsius: 3 },
      { name: 'Area 3 min', celsius: 1 },
      { name: 'Area 3 max', celsius: 9 },
    ]);
    // The profile is the line as measured for its reading.
    expect([...result.lines]).toEqual([[2, measureLine(image, { x: 0, y: 0 }, { x: 2, y: 0 })]]);
    expect(result.markers.every((p) => p.x !== 1 || p.y !== 1)).toBe(true);
    expect(
      analyze(
        { ...image, uncertain: new Uint8Array(9).fill(1) },
        { ...initialAnalysis, tracking: { min: true, max: true, centre: true } },
      ).markers,
    ).toHaveLength(0);
  });
  it('keeps reversed rectangle ends inside images including one pixel photos', () => {
    const object = { id: 1, kind: 'Area' as const, x: 100, y: 100, x2: 0, y2: 0 };
    expect(geometry(object, { width: 3, height: 2 }).area).toEqual({
      x: 0,
      y: 0,
      width: 3,
      height: 2,
    });
    expect(geometry(object, { width: 1, height: 1 }).area).toEqual({
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    });
  });
});

describe('line whose profile is shown', () => {
  const object = (id: number, kind: Measurement['kind']) => ({
    id,
    kind,
    x: 0,
    y: 0,
    x2: 1,
    y2: 1,
  });
  const objects = [object(1, 'Point'), object(2, 'Line'), object(3, 'Area'), object(4, 'Line')];
  it('is the selected line', () => {
    expect(profileLine({ objects, selected: 4 }, null)).toBe(4);
    expect(profileLine({ objects, selected: 2 }, 4)).toBe(2);
  });
  it('stays the last one when a point, an area or nothing is selected', () => {
    for (const selected of [1, 3, null]) expect(profileLine({ objects, selected }, 4)).toBe(4);
  });
  it('is the first one when none was shown or the last one was deleted', () => {
    expect(profileLine({ objects, selected: null }, null)).toBe(2);
    expect(profileLine({ objects: objects.slice(0, 3), selected: 3 }, 4)).toBe(2);
  });
  it('is none without a line', () => {
    expect(profileLine({ objects: [object(1, 'Point')], selected: 1 }, 2)).toBeNull();
  });
});
