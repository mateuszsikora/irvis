import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { DRAG_PIXELS } from './pointer.ts';
import { changeView, keyView, type SurfaceView } from './surface-view.ts';

/** Degrees for each CSS pixel of a drag. */
const DRAG_DEGREES = 0.4;
/** Zoom for each CSS pixel of the wheel, as a power of e; a pinch on a trackpad reports less. */
const WHEEL_ZOOM = 0.002,
  PINCH_ZOOM = 0.01;
/** CSS pixels of a wheel's line, and the most that one event counts for. */
const WHEEL_LINE = 16,
  WHEEL_MOST = 120;

export interface SurfaceStageProps {
  /** The renderer puts its canvas here and lays it over the stage. */
  host: RefObject<HTMLDivElement | null>;
  hidden: boolean;
  /** The current view. A ref: it changes far more often than the viewer renders. */
  view: RefObject<SurfaceView>;
  onView: (view: SurfaceView) => void;
  /** Id of the text that says how to move around. */
  help: string;
}

/** Where the 3D surface is shown and turned, zoomed and raised. */
export function SurfaceStage({ host, hidden, view, onView, help }: SurfaceStageProps) {
  /** The pointers held down, and the view when the first one was. */
  const gesture = useRef({
    pointers: new Map<number, { x: number; y: number }>(),
    moving: false,
    from: view.current,
  });
  const latest = useRef({ view, onView });
  useEffect(() => {
    latest.current = { view, onView };
  });
  useEffect(() => {
    if (hidden) gesture.current.pointers.clear();
  }, [hidden]);

  // React listens to touches and the wheel passively, which cannot keep the
  // browser from scrolling or zooming the page with them.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const zoomBy = (zoom: number) => {
      const { view, onView } = latest.current;
      onView(changeView(view.current, { zoom }));
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === 0 ? 1 : WHEEL_LINE);
      const held = Math.min(WHEEL_MOST, Math.max(-WHEEL_MOST, pixels));
      // Browsers report a pinch on a trackpad as the wheel with Ctrl.
      zoomBy(Math.exp(-held * (event.ctrlKey ? PINCH_ZOOM : WHEEL_ZOOM)));
    };
    // One finger may scroll the page (`touch-action`); two belong to the view.
    const touch = (event: TouchEvent) => {
      if (event.touches.length > 1 && event.cancelable) event.preventDefault();
    };
    // Safari reports a pinch on a trackpad with events of its own, and on a
    // touch screen beside those of the pointers, which are used there.
    let scale = 1;
    const pinch = (event: Event) => {
      event.preventDefault();
      const next = (event as Event & { scale?: number }).scale ?? 1;
      if (event.type === 'gesturechange' && !gesture.current.pointers.size && next > 0)
        zoomBy(next / scale);
      scale = event.type === 'gesturestart' ? 1 : next;
    };
    const active = { passive: false };
    element.addEventListener('wheel', wheel, active);
    element.addEventListener('touchstart', touch, active);
    element.addEventListener('touchmove', touch, active);
    element.addEventListener('gesturestart', pinch, active);
    element.addEventListener('gesturechange', pinch, active);
    return () => {
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('touchstart', touch);
      element.removeEventListener('touchmove', touch);
      element.removeEventListener('gesturestart', pinch);
      element.removeEventListener('gesturechange', pinch);
    };
  }, [host]);

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    // Ctrl and a click open the context menu on macOS, which can keep the release.
    if (event.pointerType === 'mouse' && (event.button !== 0 || event.ctrlKey)) return;
    const held = gesture.current;
    // Two fingers turn and zoom; a third one does nothing.
    if (held.pointers.size > 1 && !held.pointers.has(event.pointerId)) return;
    held.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (held.pointers.size === 1) {
      held.moving = false;
      held.from = view.current;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const held = gesture.current;
    const before = held.pointers.get(event.pointerId);
    if (!before) return;
    // The release was lost: a mouse that is not pressed turns nothing.
    if (event.pointerType === 'mouse' && !(event.buttons & 1)) {
      held.pointers.delete(event.pointerId);
      return;
    }
    const now = { x: event.clientX, y: event.clientY };
    const other = [...held.pointers].find(([id]) => id !== event.pointerId)?.[1];
    // A press that hardly moves is a click and turns nothing.
    if (!other && !held.moving && Math.hypot(now.x - before.x, now.y - before.y) < DRAG_PIXELS)
      return;
    held.moving = true;
    held.pointers.set(event.pointerId, now);
    // With two fingers their middle turns the surface, and each moves it by half.
    const degrees = other ? DRAG_DEGREES / 2 : DRAG_DEGREES;
    const apart = (p: { x: number; y: number }) =>
      other ? Math.max(1, Math.hypot(p.x - other.x, p.y - other.y)) : 1;
    onView(
      changeView(view.current, {
        turn: (now.x - before.x) * degrees,
        tilt: (now.y - before.y) * degrees,
        zoom: apart(now) / apart(before),
      }),
    );
  }
  function pointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const held = gesture.current;
    if (!held.pointers.delete(event.pointerId)) return;
    // The browser took the finger to scroll the page: that did not mean to turn.
    if (event.type === 'pointercancel') {
      if (!held.pointers.size) onView(held.from);
      return;
    }
    // What two fingers did stays, whatever becomes of the one that is left.
    held.from = view.current;
    held.moving = false;
  }
  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const next = keyView(view.current, event);
    if (!next) return;
    event.preventDefault();
    onView(next);
  }
  return (
    <div
      ref={host}
      hidden={hidden}
      className="surface-stage"
      // Its keys are its own, not those with which a screen reader moves on.
      role="application"
      aria-label="Thermal image in 3D"
      aria-describedby={help}
      tabIndex={0}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerEnd}
      onPointerCancel={pointerEnd}
      onLostPointerCapture={pointerEnd}
      onKeyDown={keyDown}
      style={{
        position: 'absolute',
        // A finger that sets out up or down scrolls the page past the view.
        touchAction: 'pan-y',
      }}
    />
  );
}
