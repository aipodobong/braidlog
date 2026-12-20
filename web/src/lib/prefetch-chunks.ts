let warmed = false;

function warm(): void {
  if (warmed) return;
  warmed = true;
  void import("../components/Modals").catch(() => {});
  void import("./graph-view").catch(() => {});
  void import("../components/LoginPanel").catch(() => {});
}

// The note pane is its own chunk (it is the biggest screen and stays out of the entry bundle so
// the initial JS budget holds), but it is also the *first* thing a reader taps. As a `lazy(...)`
// chunk, that first tap paid React 19's 300ms Suspense retry throttle even after the module was
// warmed (`React.lazy` only initialises its payload on first render). So the module is fetched
// eagerly at app start and held here: by the time a note is tapped the component renders directly,
// with no Suspense boundary at all. If a tap somehow beats the fetch, App draws the pane skeleton
// until this promise resolves.
export type NoteDetailModule = typeof import("../components/NoteDetail");

let noteDetailModule: NoteDetailModule | null = null;
let noteDetailLoading: Promise<NoteDetailModule> | null = null;

export function loadedNoteDetail(): NoteDetailModule | null {
  return noteDetailModule;
}

export function preloadNoteDetail(): Promise<NoteDetailModule> {
  if (noteDetailModule) return Promise.resolve(noteDetailModule);
  if (!noteDetailLoading) {
    noteDetailLoading = import("../components/NoteDetail")
      .then((m) => {
        noteDetailModule = m;
        return m;
      })
      .catch((err) => {
        // Let a later call try again (a network hiccup must not disable the pane for the session).
        noteDetailLoading = null;
        throw err;
      });
  }
  return noteDetailLoading;
}

/** Warm secondary screens once the browser hits idle time (with a short fallback timer). */
export function warmAppChunks(): void {
  if (typeof window === "undefined") return;
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(
      () => {
        warm();
      },
      { timeout: 2000 },
    );
    return;
  }
  window.setTimeout(warm, 1200);
}

const INTERACTION_EVENTS = ["pointerdown", "touchstart", "keydown"] as const;

// Warm on the first user interaction in case idle time has not fired yet.
export function warmOnFirstInteraction(): () => void {
  if (typeof window === "undefined") return () => {};

  const cleanup = () => {
    for (const event of INTERACTION_EVENTS) {
      window.removeEventListener(event, onInteract);
    }
  };

  const onInteract = () => {
    cleanup();
    warm();
  };

  for (const event of INTERACTION_EVENTS) {
    window.addEventListener(event, onInteract, { once: true, passive: true });
  }

  return cleanup;
}

