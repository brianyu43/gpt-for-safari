import { afterEach, describe, expect, it, vi } from "vitest";
import { handlePanelKey } from "../src/shared/shortcut";
import manifest from "../static/manifest.json";

function press(changes: Partial<KeyboardEvent>) {
  const e = {
    code: "KeyG", altKey: true, isTrusted: true,
    preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...changes,
  };
  const toggle = vi.fn();
  handlePanelKey(e as unknown as KeyboardEvent, toggle);
  return { e, toggle };
}

describe("Option-G", () => {
  it.each(["g", "©", "ㅎ", "Process"])("consumes the shortcut when WebKit produces %s", key => {
    const {e, toggle} = press({ key });
    expect(e.preventDefault).toHaveBeenCalledOnce();
    expect(e.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(toggle).toHaveBeenCalledOnce();
  });
  it("suppresses auto-repeat without toggling repeatedly", () => {
    const {e, toggle} = press({repeat: true});
    expect(e.preventDefault).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
  });
  it("leaves ordinary typing, other combinations and untrusted events alone", () => {
    for (const changes of [{altKey:false}, {metaKey:true}, {ctrlKey:true}, {shiftKey:true},
                            {code:"KeyK"}, {isTrusted:false}]) {
      const {e,toggle} = press(changes);
      expect(e.preventDefault).not.toHaveBeenCalled();
      expect(toggle).not.toHaveBeenCalled();
    }
  });
});

describe("page shortcut listener", () => {
  it("preloads just the shortcut on all HTTP and HTTPS top-level pages", () => {
    expect(manifest.content_scripts).toEqual([{
      matches: ["https://*/*", "http://*/*"],
      js: ["shortcut.js"],
      run_at: "document_start", all_frames: false,
    }]);
    expect(manifest).not.toHaveProperty("host_permissions");
    expect(manifest.web_accessible_resources.find(r => r.resources.includes("panel.html"))?.matches)
      .toEqual(manifest.content_scripts[0].matches);
  });

  afterEach(() => {
    (window as any).__gptStopShortcut?.();
    delete (window as any).__gptStopShortcut;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("handles a first shortcut before the panel loads and binds only once per document", async () => {
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("browser", { runtime: { id: "test", sendMessage } });
    const listener = vi.spyOn(window, "addEventListener");
    await import("../src/content/shortcut");
    // The on-demand content bundle also imports the shortcut module.
    vi.resetModules();
    await import("../src/content/shortcut");
    const handlers = listener.mock.calls.filter(([type]) => type === "keydown");
    expect(handlers).toHaveLength(1);
    const [, onKey, capture] = handlers[0];
    expect(capture).toBe(true);
    const event = {
      code: "KeyG", altKey: true, isTrusted: true,
      preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(),
      get target() { throw new Error("Do not read the editor"); },
    };
    (onKey as EventListener)(event as unknown as Event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls).toEqual([[{ type: "toggle_from_page" }]]);
    expect((window as any).__lumaHandle).toBeUndefined();
  });

  it("does not install a shortcut in private windows", async () => {
    vi.stubGlobal("browser", { extension: { inIncognitoContext: true } });
    await import("../src/content/shortcut");
    expect((window as any).__gptStopShortcut).toBeUndefined();
  });
});
