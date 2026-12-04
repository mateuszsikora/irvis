import { describe, expect, it } from 'vitest';
import { photoCorrection } from '../src/photos.ts';
describe('photo metadata', () => {
  it('restores valid correction metadata and ignores the rest', () => {
    const correction = { emissivity: 0.8, reflectedCelsius: 25, offsetKelvin: 2 };
    expect(photoCorrection({ correction, objects: ['captured'] })).toEqual(correction);
    expect(photoCorrection(correction)).toEqual(correction);
    expect(photoCorrection({ correction: { ...correction, emissivity: 0 } })).toBeNull();
  });
});
