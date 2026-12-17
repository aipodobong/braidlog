/**
 * The search box, and only the search box.
 *
 * The typed text used to be workspace state, so every keystroke re-rendered the whole shell — the
 * sidebar with its folders and tags, the toolbar, the feed — inside the keypress itself. On a
 * CPU-throttled phone that was 712–960 ms per key (Batch 8-C), and the character appeared late.
 *
 * The box now owns its own text and paints the character in its own tiny render. The workspace
 * hears about the words after a short pause, so the list and the toolbar behind it update once
 * when the typing stops instead of once per key. Whatever happens to the words elsewhere (a chip's
 * ×, Escape, a confirmed search) is followed here, because the box compares against the last value
 * it sent up rather than against what it is showing.
 */

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";

/** How long the box waits for the next key before telling the workspace what was typed. */
const COMMIT_PAUSE_MS = 90;

export function SearchInput({
  value,
  onCommit,
  onSubmit,
  onEscape,
  inputRef,
  placeholder,
  className,
}: {
  /** The words the workspace holds for its filters (may lag behind what is being typed). */
  value: string;
  /** The words the reader has stopped typing for a moment. */
  onCommit: (next: string) => void;
  /** Enter: search for exactly what is in the box right now, not for the lagging value. */
  onSubmit: (next: string) => void;
  onEscape: () => void;
  inputRef?: RefObject<HTMLInputElement>;
  placeholder: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(value);
  // The last value this box handed up. A `value` that differs from it was changed by someone
  // else (a chip's ×, Escape, a cleared search) and must be followed.
  const committedRef = useRef(value);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (value !== committedRef.current) {
      committedRef.current = value;
      setDraft(value);
    }
  }, [value]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const push = (next: string) => {
    if (next === committedRef.current) return;
    committedRef.current = next;
    onCommit(next);
  };

  const onChange = (next: string) => {
    setDraft(next);
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      push(next);
    }, COMMIT_PAUSE_MS);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      clearTimer();
      push(draft);
      onSubmit(draft);
      return;
    }
    if (event.key === "Escape") {
      clearTimer();
      onEscape();
    }
  };

  return (
    <input
      ref={inputRef}
      value={draft}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      className={className}
    />
  );
}
