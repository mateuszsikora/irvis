import { PALETTE_IDS } from '@irvis/core';
import { describe, expect, it } from 'vitest';
import { recordedView } from '../src/recorded-view.ts';
import { initialSettings } from '../src/render.ts';

describe('recordedView', () => {
  it('restores every palette by its id and keeps the selected one for an unknown id', () => {
    const selected = { ...initialSettings, palette: 'viridis' as const };
    for (const id of PALETTE_IDS) expect(recordedView({ palette: id }, selected).palette).toBe(id);
    for (const palette of ['sepia', 'Inferno', '', 7, null])
      expect(recordedView({ palette }, selected).palette).toBe('viridis');
    expect(recordedView({}, selected).palette).toBe('viridis');
  });
});
