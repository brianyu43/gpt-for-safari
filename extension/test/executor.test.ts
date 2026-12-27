import { beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool, type ExecutionContext } from "../src/background/executor";
import { handleDOM } from "../src/content/dom-tools";
import { fakeLayout } from "./setup-dom";

beforeEach(() => {
  fakeLayout();
  vi.restoreAllMocks();
  document.body.innerHTML = `
    <p>내용 비교</p>
    <form><label for="draft">요약</label><textarea id="draft"></textarea></form>
    <a href="/guide">문서 열기</a>`;
});

function fixture() {
  const { text, docId } = handleDOM({ op: "capture", kind: "page" });
  const controller = new AbortController();
  const tabId = 42;
  const ctx: ExecutionContext = {
    pages: [{ tabId, docId, url: location.href, text }],
    signal: controller.signal,
    rpc: vi.fn(async (id, request) => {
      expect(id).toEqual(tabId);
      return handleDOM(request);
    }),
    approve: vi.fn(async () => true),
    openLink: vi.fn(async () => {}),
  };
  const draft = { tabId, ref: text.match(/\[입력 (f\d+)\]/)?.[1], text: "직접 제출할 초안" };
  const link = { tabId, ref: text.match(/\[링크 (l\d+)\]/)?.[1] };
  const field = document.querySelector("textarea")!;
  return { ctx, controller, draft, link, field };
}

describe("consent for each action", () => {
  it("shows exact destination, label, field and value and only writes a draft", async () => {
    const { ctx, draft, field } = fixture();
    const handler = vi.fn();
    for (const event of ["input", "change", "click", "submit", "keydown"]) field.form!.addEventListener(event, handler);
    ctx.approve = vi.fn(async req => {
      expect(req.host).toBe(location.host);
      expect(req.summary).toContain("42");
      expect(req.summary).toContain("요약");
      expect(req.value).toBe(draft.text);
      expect(field.value).toBe("");
      return true;
    });
    const result = await executeTool("fill_draft", draft, ctx);
    expect(result.isError).toBe(false);
    expect(field.value).toBe(draft.text);
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(draft.text);
    expect((await executeTool("fill_draft", draft, ctx)).isError).toBe(true);
    expect(ctx.approve).toHaveBeenCalledTimes(1);
  });

  it("opens only the original anchor without clicking it or invoking site code", async () => {
    const { ctx, link } = fixture();
    const anchor = document.querySelector("a")!;
    const handler = vi.fn();
    anchor.addEventListener("click", handler);
    expect((await executeTool("open_link", link, ctx)).isError).toBe(false);
    expect(ctx.approve).toHaveBeenCalledWith(expect.objectContaining({ value: anchor.href }));
    expect(ctx.openLink).toHaveBeenCalledWith(link.tabId, anchor.href);
    expect(handler).not.toHaveBeenCalled();
  });

  it("uses only the reviewed excerpt and never leaks new page text or browser error details", async () => {
    const { ctx } = fixture();
    document.querySelector("p")!.textContent = "새로운 정보";
    const find = (query: string) => executeTool("find", { tabId: 42, query }, ctx);
    expect((await find("비교")).content[0].text).toContain("내용 비교");
    expect((await find("새로운")).content[0].text).not.toContain("정보");
    ctx.rpc = vi.fn(async () => { throw new Error("https://example.org/?secret=abcdef"); });
    const result = await find("내용");
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("scrolls without discovering any further page content", async () => {
    const { ctx } = fixture();
    const scroll = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    const result = await executeTool("scroll", { tabId: 42, direction: "down" }, ctx);
    expect(result.isError).toBe(false);
    expect(scroll).toHaveBeenCalledWith({ top: window.innerHeight * 0.8, behavior: "instant" });
    expect(JSON.stringify(result)).not.toContain("내용 비교");
    expect(ctx.approve).not.toHaveBeenCalled();
  });

  it("rejects ambiguous scope, missing attachment, wrong tab, forbidden tool and unexpected fields before RPC", async () => {
    const { ctx, draft } = fixture();
    expect((await executeTool("click", draft, ctx)).isError).toBe(true);
    expect((await executeTool("fill_draft", { ...draft, submit: true }, ctx)).isError).toBe(true);
    expect((await executeTool("fill_draft", { ...draft, tabId: 123 }, ctx)).isError).toBe(true);
    ctx.pages.push(ctx.pages[0]);
    expect((await executeTool("fill_draft", draft, ctx)).isError).toBe(true);
    ctx.pages = [];
    expect((await executeTool("fill_draft", draft, ctx)).isError).toBe(true);
    expect(ctx.rpc).not.toHaveBeenCalled();
  });

  it("disallows ambiguous controls, fields absent from the excerpt and stale document identifiers", async () => {
    const { ctx, draft } = fixture();
    ctx.pages[0].text = "요약";
    expect((await executeTool("fill_draft", draft, ctx)).isError).toBe(true);
    ctx.pages[0].docId = "stale";
    expect((await executeTool("fill_draft", draft, ctx)).isError).toBe(true);
    document.body.insertAdjacentHTML("beforeend", "<input aria-label='요약'>");
    const next = fixture();
    expect((await executeTool("fill_draft", next.draft, next.ctx)).isError).toBe(true);
    expect(next.ctx.approve).not.toHaveBeenCalled();
    expect(ctx.approve).not.toHaveBeenCalled();
  });

  it.each(["reject", "stop", "hidden", "changed", "label", "rerender", "navigation", "form", "disable"])(
    "does not perform an operation if %s occurs while awaiting consent", async reason => {
      const { ctx, controller, draft, field } = fixture();
      ctx.approve = vi.fn(async () => {
        if (reason === "reject") return false;
        if (reason === "stop") controller.abort();
        if (reason === "hidden") field.parentElement!.hidden = true;
        if (reason === "changed") field.value = "사용자가 먼저 입력한 값";
        if (reason === "label") document.querySelector("label")!.textContent = "다른 대상";
        if (reason === "rerender") field.replaceWith(field.cloneNode());
        if (reason === "navigation") window.dispatchEvent(new Event("pagehide"));
        if (reason === "form") field.form!.action = "/other";
        if (reason === "disable") field.disabled = true;
        return true;
      });
      const result = await executeTool("fill_draft", draft, ctx);
      expect(ctx.approve).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(document.querySelector("textarea")!.value).toBe(reason === "changed" ? "사용자가 먼저 입력한 값" : "");
    },
  );

  it("rejects a link whose URL changed after the preview", async () => {
    const { ctx, link } = fixture();
    ctx.approve = async () => {
      document.querySelector("a")!.href = "/other";
      return true;
    };
    expect((await executeTool("open_link", link, ctx)).isError).toBe(true);
    expect(ctx.openLink).not.toHaveBeenCalled();
  });
});
