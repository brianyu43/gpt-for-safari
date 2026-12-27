import { regionBetween, type Region } from "../shared/region";

// Only a rectangle leaves this closed shadow tree. Image pixels never enter
// the document. Keep the page docked so the target doesn't move during capture.
export function pickRegion(root: ShadowRoot, signal: AbortSignal): Promise<Region | null> {
  const layer = document.createElement("div");
  layer.className = "region";
  layer.tabIndex = -1;
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-label", "부분 캡처");
  const bar = document.createElement("div");
  bar.className = "region-bar";
  const tip = document.createElement("span");
  tip.textContent = "캡처할 영역을 드래그하세요";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "취소  Esc";
  bar.append(tip, cancel);
  const box = document.createElement("div");
  box.className = "region-box";
  const size = document.createElement("span");
  box.append(size);
  layer.append(bar, box);
  root.append(layer);
  const vw = innerWidth, vh = innerHeight;
  const previous = root.activeElement;
  layer.focus({ preventScroll: true });
  return new Promise(resolve => {
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    const timeout = window.setTimeout(abort, 60000);
    let start: PointerEvent | undefined;
    function finish(region: Region | null) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      events.abort();
      layer.remove();
      if (previous instanceof HTMLElement && previous.isConnected && !document.hidden)
        previous.focus({ preventScroll: true });
      resolve(region);
    }
    function abort() { finish(null); }
    signal.addEventListener("abort", abort, { once: true });
    cancel.onclick = abort;
    for (const name of ["blur", "resize", "pagehide"]) window.addEventListener(name, abort, options);
    document.addEventListener("visibilitychange", abort, options);
    window.addEventListener("scroll", abort, options);
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        abort();
      }
    }, options);
    layer.oncontextmenu = e => { e.preventDefault(); abort(); };
    layer.onwheel = e => e.preventDefault();
    layer.onpointercancel = abort;
    layer.onpointerdown = e => {
      if (!e.isTrusted || e.button !== 0 || start || bar.contains(e.target as Node)) return;
      e.preventDefault();
      start = e;
      layer.setPointerCapture(e.pointerId);
      bar.hidden = true;
    };
    const rect = (e: PointerEvent) => regionBetween(start!.clientX, start!.clientY, e.clientX, e.clientY, vw, vh);
    layer.onpointermove = e => {
      if (!e.isTrusted || start?.pointerId !== e.pointerId) return;
      const r = rect(e);
      layer.classList.toggle("dragging", !!r);
      if (!r) return;
      Object.assign(box.style, { left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" });
      size.textContent = Math.round(r.width) + " × " + Math.round(r.height);
      size.style.top = r.y > 34 ? "-30px" : "4px";
    };
    layer.onpointerup = e => {
      if (!e.isTrusted || !start || start.pointerId !== e.pointerId) return;
      e.preventDefault();
      const r = rect(e);
      if (r) return finish(r);
      start = undefined;
      layer.classList.remove("dragging");
      tip.textContent = "조금 더 넓게 드래그하세요";
      bar.hidden = false;
    };
  });
}
