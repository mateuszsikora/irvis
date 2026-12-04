import { useId } from 'react';

/** How an export (MP4 or PNG) draws each frame; see `FrameRenderer.exportFrame`. */
export interface ExportOptions {
  /** 1, 2 or 4 times the image's own size. */
  factor: number;
  smooth: boolean;
  /** Points, lines, areas and their temperatures drawn on the picture. */
  measurements: boolean;
}
export const initialExportOptions: ExportOptions = { factor: 1, smooth: false, measurements: true };

/** The controls of `ExportOptions`, the same for MP4 and PNG. */
export function ExportOptionsFields({
  value,
  onChange,
}: {
  value: ExportOptions;
  onChange: (value: ExportOptions) => void;
}) {
  const id = useId();
  return (
    <>
      <label className="switch-label">
        <input
          type="checkbox"
          checked={value.measurements}
          onChange={(e) => onChange({ ...value, measurements: e.target.checked })}
        />
        <span>Measurements</span>
      </label>
      <label className="switch-label">
        <input
          type="checkbox"
          checked={value.smooth}
          onChange={(e) => onChange({ ...value, smooth: e.target.checked })}
        />
        <span>Smooth export</span>
      </label>
      <div className="inline-field">
        <span id={`${id}-upscale`}>Upscale</span>
        <div className="segmented" role="group" aria-labelledby={`${id}-upscale`}>
          {[1, 2, 4].map((n) => (
            <button
              key={n}
              aria-pressed={value.factor === n}
              onClick={() => onChange({ ...value, factor: n })}
            >
              {n}×
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
