import { PhotoAnnotations } from './PhotoAnnotations.tsx';
import { useEffect, useRef, useState } from 'react';
import { memoryByteSource, type CameraProfile } from '@irvis/core';
import type { HostFiles } from './files.ts';
import type { PhotoLibrary, SavedPhoto } from './photos.ts';
import { ExportOptionsFields, initialExportOptions, type ExportOptions } from './ExportOptions.tsx';
import { renderSnapshot, snapshotPng } from './snapshot-image.ts';

/**
 * A photo's preview: drawn from its temperatures as captured, with its
 * measurements. A photo is never overwritten, so it is drawn once per id, not
 * again each time the library lists it.
 */
function PhotoPreview({ photo, profile }: { photo: SavedPhoto; profile: CameraProfile }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const bytes = useRef(photo.bytes);
  bytes.current = photo.bytes;
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    setError('');
    void renderSnapshot(bytes.current, profile, { factor: 1, smooth: false, measurements: true })
      .then((image) => {
        const target = canvas.current;
        if (!alive || !target) return;
        target.width = image.width;
        target.height = image.height;
        target.getContext('2d')?.drawImage(image, 0, 0);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [photo.id, profile]);
  return (
    <>
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Captured preview of ${photo.name}`}
        className="photo-preview"
      />
      {error && <span>Preview unavailable: {error}</span>}
    </>
  );
}
function PhotoItem({
  photo,
  profile,
  onOpen,
  onDownload,
  onExport,
  onDelete,
}: {
  photo: SavedPhoto;
  profile: CameraProfile;
  onOpen: () => void;
  onDownload: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  return (
    <li>
      <PhotoPreview photo={photo} profile={profile} />
      <span>{photo.name}</span>
      <button onClick={onOpen}>Analyze {photo.name}</button>
      <button onClick={onDownload}>Download {photo.name}</button>
      <button onClick={onExport}>Export PNG of {photo.name}</button>
      <button onClick={onDelete}>Delete {photo.name}</button>
    </li>
  );
}
export function PhotoGallery({
  library,
  profile,
  saveAs,
  revision,
  onOpen,
}: {
  library: PhotoLibrary;
  /** The camera profile the viewer draws frames with. */
  profile: CameraProfile;
  /** Saves a copy of a photo, its PNG or an annotated PNG, where the user chooses. */
  saveAs: HostFiles['saveAs'];
  revision: number;
  onOpen: (photo: SavedPhoto) => void;
}) {
  const [selected, setSelected] = useState('');
  const [annotation, setAnnotation] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [photos, setPhotos] = useState<SavedPhoto[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [options, setOptions] = useState<ExportOptions>(initialExportOptions);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    void library
      .list()
      .then((items) => {
        if (alive) {
          setPhotos(items.sort((a, b) => b.createdAt - a.createdAt));
          setError('');
        }
      })
      .catch((e) => {
        if (alive) setError(String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [library, revision]);
  async function remove(photo: SavedPhoto) {
    try {
      await library.remove(photo.id);
      setPhotos((items) => items.filter((p) => p.id !== photo.id));
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }
  async function download(photo: SavedPhoto) {
    try {
      await saveAs(photo.name, memoryByteSource(photo.bytes));
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }
  async function exportPng(photo: SavedPhoto) {
    try {
      const png = await snapshotPng(photo.bytes, profile, options);
      await saveAs(photo.name.replace(/\.irvis$/, '') + '.png', memoryByteSource(png));
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }
  async function annotate(photo: SavedPhoto) {
    try {
      setAnnotation({ name: photo.name, bytes: await snapshotPng(photo.bytes, profile, options) });
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <section aria-label="Photo gallery" className="photo-gallery">
      <h4>Photo gallery</h4>
      <p>
        Saved on this device as .irvis files with their temperatures and measurements. Download
        photos to keep a backup. Deleting a gallery item does not delete downloaded files or the
        photo currently being analyzed.
      </p>
      <fieldset className="export-options">
        <legend>PNG export</legend>
        <div className="option-grid">
          <ExportOptionsFields value={options} onChange={setOptions} />
        </div>
        <p className="panel-help">
          A PNG is a picture only, with no temperatures. Annotate starts from the same picture.
        </p>
      </fieldset>
      {error && <p role="alert">Gallery error: {error}</p>}
      {loading ? <p>Loading photos…</p> : photos.length === 0 ? <p>No saved photos.</p> : null}
      {annotation && <PhotoAnnotations photo={annotation} saveAs={saveAs} />}
      <ul>
        {photos.map((photo) => (
          <li key={photo.id}>
            <label>
              <input
                type="radio"
                name="selected-photo"
                checked={selected === photo.id}
                onChange={() => setSelected(photo.id)}
              />
              Select {photo.name}
            </label>
            <button onClick={() => void annotate(photo)}>Annotate {photo.name}</button>
            <ul>
              <PhotoItem
                key={photo.id}
                photo={photo}
                profile={profile}
                onOpen={() => onOpen(photo)}
                onDownload={() => void download(photo)}
                onExport={() => void exportPng(photo)}
                onDelete={() => void remove(photo)}
              />
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
