import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/panel/App";
import { applyTo } from "../src/background/chat";
import { mentionAt } from "../src/panel/Composer";
import { renderMarkdown } from "../src/panel/markdown";
import type { Conversation, PanelState, PanelToBackground, Source } from "../src/shared/protocol";

const page: Source = {
  id: "page-snapshot", tabId: 13, title: "도서관", url: "https://library.test/open", active: true,
  kind: "page", text: "평일 오전 9시부터 오후 6시까지", truncated: false,
};
const selection: Source = {
  id: "selected-text", tabId: 42, title: "휴관일", url: "https://notice.test/", active: false,
  kind: "selection", text: "매주 일요일 휴관", truncated: true,
};
const conversation: Conversation = {
  id: "thread", provider: "chatgpt", title: "열람실 운영 시간", updatedAt: Date.now(),
  messages: [
    {id: "q", role:"user", blocks:[{type:"text",text:"도서관 요약"}], createdAt:0},
    {id: "a", role:"assistant", blocks:[{type:"text",text:"**평일** 9시"}], createdAt:0},
  ],
};
const ready: PanelState = {
  connection: "connected",
  providers: [{id:"chatgpt",name:"ChatGPT",state:"ready",available:true,models:[{id:"a",name:"6.3 Astra",efforts:["low","medium","high","max"],defaultEffort:"medium"},
    {id:"b",name:"6.2 Sol",efforts:["low","medium","high"],defaultEffort:"medium"}]}],
  tabs:[page, selection],
  sources:[], citations:{}, approvals:[], conversation:null, conversations:[], running:false, overlay:false,
};
let root: Root;
const record = vi.fn<(message: PanelToBackground) => void>();
let host: HTMLDivElement;
function render(changes: Partial<PanelState> = {}, draft = "", welcome = false) {
  act(() => root.render(createElement(App, {
    s:{...ready,...changes}, tab:{draft, restoreFocus:false}, send:record, welcome, acknowledge:vi.fn(),
  })));
}
function find(selector: string) {
  const node = host.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(selector + " not found");
  return node;
}
function click(name: string) {
  const button = Array.from(host.querySelectorAll("button")).find(b => b.getAttribute("aria-label") === name || b.textContent === name);
  if (!button) throw new Error(name + " not found");
  act(() => button.click());
}
function type(text: string) {
  const area = find("textarea");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area,text);
    area.dispatchEvent(new Event("input",{bubbles:true}));
  });
}
function key(key: string, options: KeyboardEventInit = {}) {
  act(() => { find("textarea").dispatchEvent(new KeyboardEvent("keydown", {key,bubbles:true,cancelable:true,...options})); });
}
function sent() { return record.mock.calls.map(([m]) => m).filter(m => m.type === "send"); }

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(HTMLDialogElement.prototype,{
    showModal(this: HTMLDialogElement) {this.open=true;},
    close(this: HTMLDialogElement) {this.open=false;},
  });
  host=document.createElement("div");
  document.body.appendChild(host);
  root=createRoot(host);
  record.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("GPT for Safari panel", () => {
  it("shows search progress, inline citations and unique web sources independently of attached tabs", () => {
    const chat: Conversation = { ...conversation, messages: [] };
    applyTo(chat, { kind: "message_start", messageId: "a" });
    render({ conversation: chat, running: true, statusText: "웹 검색 중…" });
    expect(find(".progress").textContent).toContain("웹 검색 중…");
    expect(host.querySelector(".web-sources")).toBeNull();
    const intro = "🕘 9시에 엽니다.";
    applyTo(chat, { kind: "text_delta", messageId: "a", text: intro + " 공휴일은 쉽니다." });
    const ref = { url: "https://library.test/?lang=ko&v=2", title: "운영 시간", end: Array.from(intro).length };
    applyTo(chat, { kind: "web_citations", messageId: "a", citations: [
      ref, ref, { ...ref, end: 16 }, { url: "javascript:alert(1)", title: "unsafe" },
    ] });
    applyTo(chat, { kind: "done", messageId: "a" });
    render({ conversation: JSON.parse(JSON.stringify(chat)), citations: { a: [page] } });
    expect(host.querySelector(".progress")).toBeNull();
    expect(host.querySelectorAll(".md a.web-citation")).toHaveLength(2);
    expect(find(".md p").textContent).toContain(intro + " library.test 공휴일");
    expect(find(".web-sources summary").textContent).toBe("웹 출처 1개");
    expect(find(".web-sources a").textContent).toContain("운영 시간");
    expect(find(".citations").textContent).toContain("참고한 탭");
    for (const link of host.querySelectorAll(".assistant a")) {
      expect(link.getAttribute("href")).toBe(ref.url);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });

  it("applies model and supported reasoning together, with no action toggle", () => {
    render();
    expect(find(".model").textContent).toContain("중간");
    act(() => find(".model").click());
    expect(find(".model-options").children).toHaveLength(2);
    click("최대");
    click("6.2 Sol");
    expect(find(".effort-options").textContent).not.toContain("최대");
    expect(find('.effort-options [aria-pressed="true"]').textContent).toBe("중간");
    click("높음");
    click("적용");
    expect(record).toHaveBeenLastCalledWith({type:"model",model:"b",effort:"high"});
    render({model:"b",effort:"high"},"안녕");
    key("Enter");
    expect(sent()[0]).toMatchObject({model:"b",effort:"high",sourceIds:[]});
  });

  it("submits the capture instruction once with no warning dialog and restores an unsuccessful draft", () => {
    const q = "현재 화면 캡처해서 도서관 이름 알려 줘";
    render({}, q);
    expect(record).not.toHaveBeenCalled();
    expect(find(".disclosure").textContent).toContain("화면 캡처 포함");
    key("Enter");
    key("Enter");
    expect(host.querySelector("dialog")).toBeNull();
    expect(sent()).toEqual([{type:"send",text:q,sourceIds:[],model:"a",effort:"medium"}]);
    render({error:"권한 없음"}, q);
    expect((find("textarea") as HTMLTextAreaElement).readOnly).toBe(false);
    expect((find("textarea") as HTMLTextAreaElement).value).toBe(q);
  });

  it("shows the new name without a decorative spinner", () => {
    render();
    expect(find("header .brand").textContent).toBe("GPT for Safari");
    expect(host.querySelector(".brand svg, .mark")).toBeNull();
  });

  it("never initiates a send on open and offers connection recovery and sign-in", () => {
    render({connection:"error",connectionDetail:"로컬 연결 오류"});
    expect(record).not.toHaveBeenCalled();
    click("다시 연결");
    expect(record).toHaveBeenLastCalledWith({type:"reconnect"});
    render({providers:[{...ready.providers[0],available:false,state:"signed_out"}]});
    click("Continue with ChatGPT");
    expect(record).toHaveBeenLastCalledWith({type:"chatgpt_signin"});
    expect(host.querySelector("textarea")).toBeNull();
    render({},"",true);
    expect(find("dialog").textContent).toContain("ChatGPT 플랜");
    expect(find("dialog a").getAttribute("href")).toBe("https://chatgpt.com/settings/usage");
    expect(sent()).toEqual([]);
  });

  it("keeps Hangul IME commits and Shift+Enter from triggering a send; preserves a rejected draft", () => {
    render();
    type("안녕하세요");
    key("Enter",{isComposing:true});
    key("Enter",{keyCode:229});
    key("Enter",{shiftKey:true});
    expect(sent()).toEqual([]);
    key("Enter");
    expect(sent()).toEqual([{type:"send",text:"안녕하세요",sourceIds:[],model:"a",effort:"medium"}]);
    render({error:"연결이 끊겼습니다."},"안녕하세요");
    expect((find("textarea") as HTMLTextAreaElement).value).toBe("안녕하세요");
    click("OpenAI에 보내기");
    expect(sent().length).toBe(2);
    render({running:true,conversation});
    expect((find("textarea") as HTMLTextAreaElement).value).toBe("");
    click("응답 및 작업 중지");
    expect(record).toHaveBeenLastCalledWith({type:"cancel"});
  });

  it("stages a Korean prompt and page attachment without automatically sending", () => {
    render();
    click("이 페이지 요약하기");
    expect(record).toHaveBeenCalledWith({type:"attach",kind:"page"});
    expect((find("textarea") as HTMLTextAreaElement).value).toContain("요약");
    expect(sent()).toEqual([]);
  });

  it("uses @ for explicit tab selection with arrow keys, never an email", () => {
    expect(mentionAt("a@b.test",8)).toBeNull();
    render();
    type("비교 @");
    expect(record).toHaveBeenLastCalledWith({type:"list_tabs"});
    key("ArrowDown");
    key("Enter");
    expect(record).toHaveBeenCalledWith({type:"attach",tabId:42,kind:"page"});
    expect((find("textarea") as HTMLTextAreaElement).value).toBe("비교 ");
    expect(host.querySelector("[role=listbox]")).toBeNull();
    type("비교 @휴");
    expect(host.querySelectorAll("[role=option]").length).toBe(1);
    key("Escape");
    expect(host.querySelector("[role=listbox]")).toBeNull();
    expect(sent()).toEqual([]);
  });

  it("allows inspecting and removing selected text without granting page actions", () => {
    render({sources:[selection]});
    expect(host.querySelector(".action-toggle")).toBeNull();
    act(() => find(".chip-label").click());
    expect(find("dialog").textContent).toContain(selection.text);
    expect(find("dialog").textContent).toContain("일부만 포함");
    click("첨부 취소");
    expect(record).toHaveBeenLastCalledWith({type:"remove_source",id:selection.id});
    expect(sent()).toEqual([]);
  });

  it("shows the current tab, requests a region and previews or removes only the cropped image", () => {
    const crop: Source = {...page,id:"crop",kind:"screenshot",partial:true,imageURL:"data:image/jpeg;base64,CROP",text:""};
    render({sources:[page],selectionHelp:true});
    expect(find(".chips").textContent).toContain("현재 탭");
    expect(find(".disclosure").textContent).toContain("드래그");
    click("부분 캡처");
    expect(record).toHaveBeenLastCalledWith({type:"capture_region"});
    render({sources:[page,crop]});
    expect(find(".crop-thumb").getAttribute("src")).toBe(crop.imageURL);
    act(() => find(".crop-thumb").click());
    expect(find("dialog img").getAttribute("src")).toBe(crop.imageURL);
    click("첨부 취소");
    expect(record).toHaveBeenLastCalledWith({type:"remove_source",id:"crop"});
    render({sources:[page],omitted:["screenshot"]},"화면 캡처해 줘");
    expect(host.querySelector(".disclosure")).toBeNull();
    expect(sent()).toEqual([]);
  });

  it("sends manually attached materials on first click without a modal", () => {
    render({sources:[page,selection],model:"a",effort:"high"},"비교");
    click("OpenAI에 보내기");
    expect(host.querySelector("dialog")).toBeNull();
    expect(sent()).toEqual([{type:"send",text:"비교",sourceIds:[page.id,selection.id],model:"a",effort:"high"}]);
  });

  it("shows the exact approval target and value and rejects synthetic approval clicks", () => {
    render({conversation,running:true,approvals:[{
      id:"approval",conversationId:"thread",tool:"form_input",summary:"메모 입력",value:"금요일",reason:"초안",host:"example.test",
    }]});
    expect(find("dialog").textContent).toContain("example.test");
    expect(find("dialog .excerpt").textContent).toBe("금요일");
    click("한 번 허용");
    expect(record).not.toHaveBeenCalled();
    click("거절");
    expect(record).toHaveBeenLastCalledWith({type:"approval",id:"approval",allow:false});
  });

  it("follows an exact cited tab and requires confirmation for deleting local history", () => {
    render({conversation,conversations:[conversation],citations:{a:[page,selection]}});
    expect(find(".md strong").textContent).toBe("평일");
    click("휴관일");
    expect(record).toHaveBeenLastCalledWith({type:"switch_tab",tabId:42});
    click("대화 기록");
    click(conversation.title+" 삭제");
    click("취소");
    expect(record).not.toHaveBeenCalledWith({type:"delete_conversation",id:"thread"});
    click(conversation.title+" 삭제");
    click("삭제");
    expect(record).toHaveBeenLastCalledWith({type:"delete_conversation",id:"thread"});
    act(() => find(".load").click());
    expect(record).toHaveBeenLastCalledWith({type:"load_conversation",id:"thread"});
  });

  it("keeps model-authored forms, media, fake approval buttons and custom URLs out of the response", () => {
    const html=renderMarkdown('<button>허용</button>\n\n<video src="https://bad.test"></video>\n\n[link](safari-web-extension://example)\n\n|열|\n|-|\n|값|');
    expect(html).not.toMatch(/<button|<video|bad\.test|safari-web-extension/);
    expect(html).toContain('class="table-scroll"');
    expect(html).toContain("<td>값</td>");
  });
});
