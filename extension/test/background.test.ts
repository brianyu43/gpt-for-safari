import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundToPanel, PanelToBackground } from "../src/shared/protocol";
import manifest from "../static/manifest.json";
import korean from "../static/_locales/ko/messages.json";
import english from "../static/_locales/en/messages.json";

function signal() {
  const listeners: Array<(...args: any[]) => any> = [];
  return {
    addListener(fn: (...args: any[]) => any) { listeners.push(fn); },
    removeListener(fn: (...args: any[]) => any) { listeners.splice(listeners.indexOf(fn), 1); },
    emit(...args: any[]) { return Promise.all(listeners.map(f => f(...args))); },
  };
}

let emitted: any[], socket: any, tabs: any[], api: any, documents: Map<number, string>, tokens: Map<number,string>;
let operations: any[];
let initialQuote: string, region: any;
const state = { accountId: "user-a", providers: [{id:"chatgpt",available:true,models:[{id:"a",efforts:["medium","high"],defaultEffort:"medium"}]}] };
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 1));

// Mock only browser and transport boundaries. Real port validation, helper,
// message routing, consent, tool policy, cancellation and stream reduction run.
class FixtureSocket {
  static OPEN = 1;
  readyState = 1;
  onmessage: any;
  onopen: any;
  onclose: any;
  constructor() { socket = this; queueMicrotask(() => this.onopen()); }
  inject(data: unknown) { this.onmessage({ data: JSON.stringify(data) }); }
  send(body: string) {
    const req = JSON.parse(body);
    emitted.push(req);
    if (req.type === "hello") {
      queueMicrotask(() => this.inject({type:"welcome"}));
      return;
    }
    if (req.type !== "req") return;
    const result = req.method === "providers" ? state : req.method === "send" ? {conversationId: "thread"} : [];
    queueMicrotask(() => this.inject({type:"res",id:req.id,result}));
  }
}

function makeBrowser() {
  return {
    runtime: {
      onConnect: signal(), onMessage: signal(), onInstalled: signal(), id:"luma",
      getURL: (file:string) => "safari-web-extension://luma/" + file,
      sendNativeMessage: vi.fn(async () => ({profile:"profile-1",port:9231,token:"test-proof"})),
    },
    action: {onClicked:signal(),setTitle:vi.fn(),setBadgeText:vi.fn()},
    commands: {onCommand:signal()},
    contextMenus: {onClicked:signal(),create:vi.fn()},
    i18n: {getMessage: (id:string) => id},
    permissions: {onRemoved:signal()},
    storage: {local:{get:async()=>({}),set:vi.fn()}},
    windows: {update:vi.fn()},
    tabs: {
      captureVisibleTab:vi.fn(async()=>"data:image/jpeg;base64,/9j//9k="),
      onActivated:signal(), onRemoved:signal(), onUpdated:signal(),
      get:async (id:number) => tabs.find(t => t.id === id),
      query:async () => tabs, create:vi.fn(), update:vi.fn(),
    },
    scripting: {
      executeScript: vi.fn(async ({target:{tabId},args:[msg]}) => {
        const key = documents.get(tabId);
        const req = msg.request;
        let result: any;
        if (msg.kind === "state") result = {documentKey:key, open:tokens.has(tabId), dockVersion:4};
        else if (msg.kind === "show") {tokens.set(tabId,msg.token); result=true;}
        else if (msg.kind === "hide") result = tokens.delete(tabId);
        else if (msg.kind === "verify") {
          result = msg.token === tokens.get(tabId) ? {documentKey:key} : false;
          if (result && msg.opening) {
            operations.push("open_context");
            result.page = {docId:key, text:"선택한 본문 " + tabId};
            result.selection = {docId:key, text:initialQuote};
          }
        }
        else if (msg.kind === "begin_capture") result = msg.partial ? (region && {docId:key, area:region}) : key;
        else if (msg.kind === "end_capture") result = true;
        else if (msg.kind === "dom") {
          operations.push(req.op);
          if (req.op === "capture") result = {text: "선택한 본문 " + tabId,docId:key};
          else if (req.docId !== key) return [{result:{error:"stale document"}}];
          else if (req.op === "prepare") result = {label:"메모",ticket:"one-use"};
          else result = true;
        }
        return [{result:{result}}];
      }),
    },
  };
}

async function connect(id=1, token=tokens.get(id)) {
  const frames: BackgroundToPanel[]=[];
  const port = {
    name:"luma-panel:"+token, sender:{tab:tabs.find(t=>t.id===id),id:"luma",url:api.runtime.getURL("panel.html")},
    onMessage:signal(), onDisconnect:signal(), disconnect:vi.fn(),
    postMessage:(value:BackgroundToPanel)=>frames.push(JSON.parse(JSON.stringify(value))),
  };
  await api.runtime.onConnect.emit(port);
  await port.onMessage.emit({type:"init"});
  await tick();
  return {
    port, frames, current:()=>frames.at(-1)!.state,
    send:async (msg:PanelToBackground)=>{await port.onMessage.emit(msg); await tick();},
  };
}
async function open(kind?:string) {
  if (kind) await api.contextMenus.onClicked.emit({menuItemId:kind,selectionText:"excluded text"},tabs[0]);
  else await api.action.onClicked.emit(tabs[0]);
  await tick();
  return connect();
}
function sends() { return emitted.filter(m=>m.method==="send"); }
async function propose() {
  const p = await open("page");
  await p.send({type:"send",text:"비교 메모 칸에 문장을 입력해 줘",sourceIds:p.current().sources.map(i=>i.id),model:"a",effort:"medium"});
  const runId = sends()[0].params.runId;
  const call = {type:"tool_call",id:"tool-1",runId,name:"fill_draft",args:{tabId:1,ref:"f1",text:"메모 초안"}};
  socket.inject(call);
  await tick();
  const approval = p.current().approvals[0];
  expect(approval.value).toBe("메모 초안");
  return {p,call,approval};
}

beforeEach(async () => {
  vi.resetModules();
  emitted=[]; operations=[]; tokens=new Map(); documents=new Map([[1,"one"],[2,"two"]]);
  initialQuote=""; region=null;
  tabs=[1,2,3,4].map(id=>({id,active:id===1,incognito:id===4,windowId:7,
    title:"자료 "+id+" https://test.invalid/?secret=unsafe",url:"https://test.invalid/p"+id+"?secret=unsafe#also-private"}));
  api=makeBrowser();
  vi.stubGlobal("browser",api);
  vi.stubGlobal("WebSocket",FixtureSocket);
  await import("../src/background/background");
});
afterEach(()=>{ vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("GPT for Safari panel and native bridge", () => {
  it("opens from the page menu with no summary prompt and preserves the open panel", async () => {
    api.i18n.getMessage = (id: keyof typeof korean) => korean[id].message;
    await api.runtime.onInstalled.emit({reason:"update"});
    expect(api.contextMenus.create).toHaveBeenCalledWith(expect.objectContaining({
      id:"page", contexts:["page"], title:"GPT for Safari 열기",
    }));
    expect(english.page.message).toBe("Open GPT for Safari");
    const p = await open("page");
    expect(p.frames.at(-1)!.tab.draft).toBe("");
    expect(p.current().sources.map(item => item.kind)).toEqual(["page"]);
    const token = tokens.get(1);
    await p.send({type:"draft",text:"작성 중인 질문"});
    await p.send({type:"remove_source",id:p.current().sources[0].id});
    await api.contextMenus.onClicked.emit({menuItemId:"page"},tabs[0]);
    expect(tokens.get(1)).toBe(token);
    expect(p.frames.at(-1)!.tab.draft).toBe("작성 중인 질문");
    expect(p.current().sources).toEqual([]);
    expect(operations).toEqual(["open_context"]);
    expect(sends()).toEqual([]);
  });
  it("distinguishes automatic connects from an explicit authentication retry", async()=>{
    const p=await open();
    const providerCalls=()=>emitted.filter(m=>m.method==="providers").map(m=>m.params.retry);
    expect(providerCalls()).toEqual([false]);
    await p.send({type:"refresh_providers"});
    expect(providerCalls()).toEqual([false,true]);
  });
  it("sends the requested image and effort once without storing it or granting tools",async()=>{
    const p=await open();
    await p.send({type:"remove_source",id:p.current().sources[0].id});
    const msg={type:"send" as const,model:"a",effort:"high",text:"현재 화면 캡처해 줘",sourceIds:[]};
    await p.send({type:"model",model:"a",effort:"high"});
    await p.send({...msg,effort:"medium"});
    expect(sends()).toHaveLength(0);
    expect(api.tabs.captureVisibleTab).not.toHaveBeenCalled();
    await p.send(msg);
    expect(api.tabs.captureVisibleTab).toHaveBeenCalledWith(7,expect.objectContaining({format:"jpeg"}));
    expect(sends()).toHaveLength(1);
    expect(sends()[0].params).toMatchObject({model:"a",effort:"high",actions:false,sources:[{imageURL:"data:image/jpeg;base64,/9j//9k=",kind:"screenshot"}]});
    expect(JSON.stringify(p.frames)).not.toContain("base64");
  });
  it("attaches only the active page for an explicit page request and skips tools for a summary",async()=>{
    const p=await open();
    await p.send({type:"send",model:"a",effort:"medium",text:"요약해 줘",sourceIds:p.current().sources.map(i=>i.id)});
    expect(sends()[0].params).toMatchObject({actions:false,sources:[{tabId:1,kind:"page",text:"선택한 본문 1"}]});
    expect(api.tabs.captureVisibleTab).not.toHaveBeenCalled();
  });
  it("discards a capture after a tab switch, even if switched back",async()=>{
    const p=await open();
    await p.send({type:"remove_source",id:p.current().sources[0].id});
    api.tabs.captureVisibleTab.mockImplementationOnce(async()=>{
      await api.tabs.onActivated.emit({tabId:2,windowId:7});
      await api.tabs.onActivated.emit({tabId:1,windowId:7});
      return "data:image/jpeg;base64,/9j//9k=";
    });
    await p.send({type:"send",model:"a",effort:"medium",text:"화면 캡처해 줘",sourceIds:[]});
    expect(p.current().error).toContain("탭이 바뀌");
    expect(p.current().sources).toEqual([]);
    expect(api.scripting.executeScript.mock.calls.at(-1)[0].args[0].kind).toBe("end_capture");
    expect(sends()).toEqual([]);
  });
  it("toggles the active tab with Option-G and keeps the toolbar hint in sync", async () => {
    expect(manifest.commands._execute_action.suggested_key.mac).toBe("Alt+G");
    expect(manifest.action.default_title).toBe("GPT for Safari (⌥G)");
    await api.action.onClicked.emit(tabs[0]);
    expect([...tokens.keys()]).toEqual([1]);
    expect(api.action.setTitle).toHaveBeenCalledWith({ tabId: 1, title: manifest.action.default_title });
    await api.action.onClicked.emit(tabs[0]);
    expect(tokens.size).toBe(0);
  });
  it("always opens beside the page, including after closing an explicitly overlaid panel",async()=>{
    const panel = await open();
    await panel.send({type:"overlay",enabled:true});
    expect(panel.current().overlay).toBe(true);
    await panel.send({type:"close_panel"});
    await api.action.onClicked.emit(tabs[0]);
    const calls=api.scripting.executeScript.mock.calls.map(([arg])=>arg.args?.[0]);
    expect(calls.filter(m=>m?.kind==="show").map(m=>m.overlay)).toEqual([false,false]);
  });
  it("accepts a shortcut only in the active top frame, without sending page data", async () => {
    const sender = { id: api.runtime.id, tab: tabs[0], frameId: 0, url: tabs[0].url };
    const press = (changes={}) => api.runtime.onMessage.emit({type:"toggle_from_page"}, {...sender,...changes});
    for (const invalid of [{id:"alien"}, {frameId:1}, {url:tabs[1].url}, {tab:tabs[1]},
                            {tab:{...tabs[0],incognito:true}}]) await press(invalid);
    expect(tokens.size).toBe(0);
    await press();
    expect(tokens.has(1)).toBe(true);
    await api.action.onClicked.emit(tabs[0]);
    expect(tokens.has(1)).toBe(true);
    await press();
    expect(tokens.has(1)).toBe(false);
    expect(operations).toEqual([]);
    expect(sends()).toEqual([]);
  });

  it("stages only the owning page on authenticated open, without sending or exposing it to foreign panels",async()=>{
    await api.action.onClicked.emit(tabs[3]); await tick();
    expect(tokens.size).toBe(0);
    const p=await open();
    expect(p.current().connection).toBe("connected");
    expect(operations).toEqual(["open_context"]);
    expect(p.current().sources).toMatchObject([{tabId:1,kind:"page",text:"선택한 본문 1"}]);
    expect(JSON.stringify(emitted)).not.toContain("선택한 본문");
    expect(sends()).toEqual([]);
    const impostor=await connect(1,crypto.randomUUID());
    expect(impostor.port.disconnect).toHaveBeenCalled();
    expect(impostor.frames).toEqual([]);
    expect(emitted[0]).toMatchObject({profile:"profile-1",role:"extension",token:"test-proof"});
  });
  it("tracks only the current drag, checks its sender and clears only the automatic quote", async()=>{
    initialQuote="미리 선택";
    const p=await open();
    const drag=(text:string,changes={},origin={})=>api.runtime.onMessage.emit({
      type:"selection_ready", token:tokens.get(1), documentKey:"one", selection:{text,docId:"one"}, ...changes
    }, {id:"luma",frameId:0,tab:tabs[0],url:tabs[0].url,...origin});
    expect(p.current().sources.map(i=>i.text)).toEqual(["선택한 본문 1","미리 선택"]);
    await drag("다른 패널",{token:"other"});
    await drag("다른 문서",{documentKey:"other"});
    await drag("다른 프레임",{},{frameId:1});
    await drag("다른 주소",{},{url:tabs[1].url});
    await drag("다른 확장",{},{id:"other"});
    expect(p.current().sources.map(i=>i.text)).toEqual(["선택한 본문 1","미리 선택"]);
    await drag("미리 선택");
    await drag("두 번째 문장");
    await drag("세 번째 문장");
    expect(p.current().sources.map(i=>i.text)).toEqual(["선택한 본문 1","세 번째 문장"]);
    expect(sends()).toEqual([]);
    await drag("",{type:"selection_cleared",token:"wrong"});
    await drag("",{type:"selection_cleared"},{frameId:2});
    expect(p.current().sources).toHaveLength(2);
    await drag("",{type:"selection_cleared"});
    expect(p.current().sources.map(i=>i.kind)).toEqual(["page"]);
    await p.send({type:"remove_source",id:p.current().sources[0].id});
    await p.send({type:"send",model:"a",effort:"medium",text:"선택한 문장을 설명해줘",sourceIds:[]});
    expect(sends()[0].params.sources).toEqual([]);
  });
  it("preserves explicitly attached text and ignores late arrivals after deselection",async()=>{
    initialQuote="선택한 본문 1";
    const p=await open();
    await p.send({type:"attach",kind:"selection"});
    const sender={id:"luma",frameId:0,tab:tabs[0],url:tabs[0].url};
    const base={token:tokens.get(1),documentKey:"one"};
    const drag=()=>api.runtime.onMessage.emit({...base,type:"selection_ready",selection:{text:"새 선택",docId:"one"}},sender);
    const clear=()=>api.runtime.onMessage.emit({...base,type:"selection_cleared"},sender);
    await drag();
    expect(p.current().sources.map(i=>i.kind)).toEqual(["page","selection","selection"]);
    await clear();
    const pending=drag();
    await clear();
    await pending;
    expect(p.current().sources.map(i=>i.text)).toEqual(["선택한 본문 1","선택한 본문 1"]);
    expect(sends()).toEqual([]);
  });
  it("cancels region picking without capturing pixels and refuses a malformed region",async()=>{
    const p=await open();
    const initial=p.current().sources;
    await p.send({type:"capture_region"});
    expect(p.current().error).toBeUndefined();
    expect(p.current().capturing).toBe(false);
    region={x:0,y:0,width:100,height:100,viewportWidth:50,viewportHeight:50};
    await p.send({type:"capture_region"});
    expect(p.current().error).toBeTruthy();
    expect(p.current().sources).toEqual(initial);
    expect(api.tabs.captureVisibleTab).not.toHaveBeenCalled();
    expect(sends()).toEqual([]);
  });
  it("crops before preview, replaces only the previous crop and never falls back to a full screenshot",async()=>{
    const p=await open();
    region={x:10,y:20,width:120,height:90,viewportWidth:900,viewportHeight:600};
    const drawImage=vi.fn();
    vi.stubGlobal("Image",class {naturalWidth=1800;naturalHeight=1200;async decode(){}});
    vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({drawImage} as any);
    const jpeg="data:image/jpeg;base64,CROP";
    vi.spyOn(HTMLCanvasElement.prototype,"toDataURL").mockReturnValue(jpeg);
    api.tabs.captureVisibleTab.mockResolvedValue("data:image/png;base64,PRIVATE_FULL_IMAGE");
    await p.send({type:"capture_region"});
    expect(drawImage).toHaveBeenCalledWith(expect.anything(),20,40,240,180,0,0,240,180);
    expect(p.current().sources[1]).toMatchObject({kind:"screenshot",partial:true,imageURL:jpeg});
    const sender={id:"luma",frameId:0,tab:tabs[0],url:tabs[0].url};
    const base={token:tokens.get(1),documentKey:"one"};
    await api.runtime.onMessage.emit({...base,type:"selection_ready",selection:{text:"문장",docId:"one"}},sender);
    await api.runtime.onMessage.emit({...base,type:"selection_cleared"},sender);
    expect(p.current().sources.map(i=>i.kind)).toEqual(["page","screenshot"]);
    expect(sends()).toEqual([]);
    await p.send({type:"capture_region"});
    expect(p.current().sources).toHaveLength(2);
    expect(JSON.stringify(p.frames)).not.toContain("PRIVATE_FULL_IMAGE");
    await p.send({type:"send",text:"화면 캡처해 줘",sourceIds:p.current().sources.map(i=>i.id),model:"a",effort:"medium"});
    expect(sends()[0].params.sources[1].imageURL).toBe(jpeg);
    expect(api.tabs.captureVisibleTab).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(emitted)).not.toContain("PRIVATE_FULL_IMAGE");
  });
  it("respects removal even if the draft still asks for a capture", async()=>{
    const p=await open();
    await p.send({type:"remove_source",id:p.current().sources[0].id});
    await p.send({type:"send",model:"a",effort:"medium",text:"현재 탭 요약",sourceIds:[]});
    expect(sends()[0].params.sources).toEqual([]);
  });
  it("binds selection to the scanned range, enforces exact consent, exposes only selected tabs and routes the stream",async()=>{
    const p=await open("selection");
    await p.send({type:"list_tabs"});
    expect(p.current().tabs.map(t=>t.tabId)).toEqual([1,2,3]);
    const first=p.current().sources[0];
    await p.send({type:"attach",kind:"page",tabId:2});
    await p.send({type:"send",text:"비교",sourceIds:[first.id],model:"a",effort:"medium"});
    expect(sends()).toHaveLength(0);
    await p.send({type:"send",text:"비교",sourceIds:p.current().sources.map(i=>i.id),model:"a",effort:"medium"});
    const req=sends()[0].params;
    expect(req.sources.map((x:any)=>x.kind)).toEqual(["selection","page","page"]);
    expect(req.sources.map((x:any)=>x.text)).toEqual(["선택한 본문 1","선택한 본문 1","선택한 본문 2"]);
    expect(JSON.stringify(req)).not.toMatch(/secret|unsafe|also-private|excluded text|docId|fullURL/);
    const event=(kind:string,text="")=>socket.inject({type:"chat",runId:req.runId,conversationId:"thread",event:{kind,text,messageId:"reply"}});
    event("message_start"); event("text_delta","좋"); event("text_delta","아요"); event("done");
    expect(p.current().conversation!.messages[1].blocks[0]).toEqual({type:"text",text:"좋아요"});
    expect(p.current().citations.reply.map(t=>t.tabId)).toEqual([1,2]);
    await p.send({type:"switch_tab",tabId:2});
    expect(api.tabs.update).toHaveBeenCalledWith(2,{active:true});
    await p.send({type:"send",text:"다음",sourceIds:[],model:"a",effort:"medium"});
    expect(sends()[1].params).toMatchObject({conversationId:"thread",sources:[]});
    socket.inject({type:"providers",accountId:"user-b",providers:state.providers});
    expect(p.current().conversation).toBeNull();
    expect(p.current().citations).toEqual({});
  });
  it("does not substitute for a navigated source or transmit a partial comparison",async()=>{
    const p=await open("page");
    await p.send({type:"list_tabs"});
    await p.send({type:"attach",kind:"page",tabId:2});
    documents.set(2,"new");
    await p.send({type:"send",text:"비교",sourceIds:p.current().sources.map(i=>i.id),model:"a",effort:"medium"});
    expect(p.current().error).toBeTruthy();
    expect(sends()).toEqual([]);
  });
  it("requires one successful approval and ignores duplicate calls",async()=>{
    const {p,approval,call}=await propose();
    await p.send({type:"approval",id:"stale",allow:true});
    expect(operations).not.toContain("perform");
    await p.send({type:"approval",id:approval.id,allow:true});
    socket.inject(call);
    await p.send({type:"approval",id:approval.id,allow:true});
    expect(operations.filter(op=>op==="perform")).toHaveLength(1);
    expect(emitted.at(-1)).toMatchObject({type:"tool_result",id:call.id});
  });
  it.each(["cancel","switch","revoke","deny","closed","local-close","navigate"])("invalidates approval after %s",async reason=>{
    const {p,approval}=await propose();
    if (reason==="cancel") await p.send({type:"cancel"});
    if (reason==="switch") await api.tabs.onActivated.emit({tabId:2});
    if (reason==="revoke") await api.permissions.onRemoved.emit({});
    if (reason==="deny") await p.send({type:"approval",id:approval.id,allow:false});
    if (reason==="closed") await p.port.onDisconnect.emit();
    if (reason==="local-close") await api.runtime.onMessage.emit({type:"panel_closed",token:tokens.get(1)},{tab:tabs[0]});
    if (reason==="navigate") await api.tabs.onUpdated.emit(1,{status:"loading"});
    await p.send({type:"approval",id:approval.id,allow:true});
    expect(operations).not.toContain("perform");
    expect(operations).toContain("discard");
  });
});
