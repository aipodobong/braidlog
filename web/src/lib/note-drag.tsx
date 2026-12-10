/**
 * Carrying a note card onto a sidebar folder with a pointer, including a finger.
 *
 * The native HTML5 drag the feed already had needs a mouse: a touch browser starts no drag from
 * `draggable`, so a tablet with the sidebar open (or a touch laptop) could open the folder tree
 * and then not use it. `@dnd-kit/core` supplies the pointer/touch path, and the drop target is
 * found by what is actually under the finger (`data-drop-folder` / `data-drop-trash`) rather than
 * by registering every folder row — the sidebar renders its tree twice (desktop column and mobile
 * drawer), and duplicate droppable ids are a conflict dnd-kit refuses.
 *
 * The handle is a 16px grip on the card's own header row, and only it is `touch-action: none`:
 * the rest of the card keeps scrolling the list the way a list must.
 */

import { useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { DndContext, DragOverlay, MouseSensor, TouchSensor, useDraggable, useSensor, useSensors } from "@dnd-kit/core";
import type { DragEndEvent, DragMoveEvent, DragStartEvent } from "@dnd-kit/core";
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

/** Where the finger/cursor is, from the event that started the drag plus how far it travelled. */
function pointerOf(event: DragMoveEvent | DragEndEvent): { x: number; y: number } | null {
  const activator = event.activatorEvent as PointerEvent | TouchEvent | MouseEvent | undefined;
  if (!activator) return null;
  const point =
    "touches" in activator && activator.touches.length > 0
      ? activator.touches[0]
      : (activator as PointerEvent | MouseEvent);
  const x = Number((point as { clientX?: number }).clientX ?? Number.NaN);
  const y = Number((point as { clientY?: number }).clientY ?? Number.NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  // `delta` is how far the sensor has moved since activation; the touch start is the anchor.
  return { x: x + event.delta.x, y: y + event.delta.y };
}

export function NoteDragProvider({
  children,
  onStart,
  onTarget,
  onDrop,
  onCancel,
}: {
  children: ReactNode;
  onStart?: (id: string) => void;
  /** The folder (or trash) under the pointer right now, for the highlight. */
  onTarget?: (target: NoteDropTarget | null) => void;
  onDrop?: (id: string, target: NoteDropTarget | null) => void;
  onCancel?: () => void;
}) {
  const sensors = useSensors(
    // MouseSensor (not PointerSensor): a touch also fires pointer events, and two sensors on one
    // gesture would race — the mouse path here is a mouse, the finger path is the long press.
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    // A finger must rest first: 220ms inside 8px is a long-press, anything else is a scroll.
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeTitle, setActiveTitle] = useState("");

  const handleStart = (event: DragStartEvent) => {
    const id = String(event.active.id);
    setActiveId(id);
    setActiveTitle(String((event.active.data.current as { title?: string } | undefined)?.title ?? ""));
    onStart?.(id);
  };
  const handleMove = (event: DragMoveEvent) => {
    const point = pointerOf(event);
    if (point) onTarget?.(targetAt(point.x, point.y));
  };
  const handleEnd = (event: DragEndEvent) => {
    const id = String(event.active.id);
    const point = pointerOf(event);
    const target = point ? targetAt(point.x, point.y) : null;
    setActiveId(null);
    setActiveTitle("");
    onDrop?.(id, target);
  };
  const reset = () => {
    setActiveId(null);
    setActiveTitle("");
    onCancel?.();
  };

  return (
    <DndContext sensors={sensors} onDragStart={handleStart} onDragMove={handleMove} onDragEnd={handleEnd} onDragCancel={reset}>
      {children}
      {/* The card itself stays in the list (dimmed); this chip is what the hand is holding. */}
      <DragOverlay dropAnimation={null}>
        {activeId ? (
          <div
            className="max-w-[260px] truncate rounded-lg border px-2.5 py-1.5 text-[12.5px] font-semibold shadow-xl"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--accent)", color: "var(--fg)" }}
          >
            {activeTitle || "…"}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

/**
 * The grip on one card. `setNodeRef` stays on the grip itself (a measurable box, unlike
 * `display: contents`), and the card passes its own id so the drop knows which note moved.
 */
export function NoteDragHandle({
  id,
  title,
  label,
  onPointerDownCapture,
}: {
  id: string;
  title: string;
  label: string;
  onPointerDownCapture?: (event: ReactPointerEvent) => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id,
    data: { title },
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      aria-label={label}
      title={label}
      {...attributes}
      {...listeners}
      onPointerDownCapture={onPointerDownCapture}
      // Only the handle opts out of scrolling: the card around it keeps the list scrollable.
      style={{ touchAction: "none", cursor: isDragging ? "grabbing" : "grab" }}
      className="grid size-5 shrink-0 place-items-center rounded opacity-40 transition-opacity hover:opacity-100 focus-visible:opacity-100"
    >
      <GripVertical className="size-3.5" />
    </button>
  );
}
