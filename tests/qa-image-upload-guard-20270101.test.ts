import { afterEach, describe, expect, it, vi } from "vitest";
import {
  guardInlineImageBytes, guardInlineImageFile, imageRejectMessageKey, inlineImageMime, INLINE_IMAGE_MAX_BYTES,
} from "../web/src/lib/image-upload-guard";
import {
  getDraftSelectionGlobal, getEditSelectionGlobal, registerEditSelectionController,
  registerSelectionController, setDraftSelectionGlobal, unregisterSelectionController,
} from "../web/src/lib/edit-selection-bridge";

describe("inline image upload", () => {
  it.each([
    ["image/png", "", "image/png"],
    ["image/jpg", "", "image/jpeg"],
    ["", "a.WEBP", "image/webp"],
    ["image/svg+xml", "a.svg", ""],
    ["image/heic", "a.heic", ""],
    ["application/octet-stream", "photo.jpeg", "image/jpeg"],
    ["text/plain", "a.txt", ""],
    ["text/plain", "a.png", ""],
  ])("normalizes %s for %s", (type, name, expected) => {
    expect(inlineImageMime({ type, name })).toBe(expected);
  });

  it("rejects unsupported files and checks GIF size before insertion", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
      expect(guardInlineImageFile({ type })).toBeNull();
    }
    for (const type of ["image/svg+xml", "image/heic", "text/plain"]) {
      expect(guardInlineImageFile({ type })).toBe("type");
    }
    expect(guardInlineImageFile(null)).toBe("type");
    const size = INLINE_IMAGE_MAX_BYTES + 1;
    expect(guardInlineImageFile({ type: "image/gif", size })).toBe("size");
    expect(guardInlineImageFile({ type: "image/png", size })).toBeNull();
    expect(guardInlineImageFile({ type: "image/gif", size: INLINE_IMAGE_MAX_BYTES })).toBeNull();
  });

  it("checks the actual upload bytes and maps rejection reasons", () => {
    expect(guardInlineImageBytes(1_572_864, "image/webp")).toBeNull();
    expect(guardInlineImageBytes(1_572_865, "image/webp")).toBe("size");
    expect(guardInlineImageBytes(100, "image/svg+xml")).toBe("type");
    expect(imageRejectMessageKey("size")).toBe("attach.imageTooLarge");
    expect(imageRejectMessageKey("type")).toBe("attach.imageOnly");
  });
});

describe("selection bridge", () => {
  const c = { getSelection: () => ({ start: 1, end: 2 }), setSelection: vi.fn(), focus: vi.fn() };
  afterEach(() => {
    unregisterSelectionController("draft", c);
    registerEditSelectionController(null);
  });

  it("isolates draft selection and ignores cleanup from a previous owner", () => {
    const other = { ...c };
    registerSelectionController("draft", other);
    registerSelectionController("draft", c);
    expect(getDraftSelectionGlobal()).toEqual(c.getSelection());
    expect(setDraftSelectionGlobal(3, 3)).toBe(true);
    expect(c.setSelection).toHaveBeenCalledWith(3, 3);
    expect(getEditSelectionGlobal()).toBeNull();
    unregisterSelectionController("draft", other);
    expect(getDraftSelectionGlobal()).toEqual(c.getSelection());
    unregisterSelectionController("draft", c);
    expect(getDraftSelectionGlobal()).toBeNull();
    expect(setDraftSelectionGlobal(3, 3)).toBe(false);
  });

  it("preserves the legacy edit registration and reset", () => {
    registerEditSelectionController(c);
    expect(getEditSelectionGlobal()).toEqual(c.getSelection());
    registerEditSelectionController(null);
    expect(getEditSelectionGlobal()).toBeNull();
  });
});
