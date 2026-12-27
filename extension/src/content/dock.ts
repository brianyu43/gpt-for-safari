// Reserve space in the original document. Never reparent the site or its frames:
// doing so would reset media, form state and scroll positions.
const owner = "data-gpt-for-safari-dock";
const marker = "--gpt-for-safari-dock";

export function removeDock(host: HTMLElement) {
  const id = host.getAttribute(owner);
  if (!id || !/^[a-f0-9]{32}$/.test(id)) return;
  host.removeAttribute(owner);
  const attr = "data-gpt-fit-" + id;
  for (const node of document.querySelectorAll("[" + attr + "]")) node.removeAttribute(attr);
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => {
    const first = sheet.cssRules[0];
    return !(first instanceof CSSStyleRule && first.style.getPropertyValue(marker).trim() === id);
  });
}

export class PageDock {
  private sheet = new CSSStyleSheet();
  private id = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")).join("");
  private attr: string;
  private inset = 0;
  private next = 0;
  private candidates = new Set<HTMLElement>();
  private rules = new Map<HTMLElement, string>();
  private observer = new MutationObserver(records => {
    const additions = new Set<HTMLElement>();
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement) || !node.isConnected || node === this.host) continue;
        additions.add(node);
        for (const child of node.querySelectorAll<HTMLElement>("*")) {
          if (child instanceof HTMLElement) additions.add(child);
        }
      }
    }
    let dirty = false;
    if (records.some(r => r.removedNodes.length)) for (const element of this.candidates) {
      if (element.isConnected) continue;
      this.candidates.delete(element);
      if (this.rules.delete(element)) {
        element.removeAttribute(this.attr);
        dirty = true;
      }
    }
    if ((additions.size && this.fit(additions)) || dirty) this.publish();
  });

  constructor(private host: HTMLElement) {
    this.attr = "data-gpt-fit-" + this.id;
    host.setAttribute(owner, this.id);
    // Constructed styles also work when a site's CSP blocks inline <style>.
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.sheet];
    this.observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  private base() {
    return `html:root{${marker}:${this.id};margin-right:${this.inset}px!important;width:auto!important;min-width:0!important}`;
  }

  private publish() {
    this.sheet.replaceSync(this.base() + Array.from(this.rules.values()).join(""));
  }

  private fit(elements: Iterable<Element>) {
    const viewport = document.documentElement.clientWidth || window.innerWidth;
    const page = Math.max(1, viewport - this.inset);
    const changes = new Map<HTMLElement, string>();
    // Batch measurements before writes. Most sites already reflow with the
    // root margin. Only correct elements that still use the full viewport.
    for (const el of elements) {
      if (!(el instanceof HTMLElement) || !el.isConnected || el === this.host || el === document.documentElement) continue;
      const css = getComputedStyle(el);
      const fixed = css.position === "fixed" || (css.position === "absolute" &&
        (el === document.body || (el.offsetParent === document.body && getComputedStyle(document.body).position === "static")));
      const naturalWidth = el.offsetWidth;
      // A wider sidebar may reach elements which fit at their original size.
      if (fixed || naturalWidth >= Math.min(page, 310)) this.candidates.add(el);
      if (!fixed && naturalWidth <= page) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.right <= page || r.left >= viewport || r.right <= 0) continue;
      if (!fixed) {
        if (r.width <= page || /^(IMG|VIDEO|CANVAS|SVG|INPUT|TEXTAREA)$/.test(el.tagName)) continue;
        changes.set(el, `box-sizing:border-box!important;min-width:0!important;max-width:min(100%,${page}px)!important;`);
        continue;
      }
      const right = Math.max(0, viewport - r.right);
      const left = Math.max(0, r.left);
      const centered = Math.abs(left - right) < 2 && left > viewport * 0.12;
      // Fixed bars with inset:0, floating controls on the right and centered
      // dialogs use the browser viewport, even after the text has reflowed.
      let x = left;
      if (centered) x = Math.max(0, (page - r.width) / 2);
      else if (left > right && r.width + right <= page) x = page - right - r.width;
      else if (left >= page) x = Math.max(0, page - r.width);
      const width = Math.max(1, Math.min(r.width, page - x));
      const offset = x - left + (parseFloat(css.left) || 0);
      const position = centered && css.transform !== "none" ? "left:" + page / 2 + "px" : "left:" + offset + "px";
      changes.set(el, `${position}!important;right:auto!important;box-sizing:border-box!important;min-width:0!important;width:${width}px!important;max-width:${width}px!important;`);
    }
    for (const [el, declarations] of changes) {
      const value = String(++this.next);
      el.setAttribute(this.attr, value);
      this.rules.set(el, `html:root [${this.attr}="${value}"]{${declarations}}`);
    }
    return changes.size > 0;
  }

  resize(inset: number) {
    const first = !this.inset;
    this.inset = inset;
    for (const el of this.rules.keys()) el.removeAttribute(this.attr);
    this.rules.clear();
    this.sheet.replaceSync(this.base());
    if (this.fit(first ? document.querySelectorAll("body, body *") : this.candidates)) this.publish();
  }

  close() {
    this.observer.disconnect();
    removeDock(this.host);
    this.candidates.clear();
    this.rules.clear();
  }
}
