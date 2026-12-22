// @vitest-environment jsdom
/**
 * 2026-12-22 — the comment reply UI (one-level threads) rendered on 390px-equivalent props:
 *  - replies sit under their parent in an indented group with a left connector line;
 *  - each reply carries the `↪ @author` badge (a leading @mention of a flattened reply wins);
 *  - every comment has a 작은 `답글` button that sets the reply target;
 *  - with a reply target set, the banner `↪ @작성자님에게 답글 작성 중 [×]` shows above the box and
 *    × clears it.
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommentsSection, type CommentsSectionProps } from "../web/src/components/CommentsSection";
import { createTranslator } from "../web/src/i18n";
import type { CommentRow } from "../web/src/types";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const t = createTranslator("ko");
const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function mount(node: ReactElement): { container: HTMLElement; root: Root } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return { container, root };
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

const comments: CommentRow[] = [
  {
    id: "c-root",
    content: "루트 댓글입니다",
    author: "rina-main",
    actor_kind: "agent",
    created_at: "2026-12-22T14:30:00.000Z",
    updated_at: "2026-12-22T14:30:00.000Z",
    parent_id: null,
    parent_author: null,
  },
  {
    id: "c-reply-1",
    content: "첫 답글",
    author: "podobong",
    actor_kind: "human",
    created_at: "2026-12-22T14:31:00.000Z",
    updated_at: "2026-12-22T14:31:00.000Z",
    parent_id: "c-root",
    parent_author: "rina-main",
  },
  {
    id: "c-reply-2",
    content: "@muse 뮤즈에게 다는 답글",
    author: "rina-main",
    actor_kind: "agent",
    created_at: "2026-12-22T14:32:00.000Z",
    updated_at: "2026-12-22T14:32:00.000Z",
    parent_id: "c-root",
    parent_author: "rina-main",
  },
];

function props(overrides: Partial<CommentsSectionProps> = {}): CommentsSectionProps {
  return {
    t,
    locale: "ko",
    detailId: "memo-1",
    comments,
    commentsLoading: false,
    commentsError: false,
    commentsFadeRef: { current: null },
    loadComments: () => {},
    demoMode: false,
    commentDraft: "",
    setCommentDraft: () => {},
    commentReplyTo: null,
    setCommentReplyTo: () => {},
    commentBusy: false,
    postComment: () => {},
    attachCommentFiles: () => {},
    commentAttachBusy: false,
    commentDropHot: false,
    setCommentDropHot: () => {},
    commentFileRef: { current: null },
    commentImages: [],
    setCommentImages: () => {},
    setLightbox: () => {},
    myActor: "podobong",
    isAdmin: true,
    ...overrides,
  };
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("CommentsSection — one-level reply threads", () => {
  it("groups replies under the root with an indent + left connector line and a ↪ @author badge", () => {
    const { container } = mount(<CommentsSection {...props()} />);
    const thread = container.querySelector('[data-thread-id="c-root"]');
    expect(thread).toBeTruthy();
    const replies = container.querySelector('[data-comment-replies="c-root"]') as HTMLElement;
    expect(replies).toBeTruthy();
    expect(replies.style.marginLeft).toBe("18px");
    expect(replies.style.borderLeft).toContain("2px solid");
    const replyCards = replies.querySelectorAll('[data-comment-reply="1"]');
    expect(replyCards).toHaveLength(2);

    const badges = Array.from(container.querySelectorAll('[data-comment-reply-badge]')).map((b) =>
      (b.textContent || "").replace(/\s+/g, ""),
    );
    expect(badges).toEqual(["↪@rina-main", "↪@muse"]); // flattened reply keeps who it was for
    // The root card is not inside the indented replies box.
    const rootCard = container.querySelector('[data-comment-id="c-root"]');
    expect(rootCard?.getAttribute("data-comment-reply")).toBe("0");
  });

  it("each comment has a 작은 답글 button that sets the reply target", () => {
    const setCommentReplyTo = vi.fn();
    const { container } = mount(<CommentsSection {...props({ setCommentReplyTo })} />);
    const buttons = container.querySelectorAll("[data-comment-reply-button]");
    expect(buttons).toHaveLength(3);
    expect((buttons[0] as HTMLButtonElement).textContent).toContain("답글");
    click(buttons[1]);
    expect(setCommentReplyTo).toHaveBeenCalledTimes(1);
    expect(setCommentReplyTo.mock.calls[0][0]).toMatchObject({ id: "c-reply-1", author: "podobong" });
  });

  it("shows the 답글 작성 중 banner above the box and × clears the target", () => {
    const setCommentReplyTo = vi.fn();
    const { container } = mount(
      <CommentsSection {...props({ commentReplyTo: comments[0], setCommentReplyTo })} />,
    );
    const banner = container.querySelector("[data-comment-reply-banner]");
    expect(banner).toBeTruthy();
    expect((banner?.textContent || "").replace(/\s+/g, " ")).toContain("↪ @rina-main님에게 답글 작성 중");
    const closeBtn = banner?.querySelector("button") as HTMLButtonElement;
    expect(closeBtn.getAttribute("aria-label")).toBe("답글 취소");
    click(closeBtn);
    expect(setCommentReplyTo).toHaveBeenCalledWith(null);
    // The placeholder switches to the reply prompt.
    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.getAttribute("placeholder")).toBe("답글을 입력하세요...");
  });
});
