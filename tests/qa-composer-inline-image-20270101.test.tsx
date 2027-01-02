// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { NoteComposer, type NoteComposerProps } from "../web/src/components/NoteComposer";
import { createTranslator } from "../web/src/i18n";
import { getDraftText, setDraftText } from "../web/src/lib/draft-store";
import {
  getDraftSelectionGlobal, getEditSelectionGlobal, registerEditSelectionController, setDraftSelectionGlobal,
} from "../web/src/lib/edit-selection-bridge";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const t = createTranslator("ko");
const body = "앞 글\n\n![구성도](/api/v1/files/x.webp)\n\n뒷 글";
const noop = () => {};
let root: Root | undefined;
const container = document.createElement("div");

function mount(text: string, options: Partial<NoteComposerProps> = {}) {
  setDraftText("draft", text, "reset");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <NoteComposer
        t={t} readOnly={false} demoMode={false} blobEnabled uploading={false} submitting={false}
        composerFolder="" setComposerFolder={noop} folderPaths={[]} composerTab="write" setComposerTab={noop}
        composerFull={false} setComposerFull={noop} draftRef={{ current: null }}
        keepOriginal={false} setKeepOriginal={noop} handleCreate={noop}
        handleEditorPaste={noop} handleEditorDrop={noop} runToolbarAction={noop}
        pickEditorFile={noop} handleWikiClick={noop} setLightbox={noop}
        {...options}
      />,
    );
  });
}

function unmount() {
  act(() => root?.unmount());
  root = undefined;
  container.remove();
}

afterEach(() => {
  unmount();
  setDraftText("draft", "", "reset");
  registerEditSelectionController(null);
});

function typeInto(node: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    node.focus();
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps a plain draft in a single textarea", () => {
  mount("그냥 글");
  expect(container.querySelector("[data-sn2='inline-image-editor']")).toBeNull();
  expect(container.querySelectorAll("textarea")).toHaveLength(1);
  expect(container.querySelector("textarea")?.value).toBe("그냥 글");
});

it("places the draft card between its text chunks", () => {
  mount(body);
  const editor = container.querySelector("[data-sn2='inline-image-editor']")!;
  expect(editor.getAttribute("data-kind")).toBe("draft");
  const images = editor.querySelectorAll<HTMLImageElement>("[data-sn2='inline-image-card'] img");
  expect(images).toHaveLength(1);
  expect(images[0].getAttribute("src")).toBe("/api/v1/files/x.webp");
  expect(images[0].alt).toBe("구성도");
  expect(Array.from(editor.querySelectorAll("textarea"), el => el.value)).toEqual(["앞 글", "뒷 글"]);
});

it("renders the stored image URL in the Markdown preview", () => {
  mount(body, { composerTab: "preview" });
  expect(container.querySelector("[data-sn2='inline-image-editor']")).toBeNull();
  expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/v1/files/x.webp");
});

it("keeps the same focused textarea when the empty tail becomes a paragraph", () => {
  const image = "![shot](/api/v1/files/a.webp)";
  mount(image);
  expect(container.querySelector("[data-sn2='inline-image-card']")).toBeTruthy();
  const tail = container.querySelector<HTMLTextAreaElement>("[data-sn2='inline-block-tail']")!;
  typeInto(tail, "h");
  expect(document.activeElement).toBe(tail);
  typeInto(tail, "hello");
  expect(getDraftText("draft")).toBe(image + "\n\nhello");
  expect(document.activeElement).toBe(tail);
  expect(tail.selectionStart).toBe(5);
});

it("places whole-body selections and unregisters only the draft slot", () => {
  const edit = { getSelection: () => ({ start: 8, end: 8 }), setSelection: noop, focus: noop };
  registerEditSelectionController(edit);
  mount(body);
  expect(getDraftSelectionGlobal()).not.toBeNull();
  const offset = body.indexOf("뒷 글") + 1;
  act(() => { expect(setDraftSelectionGlobal(offset, offset)).toBe(true); });
  const area = container.querySelectorAll("textarea")[1];
  expect(document.activeElement).toBe(area);
  expect(area.selectionStart).toBe(1);
  expect(getDraftSelectionGlobal()).toEqual({ start: offset, end: offset });
  unmount();
  expect(getDraftSelectionGlobal()).toBeNull();
  expect(getEditSelectionGlobal()).toEqual(edit.getSelection());
});

it("updates only the caption", () => {
  mount(body);
  typeInto(container.querySelector<HTMLInputElement>("[data-sn2='inline-image-caption']")!, "새 이름");
  expect(getDraftText("draft")).toBe(body.replace("구성도", "새 이름"));
});

it("undoes the last card deletion from the plain textarea", () => {
  mount(body);
  act(() => container.querySelector<HTMLButtonElement>("[data-sn2='inline-image-delete']")!.click());
  expect(container.querySelector("[data-sn2='inline-image-card']")).toBeNull();
  const area = container.querySelector("textarea")!;
  act(() => {
    area.focus();
    area.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, key: "z" }));
  });
  expect(getDraftText("draft")).toBe(body);
});

it("replaces only the URL", async () => {
  const replaceImage = vi.fn(async () => "/api/v1/files/new.webp");
  mount(body, { replaceImage });
  const input = container.querySelector<HTMLInputElement>("[data-sn2='inline-image-replace-input']")!;
  const file = new File(["image"], "pic.png", { type: "image/png" });
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(replaceImage).toHaveBeenCalledWith(file);
  expect(getDraftText("draft")).toBe(body.replace("x.webp", "new.webp"));
});

it.each([true, false])("sets the submit lock and spinner for uploading=%s", (uploading) => {
  mount(body, { uploading });
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="' + t("composer.submit") + '"]')!;
  expect(button.disabled).toBe(uploading);
  expect(!!button.querySelector("[data-sn2='composer-uploading']")).toBe(uploading);
});

it("wires the guards and both replacement entry points", () => {
  const read = (path: string) => readFileSync("web/src/" + path, "utf8");
  const workspace = read("hooks/useWorkspace.ts") + read("hooks/workspace/useAttachments.ts");
  expect(workspace).toContain("guardInlineImageFile(");
  expect(workspace).toContain("ImageUploadRejected");
  expect(workspace).toContain('t("attach.waitUpload")');
  expect(workspace).toContain("/\\]\\(pending:\\/\\//");
  expect(read("hooks/workspace/useEditorActions.ts")).toContain("guardInlineImageFile(");
  const composer = read("components/NoteComposer.tsx");
  expect(composer).toContain("<InlineImageEditor");
  expect(composer).toContain('kind="draft"');
  expect(composer).toContain("replaceImage");
  expect(read("App.tsx").match(/replaceImage=\{uploadEditorImageFile\}/g)).toHaveLength(2);
  expect(read("components/NoteFeed.tsx")).toContain("replaceImage={replaceImage}");
});
