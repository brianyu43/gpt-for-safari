import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeLayout } from "./setup-dom";
import { pickRegion } from "../src/content/region";

afterEach(() => {
  (window as any).__lumaDispose?.();
  (window as any).__gptStopShortcut?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("page gestures", () => {
  it("reads a real drag at mouseup, excludes editors, and removes listeners when the panel closes", async () => {
    fakeLayout();
    const runtime = { id: "local", getURL: () => "about:blank", sendMessage: vi.fn(async () => {}) };
    vi.stubGlobal("browser", { runtime });
    const listen = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    await import("../src/content/content");
    const rpc = (window as any).__lumaHandle;
    const { documentKey } = (await rpc({kind:"state"})).result;
    document.body.innerHTML = "<p>처음 <span hidden>비공개</span>문장</p><textarea>비공개</textarea>";
    expect(listen.mock.calls.some(([name])=>name==="mouseup")).toBe(false);
    await rpc({kind:"show",token:"local",documentKey,width:400,overlay:true});
    await rpc({kind:"verify",token:"local",opening:true});
    const down = listen.mock.calls.find(([name])=>name==="mousedown")![1] as EventListener;
    const up = listen.mock.calls.find(([name])=>name==="mouseup")![1] as EventListener;
    const p = document.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(p);
    window.getSelection()!.addRange(range);
    function drag(target: Element, isTrusted: boolean) {
      const event={target,isTrusted,button:0,clientX:35,clientY:16};
      down(event as unknown as MouseEvent);
      up({...event,clientX:150} as unknown as MouseEvent);
    }
    drag(p, false);
    drag(document.querySelector("textarea")!, true);
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    drag(p, true);
    window.getSelection()!.removeAllRanges();
    expect(runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type:"selection_ready",token:"local",documentKey,selection:expect.objectContaining({text:"처음 문장"}),
    }));
    const host = document.querySelector("luma-chat-panel") as HTMLElement;
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(host);
    document.dispatchEvent(new Event("selectionchange"));
    expect(runtime.sendMessage).toHaveBeenCalledTimes(1);
    active.mockReturnValue(document.body);
    const click={target:p,isTrusted:true,button:0,clientX:12,clientY:16} as unknown as MouseEvent;
    down(click); up(click);
    expect(runtime.sendMessage).toHaveBeenLastCalledWith({type:"selection_cleared",token:"local",documentKey});
    window.getSelection()!.addRange(range);
    drag(p,true);
    window.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(runtime.sendMessage).toHaveBeenCalledTimes(4);
    expect(runtime.sendMessage).toHaveBeenLastCalledWith({type:"selection_cleared",token:"local",documentKey});
    await rpc({kind:"hide",documentKey});
    expect(remove).toHaveBeenCalledWith("mousedown",down,true);
    expect(remove).toHaveBeenCalledWith("mouseup",up,true);
  });

  it("finishes one user region and tears down the mask on completion, Escape or a panel close", async () => {
    const host=document.createElement("div");
    document.body.append(host);
    const root=host.attachShadow({mode:"closed"});
    const controller=new AbortController();
    const choose=()=>pickRegion(root,controller.signal);
    const result=choose();
    const layer=root.querySelector<HTMLElement>(".region")!;
    layer.setPointerCapture=vi.fn();
    const gesture={pointerId:9,target:layer,isTrusted:true,button:0,clientX:250,clientY:120,preventDefault:vi.fn()};
    layer.onpointerdown!(gesture as unknown as PointerEvent);
    const end={...gesture,clientX:100,clientY:24} as unknown as PointerEvent;
    layer.onpointermove!(end);
    expect(layer.querySelector(".region-box")?.textContent).toBe("150 × 96");
    layer.onpointerup!(end);
    await expect(result).resolves.toMatchObject({x:100,y:24,width:150,height:96});
    expect(root.children.length).toBe(0);
    const escape=choose();
    window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));
    await expect(escape).resolves.toBeNull();
    const close=choose();
    controller.abort();
    await expect(close).resolves.toBeNull();
    expect(root.children.length).toBe(0);
  });
});
