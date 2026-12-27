import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeLayout } from "./setup-dom";
import { handleDOM, PANEL_HOST_TAG } from "../src/content/dom-tools";

const page = () => handleDOM({ op: "capture", kind: "page" });
const selection = () => handleDOM({ op: "capture", kind: "selection" });

beforeEach(() => {
  fakeLayout();
  vi.restoreAllMocks();
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = `
    <h1>제품 비교 <span hidden>비공개 제목</span></h1>
    <main><p>가격 <b>20원</b> <span aria-hidden="true">비공개 정보</span></p>
    <table><tr><th>제품</th><th>수량</th></tr><tr><td>A</td><td>7</td></tr></table>
    <a href="/guide">안내 <i hidden>비공개 링크</i></a>
    <a href="/lookup?q=비공개">조회</a>
    <input type="hidden" value="비공개">
    <div contenteditable="true"><p>비공개</p></div>
    <textarea aria-label="초안">비공개</textarea>
    <select><option selected>비공개</option></select>
    <input value="비공개" placeholder="저장된 정보">
    <input type="password" value="비공개">
    <script>비공개</script>
    <div hidden><p>비공개</p></div>
    <div style="visibility:hidden"><p>비공개</p></div>
    <div style="opacity:0">비공개</div>
    <div style="display:none">비공개</div>
    <iframe>비공개</iframe><${PANEL_HOST_TAG}>비공개</${PANEL_HOST_TAG}>
    <p>https://example.org/store?id=비공개#private</p>
    <label for="draft">메모 <em hidden>비공개 레이블</em></label>
    <textarea id="draft"></textarea></main>`;
});

describe("document-scoped excerpt", () => {
  it("reads visible text and labelled actions, never hidden text, query strings, input values or frame contents", () => {
    const { text, truncated, docId } = page();
    expect(text).toContain("# 제품 비교");
    expect(text).toContain("가격 20원");
    expect(text).toContain("제품 | 수량");
    expect(text).toContain("https://example.org/store");
    expect(text).not.toMatch(/비공개|private|저장된 정보/);
    expect(text).toMatch(/\[링크 l\d+\] 안내/);
    expect(text).toMatch(/\[입력 f\d+\] 메모/);
    expect(truncated).toBe(false);
    expect(page()).toEqual({ docId, text, truncated });
    expect(handleDOM({ op: "validate", docId })).toBe(true);
  });

  it("captures only selected substrings and filters excluded descendants", () => {
    const p = document.querySelector("main p")!;
    p.insertAdjacentHTML("beforeend", "<span>할인 없음</span>");
    const r = document.createRange();
    r.setStart(p.firstChild!, 1);
    r.setEnd(p.lastChild!.firstChild!, 2);
    window.getSelection()!.addRange(r);
    expect(selection().text).toBe("격 20원 할인");
    document.querySelector("textarea")!.focus();
    document.querySelector("textarea")!.select();
    expect(selection().text).toBe("");
  });

  it("never assigns refs to sensitive or ambiguous classes of control", () => {
    document.body.innerHTML = `
      <label>비밀번호<input type="text"></label>
      <input type="password" placeholder="메모">
      <input type="email" placeholder="메일">
      <input placeholder="키" autocomplete="one-time-code">
      <input placeholder="카드번호">
      <input placeholder="내용" readonly>
      <input placeholder="비활성" disabled>
      <input placeholder="입력" style="display:none">
      <form><input type="password"><textarea placeholder="추가 정보"></textarea></form>
      <textarea>기존값</textarea>
      <div contenteditable="true">편집내용</div>
      <a href="/docs" download>문서</a>
      <a href="/docs" onclick="return false">열기</a>
      <a href="/go">결제</a><button>전송</button>`;
    expect(page().text).not.toMatch(/\[입력 |\[링크 |기존값|편집내용/);
  });

  it("bounds capture, reports truncation and never exposes controls beyond the cutoff", () => {
    document.body.innerHTML = "<p>" + "가".repeat(15999) + "😀공개</p><input placeholder='메모'>";
    const { text, truncated } = page();
    expect(text).toBe("가".repeat(15999));
    expect(truncated).toBe(true);
  });

  it("invalidates approvals and document IDs across navigation and page cache restoration", () => {
    const first = page();
    history.pushState({}, "", "/another");
    expect(() => handleDOM({ op: "validate", docId: first.docId })).toThrow();
    const second = page();
    expect(first.docId).not.toBe(second.docId);
    window.dispatchEvent(new Event("pagehide"));
    expect(() => handleDOM({ op: "validate", docId: second.docId })).toThrow();
  });

  it("allows one use of a ticket for the unchanged field and approved value", () => {
    const { docId, text: excerpt } = page();
    const ref = excerpt.match(/\[입력 (f\d+)\]/)[1];
    const command = { name: "fill_draft", ref, text: "입력할 글" };
    const { ticket } = handleDOM({ op: "prepare", docId, command, excerpt });
    command.text = "바뀐 글";
    expect(handleDOM({ op: "perform", docId, ticket })).toBe(true);
    expect(document.querySelector<HTMLTextAreaElement>("#draft")!.value).toBe("입력할 글");
    expect(() => handleDOM({ op: "perform", docId, ticket })).toThrow();
  });
});
