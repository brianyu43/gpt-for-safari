// Page-attached Orbit sidebar, injected on demand into Safari's isolated world.
// The site never gets a message endpoint or a copy of the conversation.
import { handleDOM, PANEL_HOST_TAG } from "./dom-tools";
import "./shortcut";
import { PageDock, removeDock } from "./dock";
import { pickRegion } from "./region";
import type { Region } from "../shared/region";

declare const browser: any;
const scope = window as any;
scope.__lumaDispose?.();

const gap = 10;
let width = 408;
let overlay = false;
let host: HTMLElement | undefined;
let frame: HTMLIFrameElement | undefined;
let dock: PageDock | undefined;
let shown = width;
let grip: HTMLElement | undefined;
let proof = "";
let bootTimeout: number | undefined;
let captureID: string | undefined;
let restoreTimer: number | undefined;
let picking: AbortController | undefined;
let area: Region | undefined;
let initialSelection: ReturnType<typeof handleDOM>;
let hasLiveSelection = false;
let drag: { x: number; y: number } | undefined;

function clearSelectionAttachment() {
  if (!hasLiveSelection || !proof || captureID || document.hidden) return;
  hasLiveSelection = false;
  if (initialSelection) {
    initialSelection.text = "";
    return;
  }
  try {
    browser.runtime.sendMessage({ type: "selection_cleared", token: proof, documentKey }).catch(() => {});
  } catch { /* The extension was reloaded. */ }
}

function selectionChanged() {
  // Focusing Safari's panel iframe can collapse the outer document selection.
  // Keep its quote while composing. A subsequent click on the page clears it.
  if (!hasLiveSelection || drag || !document.hasFocus() || document.activeElement === host ||
      document.activeElement === frame || !window.getSelection()?.isCollapsed) return;
  clearSelectionAttachment();
}

function startSelection(e: MouseEvent) {
  drag = undefined;
  if (!e.isTrusted || e.button !== 0 || !proof || captureID || e.target === host ||
      (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable],[role="textbox"]'))) return;
  drag = { x: e.clientX, y: e.clientY };
}

function finishSelection(e: MouseEvent) {
  const start = drag;
  drag = undefined;
  if (!e.isTrusted || e.button !== 0 || !proof || captureID || document.hidden || e.target === host) return;
  if (window.getSelection()?.isCollapsed) return clearSelectionAttachment();
  if (!start || (start.x === e.clientX && start.y === e.clientY)) return;
  // Read the range now, before focusing the panel can clear Safari's selection.
  const selection = handleDOM({ op: "capture", kind: "selection" });
  if (!selection.text) return clearSelectionAttachment();
  hasLiveSelection = true;
  if (initialSelection) { initialSelection = selection; return; }
  try {
    browser.runtime.sendMessage({ type: "selection_ready", token: proof, documentKey, selection }).catch(() => {});
  } catch { /* The extension was reloaded. */ }
}

function restorePanel() {
  clearTimeout(restoreTimer);
  picking?.abort();
  picking = undefined;
  area = undefined;
  captureID = undefined;
  host?.style.removeProperty("opacity");
  host?.style.removeProperty("pointer-events");
}
// randomUUID is unavailable on some non-secure HTTP pages.
const documentKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
const observer = new MutationObserver(() => {
  if (host && !host.isConnected) hide();
});

function layout() {
  if (!host || !grip) return;
  const available = Math.max(1, window.innerWidth - 2 * gap);
  // Keep both panes visible. Resizing the window must not overwrite the
  // user's preferred width, or silently switch the tab to overlay mode.
  const max = Math.min(760, overlay ? available : Math.max(1, available - 360, Math.floor(available * 0.54)));
  shown = Math.min(width, max);
  host.style.setProperty("width", shown + "px", "important");
  grip.setAttribute("aria-valuenow", String(shown));
  grip.setAttribute("aria-valuemin", String(Math.min(310, max)));
  grip.setAttribute("aria-valuemax", String(max));
  if (overlay) {
    dock?.close();
    dock = undefined;
    return;
  }
  dock ??= new PageDock(host);
  dock.resize(shown + 2 * gap);
}

function resize(value: number) {
  width = Math.round(Math.min(760, Math.max(310, value)));
  layout();
}

function saveWidth() {
  browser.storage.local.set({ panelWidth: width }).catch(() => {});
}

function hide() {
  restorePanel();
  initialSelection = drag = undefined;
  hasLiveSelection = false;
  document.removeEventListener("selectionchange", selectionChanged);
  window.removeEventListener("mousedown", startSelection, true);
  window.removeEventListener("mouseup", finishSelection, true);
  observer.disconnect();
  clearTimeout(bootTimeout);
  window.removeEventListener("resize", layout);
  host?.remove();
  dock?.close();
  dock = undefined;
  host = frame = grip = undefined;
  proof = "";
}

// Safari can discard an extension's isolated world on update while leaving
// its DOM in a live tab. Only reclaim our top-level shell and its dock rule.
function removeOldPanels() {
  for (const old of document.documentElement.querySelectorAll<HTMLElement>(":scope > " + PANEL_HOST_TAG)) {
    if (old === host || old.style.position !== "fixed" || old.style.zIndex !== "2147483646" ||
        old.style.contain !== "layout style" || !old.style.width.endsWith("px")) continue;
    const margin = parseFloat(old.style.width) + 2 * gap;
    const previousRule = `html {margin-right:${margin}px!important;width:auto!important}`;
    for (const rule of document.querySelectorAll("head > style, html > style")) {
      if (rule.textContent === previousRule && (rule.hasAttribute("data-gpt-for-safari") || !rule.attributes.length)) {
        rule.remove();
      }
    }
    removeDock(old);
    old.remove();
  }
}

function dismiss() {
  if (!host) return;
  const token = proof;
  hide();
  // Removing the iframe also disconnects its port. Notify the background
  // promptly to cancel a pending turn even if disconnection is delayed.
  try { browser.runtime.sendMessage({ type: "panel_closed", token }).catch(() => {}); }
  catch { /* The extension was reloaded. The local close is already complete. */ }
}

function show(token: string, initialWidth: number, initialOverlay: boolean) {
  hide();
  removeOldPanels();
  initialSelection = handleDOM({ op: "capture", kind: "selection" });
  hasLiveSelection = !!initialSelection.text;
  proof = token;
  overlay = initialOverlay;
  host = document.createElement(PANEL_HOST_TAG);
  host.style.cssText = `all:initial!important;position:fixed!important;top:${gap}px!important;right:${gap}px!important;bottom:${gap}px!important;z-index:2147483646!important;display:block!important;contain:layout style!important;color-scheme:light dark!important;`;
  const root = host.attachShadow({ mode: "closed" });
  const sheet = document.createElement("style");
  sheet.textContent = `
    .wrap{position:absolute;inset:0;display:flex;overflow:hidden;isolation:isolate;
      border-radius:20px;background:#fbfbfb;box-shadow:0 0 0 .5px #0002,0 12px 44px #0002}
    iframe{border:0;width:100%;height:100%;display:block;border-radius:inherit;color-scheme:light dark}
    .close{position:absolute;top:12px;right:10px;width:32px;height:32px;padding:0;border:0;border-radius:50%;
      background:transparent;color:#0f0f0f;cursor:pointer;display:grid;place-items:center}
    .close::before,.close::after{content:"";position:absolute;width:14px;height:1.6px;border-radius:2px;
      background:currentColor;transform:rotate(45deg)}
    .close::after{transform:rotate(-45deg)}
    .close:hover{background:#ebebeb}
    .close:focus-visible{outline:2px solid currentColor;outline-offset:2px}
    @media(max-height:500px){.close{top:4px}}
    @media(prefers-color-scheme:dark){.close{color:#f5f5f5}.close:hover{background:#383838}}
    .grip{position:absolute;top:18px;bottom:18px;left:-8px;width:16px;cursor:col-resize;touch-action:none}
    .grip::after{content:"";position:absolute;top:calc(50% - 24px);left:6px;border-radius:4px;width:4px;height:48px;background:#8886}
    .grip:hover::after,.grip:focus-visible::after{background:#171717}
    .wrap:has(~ .region),.grip:has(~ .region){opacity:0;pointer-events:none}
    .region{position:absolute;right:-${gap}px;top:-${gap}px;width:100vw;height:100vh;overflow:hidden;
      background:#0003;cursor:crosshair;user-select:none;-webkit-user-select:none;touch-action:none;outline:0;
      font:500 14px/1.45 -apple-system,system-ui,sans-serif;color:white}
    .region-bar{position:absolute;left:50%;top:18px;transform:translateX(-50%);white-space:nowrap;
      background:#171717f5;border-radius:24px;padding:6px 6px 6px 16px;box-shadow:0 4px 18px #0003}
    .region-bar button{cursor:pointer;background:#fff2;border:none;border-radius:18px;color:inherit;
      margin-left:12px;padding:6px 11px;font:inherit;font-size:12px}
    .region-bar button:hover{background:#fff4}
    .region.dragging{background:transparent}
    .region-box{display:none;position:absolute;outline:1.5px solid white;
      box-shadow:0 0 0 200vmax #0006,inset 0 0 0 1px #0005;pointer-events:none}
    .dragging .region-box{display:block}
    .region-box span{position:absolute;left:0;white-space:nowrap;background:#171717e8;padding:3px 8px;
      border-radius:6px;font:12px/1.5 ui-monospace,monospace}
    @media(prefers-color-scheme:dark){.wrap{background:#171717;box-shadow:0 0 0 .5px #fff3,0 14px 44px #0006}
      .grip:hover::after,.grip:focus-visible::after{background:#eee}}
    @media(prefers-reduced-motion:no-preference){.wrap{animation:appear .16s ease-out}}
    @keyframes appear{from{opacity:0;transform:translateX(8px)}}`;
  const wrap = document.createElement("div");
  wrap.className = "wrap";
  frame = document.createElement("iframe");
  frame.title = "GPT for Safari";
  frame.referrerPolicy = "no-referrer";
  frame.src = browser.runtime.getURL("panel.html") + "#" + token;
  // The close control belongs to the local shell, independent of the iframe,
  // network, and background port. It remains available during connection loss.
  const close = document.createElement("button");
  close.type = "button";
  close.className = "close";
  close.setAttribute("aria-label", "패널 닫기");
  close.title = "패널 닫기 (⌥G)";
  close.onclick = dismiss;
  wrap.append(frame, close);
  const handle = grip = document.createElement("div");
  handle.className = "grip";
  handle.title = "드래그하거나 방향키로 너비 조절";
  handle.tabIndex = 0;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", "대화창 너비");
  handle.setAttribute("aria-valuemin", "310");
  handle.setAttribute("aria-valuemax", "760");
  let start = 0;
  handle.onpointerdown = event => {
    if (!event.isTrusted || event.button !== 0) return;
    start = shown + event.clientX;
    handle.setPointerCapture(event.pointerId);
    if (frame) frame.style.pointerEvents = "none";
  };
  handle.onpointermove = event => {
    if (handle.hasPointerCapture(event.pointerId)) resize(start - event.clientX);
  };
  handle.onlostpointercapture = () => {
    if (frame) frame.style.pointerEvents = "";
    saveWidth();
  };
  handle.onkeydown = event => {
    if (!["ArrowLeft", "ArrowRight", "Enter"].includes(event.key)) return;
    event.preventDefault();
    resize(event.key === "Enter" ? 408 : shown + (event.key === "ArrowLeft" ? 24 : -24));
    saveWidth();
  };
  root.append(sheet, wrap, handle);
  document.documentElement.append(host);
  resize(initialWidth || width);
  observer.observe(document.documentElement, { childList: true });
  window.addEventListener("resize", layout);
  window.addEventListener("mousedown", startSelection, true);
  window.addEventListener("mouseup", finishSelection, true);
  document.addEventListener("selectionchange", selectionChanged);
  bootTimeout = window.setTimeout(() => {
    if (proof !== token) return;
    hide();
    browser.runtime.sendMessage({ type: "frame_failed", token }).catch(() => {});
  }, 9000);
}

scope.__lumaDispose = hide;
scope.__lumaHandle = async (message: any) => {
  try {
    if (!browser.runtime?.id) return { missing: true };
    if (message.url && message.url !== location.href) throw new Error("페이지 주소가 변경되었습니다.");
    if (message.kind === "state") return { result: { documentKey, open: !!host, dockVersion: 4 } };
    if (message.kind === "show") {
      if (message.documentKey !== documentKey) throw new Error("문서가 변경되었습니다.");
      show(message.token, message.width, message.overlay);
    } else if (message.kind === "hide") {
      if (message.documentKey === documentKey) hide();
    } else if (message.kind === "verify") {
      if (!proof || message.token !== proof || !frame?.isConnected) throw new Error("패널이 닫혔습니다.");
      clearTimeout(bootTimeout);
      if (initialSelection && message.opening) {
        const selection = initialSelection;
        initialSelection = undefined;
        const page = handleDOM({ op: "capture", kind: "page" });
        return { result: { documentKey, overlay, page, selection } };
      }
      // If the tab lost focus during startup, later drags still go to the
      // verified panel instead of being stored as an opening selection.
      initialSelection = undefined;
      return { result: { documentKey, overlay } };
    } else if (message.kind === "begin_capture" || message.kind === "end_capture") {
      if (!host || !proof || proof !== message.token || message.documentKey !== documentKey || !message.id)
        throw new Error("현재 패널을 다시 열어 주세요.");
      if (message.kind === "end_capture") {
        if (captureID !== message.id) return { result: false };
        const valid = !document.hidden && (!area || (innerWidth === area.viewportWidth && innerHeight === area.viewportHeight));
        restorePanel();
        return { result: valid };
      } else {
        if (captureID || document.hidden) throw new Error("현재 탭에서 다시 캡처해 주세요.");
        captureID = message.id;
        if (message.partial) {
          const root = frame?.getRootNode();
          if (!(root instanceof ShadowRoot)) throw new Error("패널을 다시 열어 주세요.");
          picking = new AbortController();
          const region = await pickRegion(root, picking.signal);
          if (captureID !== message.id || !region) return { result: null };
          area = region;
        }
        // Preserve the document's layout and the live iframe while excluding the chat.
        host.style.setProperty("opacity", "0", "important");
        host.style.setProperty("pointer-events", "none", "important");
        restoreTimer = window.setTimeout(restorePanel, 4000);
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        if (captureID !== message.id || document.hidden || (area && (innerWidth !== area.viewportWidth ||
            innerHeight !== area.viewportHeight))) throw new Error("캡처가 취소되었습니다.");
        const docId = handleDOM({ op: "snapshot_id" });
        return { result: area ? { docId, area } : docId };
      }
    } else if (message.kind === "overlay") {
      if (proof !== message.token || !host) throw new Error("패널이 닫혔습니다.");
      overlay = !!message.enabled;
      layout();
    } else if (message.kind === "dom") {
      return { result: await handleDOM(message.request) };
    } else throw new Error("지원하지 않는 요청입니다.");
    return { result: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "페이지를 확인할 수 없습니다." };
  }
};
window.addEventListener("pagehide", hide);
