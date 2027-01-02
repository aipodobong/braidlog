/**
 * Carrying a note card onto a sidebar folder with a finger.
 *
 * The native HTML5 drag the feed already had needs a mouse: a touch browser starts no drag from
 * `draggable`, so a tablet with the sidebar open could see the folder tree and then not use it.
 * This is the finger path only — a 200 ms long-press on the card's grip starts it, and the drop
 * target is whatever sits under the finger (`data-drop-folder` / `data-drop-trash`), because the
 * sidebar renders its tree twice (desktop column and mobile drawer) and a second registry of
 * droppable ids would only have to be kept in step with it.
 *
 * It is deliberately not a drag library: `@dnd-kit/core` cost the first paint about 35 kB gzip
 * for this one gesture, and the whole point of the loading-speed batch was that the entry chunk
 * stays small. A pointer event, a timer and `elementFromPoint` are all this needs.
 */

import { useEffect, useRef } from "react";
import { GripVertical } from "lucide-react";

export type NoteDropTarget = { folder: string } | { trash: true };

function targetAt(clientX: number, clientY: number): NoteDropTarget | null {
  if (typeof document === "undefined") return null;
  const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
  const zone = hit?.closest<HTMLElement>("[data-drop-folder],[data-drop-trash]");
  if (!zone) return null;
  if (zone.dataset.dropTrash === "1") return { trash: true };
  return { folder: zone.dataset.dropFolder ?? "" };
}

const LONG_PRESS_MS = 200;
const MOVE_TOLERANCE_PX = 8;

/**
 * The grip on one card. Only the grip is touch-action friendly: the card around it keeps
 * scrolling the list, which is what a list must do under a thumb.
 */
export function NoteDragGrip({
  id,
  label,
  onStart,
  onMove,
  onEnd,
}: {
  id: string;
  label: string;
  onStart: (id: string) => void;
  onMove: (target: NoteDropTarget | null) => void;
  onEnd: (id: string, target: NoteDropTarget | null) => void;
}) {
  const press = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    startX: number;
    startY: number;
    active: boolean;
    pointerId: number;
  } | null>(null);

  const cleanup = () => {
    const state = press.current;
    if (state?.timer) clearTimeout(state.timer);
    press.current = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
  };

  const onPointerMove = (event: PointerEvent) => {
    const state = press.current;
    if (!state) return;
    if (!state.active) {
      // A finger that moves before the long press is a scroll, not a drag.
      if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > MOVE_TOLERANCE_PX) cleanup();
      return;
    }
    onMove(targetAt(event.clientX, event.clientY));
  };

  const onPointerUp = (event: PointerEvent) => {
    const state = press.current;
    if (!state) return;
    const wasActive = state.active;
    const target = wasActive ? targetAt(event.clientX, event.clientY) : null;
    cleanup();
    if (wasActive) onEnd(id, target);
  };

  const onPointerCancel = () => {
    const wasActive = press.current?.active;
    cleanup();
    if (wasActive) onEnd(id, null);
  };

  const start = (event: React.PointerEvent<HTMLButtonElement>) => {
    // Mouse keeps the card's own HTML5 drag; this path is a finger or a pen.
    if (event.pointerType === "mouse") return;
    cleanup();
    press.current = {
      timer: setTimeout(() => {
        const state = press.current;
        if (!state) return;
        state.active = true;
        // A short tick keeps the gesture from being cancelled by the browser's own scroll.
        if (navigator.vibrate) navigator.vibrate(8);
        onStart(id);
      }, LONG_PRESS_MS),
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      pointerId: event.pointerId,
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
  };

  useEffect(() => cleanup, []);

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onPointerDown={start}
      style={{ touchAction: "none", cursor: "grab" }}
      className="grid h-11 w-11 shrink-0 place-items-center rounded opacity-40 transition-opacity hover:opacity-100 focus-visible:opacity-100"
    >
      <GripVertical className="size-3.5" />
    </button>
  );
}
