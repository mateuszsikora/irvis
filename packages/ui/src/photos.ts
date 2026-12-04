import { correctionProblems, type CorrectionSettings } from '@irvis/core';

/** A photo: a one-frame .irvis snapshot, named `irvis-<time>-<id>.irvis`. */
export interface SavedPhoto {
  id: string;
  name: string;
  createdAt: number;
  bytes: Uint8Array;
}
/** The host chooses storage; the shared viewer never selects a persistence backend. */
export interface PhotoLibrary {
  list(): Promise<SavedPhoto[]>;
  save(photo: SavedPhoto): Promise<void>;
  remove(id: string): Promise<void>;
}

/** The Host correction saved in a view state, if it is valid. */
export function photoCorrection(view: unknown): CorrectionSettings | null {
  if (!view || typeof view !== 'object') return null;
  const candidate = 'correction' in view ? view.correction : view;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    !('emissivity' in candidate) ||
    !('reflectedCelsius' in candidate) ||
    !('offsetKelvin' in candidate)
  )
    return null;
  if (
    typeof candidate.emissivity !== 'number' ||
    typeof candidate.reflectedCelsius !== 'number' ||
    typeof candidate.offsetKelvin !== 'number'
  )
    return null;
  const correction = {
    emissivity: candidate.emissivity,
    reflectedCelsius: candidate.reflectedCelsius,
    offsetKelvin: candidate.offsetKelvin,
  };
  return correctionProblems(correction).length ? null : correction;
}
