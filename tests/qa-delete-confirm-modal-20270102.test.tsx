// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { Modals } from "../web/src/components/Modals";
import { useWorkspace } from "../web/src/hooks/useWorkspace";
import { createTranslator } from "../web/src/i18n";

it("uses two balanced actions and closes the trash dialog via workspace Escape", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const host = document.createElement("div");
  const root = createRoot(host);
  const t = createTranslator("ko");
  let open: () => void;
  function Harness() {
    const { deleteOpen, setDeleteOpen } = useWorkspace();
    open = () => setDeleteOpen(true);
    const props = { t, deleteOpen, setDeleteOpen, locale: "ko" } as ComponentProps<typeof Modals>;
    return <Modals {...props} />;
  }
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  act(() => root.render(<Harness />));
  act(() => open());
  const dialog = host.querySelector('[aria-labelledby="sn2-delete-title"]')!;
  const buttons = Array.from(dialog.querySelectorAll("button"));
  expect(buttons.map(b => b.textContent)).toEqual([t("note.cancel"), t("note.delete")]);
  expect(buttons[1].parentElement?.className).toContain("grid-cols-2");
  expect(buttons[1].className).not.toContain("bg-red-600");
  expect(buttons[1].style.backgroundColor).toBe("var(--danger-soft)");
  expect(buttons[1].style.color).toBe("var(--error-text)");
  act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(host.querySelector("#sn2-delete-title")).toBeNull();
});
