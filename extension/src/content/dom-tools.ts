// Orbit's document-scoped element references, reduced to two actionable
// elements. Runs only in the content script's isolated world, in the top frame.
import { allowedLink, sensitive, type Action } from "../background/policy";

export const PANEL_HOST_TAG = "luma-chat-panel";
export const INDICATOR_ID = "__luma_indicator__";
const MAX_TEXT = 16_000;
const MAX_NODES = 12_000;
const MAX_CONTROLS = 160;
const MAX_AGE_MS = 90_000;
const changed = () => new Error("페이지 또는 대상이 바뀌었습니다. 페이지를 다시 첨부하세요.");

function opaqueId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}

let docId = opaqueId();
let pageURL = location.href;
let counter = 0;
const elementRefs = new WeakMap<Element, string>();
function refFor(el: Element): string {
  let ref = elementRefs.get(el);
  if (!ref) {
    ref = (el instanceof HTMLAnchorElement ? "l" : "f") + (++counter);
    elementRefs.set(el, ref);
  }
  return ref;
}

const OMIT = [
  "script", "style", "noscript", "template", "head", "svg", "iframe", "object", "embed", "canvas", "video", "audio",
  "select", "option", "button", "datalist", "output", "meter", "progress", "[inert]", "[hidden]", '[aria-hidden="true" i]',
  '[role="textbox" i]', '[role="combobox" i]', '[role="searchbox" i]', '[role="spinbutton" i]', "[contenteditable]",
  PANEL_HOST_TAG, "#" + INDICATOR_ID,
].join(",");
const BLOCK = /^(P|DIV|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|NAV|UL|OL|LI|TABLE|TR|H[1-6]|PRE|BLOCKQUOTE|FIGURE|DL|DT|DD|FORM|FIELDSET|DETAILS|SUMMARY|BR)$/;
type Field = HTMLInputElement | HTMLTextAreaElement;
const field = (el: Element): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

/** Called top-down so an invisible ancestor also excludes all of its children. */
function visible(el: Element): boolean {
  if (el.matches(OMIT)) return false;
  const s = getComputedStyle(el);
  if (s.display === "none" || s.visibility === "hidden" || s.visibility === "collapse" ||
      s.opacity === "0" || s.contentVisibility === "hidden" || s.clipPath === "inset(50%)" ||
      s.color === "transparent" || s.color === "rgba(0, 0, 0, 0)" || s.fontSize === "0px") return false;
  if (s.display === "contents") return true;
  if (typeof el.checkVisibility === "function" && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 1 && rect.height <= 1) return false;
  if (rect.right < 0 || rect.bottom + window.scrollY < 0) return false;
  return true;
}

function exposed(el: Element) {
  if (!el.isConnected || !document.body?.contains(el)) return false;
  for (let p: Element | null = el; p; p = p.parentElement) {
    if (!visible(p)) return false;
  }
  return true;
}

function plain(raw: string): string {
  // URLs in visible text may themselves contain query parameters or credentials.
  return raw.replace(/[\u200b\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/https?:\/\/[^\s<>"']+/gi, token => {
      try { const u = new URL(token); return u.origin + (u.pathname === "/" ? "" : u.pathname); }
      catch { return "[주소 생략]"; }
    }).replace(/\s+/g, " ");
}

// Using textContent on a parent would silently include hidden descendants,
// editor drafts, and values in nested textareas. Read visible text nodes only.
function labelText(root: Element): string {
  if (!exposed(root)) return "";
  let value = "", count = 0;
  const visit = (node: Node) => {
    if (++count > 80 || value.length > 160) return;
    if (node instanceof Text) { value += node.data.slice(0, 161); return; }
    if (!(node instanceof Element) || field(node) || !visible(node)) return;
    for (const c of node.childNodes) {
      visit(c);
      if (count > 80 || value.length > 160) break;
    }
  };
  visit(root);
  return count > 80 || value.length > 160 ? "" : plain(value).trim();
}

interface Target {
  label: string;
  href?: string;
  signature: string;
  form: HTMLFormElement | null;
}

function describe(el: Element): Target | null {
  if (el.matches('[aria-disabled="true" i], :disabled, [onclick], [onchange], [oninput]')) return null;
  if (el instanceof HTMLAnchorElement) {
    if (!el.hasAttribute("href") || el.matches("[download], [ping], [role]:not([role=link])")) return null;
    const label = labelText(el);
    const href = el.href;
    if (!allowedLink(href, label)) return null;
    return { label, href, signature: href, form: null };
  }
  if (!field(el) || el.readOnly || el.value || el.hasAttribute("role") ||
      (el instanceof HTMLInputElement && el.type !== "text" && el.type !== "search")) return null;
  const autocomplete = el.getAttribute("autocomplete")?.trim().toLowerCase();
  if (autocomplete && !["off", "on"].includes(autocomplete)) return null;
  if (el.inputMode && !["text", "search"].includes(el.inputMode)) return null;
  if (getComputedStyle(el).getPropertyValue("-webkit-text-security").match(/disc|circle|square/)) return null;
  const form = el.form;
  if (form?.querySelector('input[type=password i], [autocomplete*="cc-" i], [autocomplete*="one-time-code" i]')) return null;
  const label = (el.labels?.[0] && labelText(el.labels[0])) || plain(el.getAttribute("aria-label") || el.placeholder).trim();
  if (!label || label.length > 160) return null;
  const hints = [label, el.id, el.name, el.placeholder, el.title, el.getAttribute("aria-label"), el.type,
    el.maxLength, form?.getAttribute("action"), form?.getAttribute("id"), form?.getAttribute("name"),
    form?.getAttribute("method"), form?.getAttribute("target")];
  if (sensitive(hints.join(" "))) return null;
  return { label, signature: JSON.stringify(hints), form };
}

interface CapturedTarget extends Target {
  element: WeakRef<Element>;
}
const targets = new Map<string, CapturedTarget>();
const markers = (ref: string, label: string) => `[${ref[0] === "l" ? "링크" : "입력"} ${ref}] ${label}`;

/** Range-aware traversal lets a selection span inline markup without ever
 * using the browser's input selection, or reading hidden text inside a range. */
function capture(kind: "page" | "selection") {
  let range: Range | undefined;
  const empty = { docId, text: "", truncated: false };
  if (kind === "selection") {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount !== 1 ||
        document.activeElement?.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return empty;
    range = sel.getRangeAt(0);
    if (!document.body?.contains(range.commonAncestorContainer)) return empty;
  } else {
    targets.clear();
  }
  if (!document.body || document.designMode === "on" || !visible(document.documentElement)) return empty;
  let text = "", truncated = false, count = 0;
  const deadline = performance.now() + 1000;
  const add = (part: string) => {
    const left = MAX_TEXT - text.length;
    if (part.length > left) {
      truncated = true;
      // Preserve complete surrogate pairs.
      text += part.slice(0, left).replace(/[\ud800-\udbff]$/, "");
    } else {
      text += part;
    }
  };
  const newline = () => { if (text && !text.endsWith("\n")) add("\n"); };
  function visit(node: Node, depth: number) {
    if (++count > MAX_NODES || depth > 128 || performance.now() > deadline) { truncated = true; return; }
    if (range && !range.intersectsNode(node)) return;
    if (node instanceof Text) {
      const begin = node === range?.startContainer ? range.startOffset : 0;
      const end = node === range?.endContainer ? range.endOffset : node.length;
      const data = node.data.slice(begin, Math.min(end, begin + MAX_TEXT + 1));
      add(plain(data));
      if (end - begin > data.length) truncated = true;
      return;
    }
    if (!(node instanceof Element) || !visible(node)) return;
    if (!range && targets.size < MAX_CONTROLS && (field(node) || node instanceof HTMLAnchorElement)) {
      const info = describe(node);
      if (info) {
        const ref = refFor(node);
        const marker = markers(ref, info.label);
        newline();
        if (text.length + marker.length > MAX_TEXT) { truncated = true; return; }
        targets.set(ref, { ...info, element: new WeakRef(node) });
        add(marker);
        newline();
        return;
      }
    }
    if (field(node)) return;
    const block = BLOCK.test(node.tagName);
    if (block) newline();
    if (node.tagName === "TD" || node.tagName === "TH") add(" | ");
    if (/^H[1-6]$/.test(node.tagName) && !range) add("#".repeat(Number(node.tagName[1])) + " ");
    for (const c of node.childNodes) {
      visit(c, depth + 1);
      if (truncated) break;
    }
    if (block) newline();
  }
  visit(document.body, 0);
  return { docId, text: text.replace(/ *\n */g, "\n").trim(), truncated };
}

interface Proposal {
  target: CapturedTarget;
  command: Action;
  ticket: string;
  expires: number;
}
let pending: Proposal | undefined;
function invalidate() {
  pending = undefined;
  targets.clear();
  docId = opaqueId();
  pageURL = location.href;
}
window.addEventListener("pagehide", invalidate);
window.addEventListener("popstate", invalidate);
window.addEventListener("hashchange", invalidate);

function checkedTarget(target: CapturedTarget, command: Action): Element {
  const el = target.element.deref();
  if (!el || !exposed(el) || targets.get(command.ref) !== target) throw changed();
  const now = describe(el);
  if (!now || now.signature !== target.signature || now.form !== target.form || now.label !== target.label) throw changed();
  if (command.name === "fill_draft") {
    if (!field(el) || (el instanceof HTMLInputElement && /[\r\n]/.test(command.text)) ||
        (el.maxLength >= 0 && command.text.length > el.maxLength)) throw changed();
  } else if (command.name !== "open_link" || !(el instanceof HTMLAnchorElement)) throw changed();
  return el;
}

function prepare(command: Action, excerpt: string) {
  const target = targets.get(command.ref);
  if (!target || !excerpt.split("\n").includes(markers(command.ref, target.label))) throw changed();
  checkedTarget(target, command);
  // Ambiguous field labels cannot tell the user which field will change.
  if (command.name === "fill_draft") {
    for (const other of targets.values()) {
      if (other !== target && !other.href && other.label === target.label) throw changed();
    }
  }
  const ticket = opaqueId();
  pending = { target, command: { ...command }, ticket, expires: performance.now() + MAX_AGE_MS };
  window.setTimeout(() => { if (pending?.ticket === ticket) pending = undefined; }, MAX_AGE_MS);
  return { ticket, label: target.label, href: target.href };
}

function perform(ticket: string) {
  if (!pending || pending.ticket !== ticket) throw changed();
  const { target, command, expires } = pending;
  pending = undefined; // consume before accessing the DOM, even on failure
  if (performance.now() > expires) throw changed();
  const el = checkedTarget(target, command);
  if (command.name === "open_link") return { href: target.href };
  // Never click, focus, submit or simulate keypresses. A form control remains
  // editable by its owner, who must decide when to send the draft.
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (!setter) throw changed();
  setter.call(el, command.text);
  return true;
}

/** The isolated content handler accepts only messages from the extension.
 * Never expose these operations through page events or window.postMessage. */
export function handleDOM(request: any): any {
  if (location.href !== pageURL) invalidate();
  if (request?.op === "snapshot_id") return docId;
  if (request?.op === "capture" && (request.kind === "page" || request.kind === "selection")) return capture(request.kind);
  if (request?.docId !== docId) throw changed();
  switch (request.op) {
    case "validate": return true;
    case "prepare": return prepare(request.command, request.excerpt);
    case "perform": return perform(request.ticket);
    case "discard":
      if (pending?.ticket === request.ticket) pending = undefined;
      return true;
    case "scroll": {
      const dir = request.direction;
      const opts = { behavior: "instant" as ScrollBehavior };
      if (dir === "top" || dir === "bottom") window.scrollTo({ ...opts, top: dir === "top" ? 0 : document.documentElement.scrollHeight });
      else if (dir === "up" || dir === "down") window.scrollBy({ ...opts, top: window.innerHeight * (dir === "up" ? -0.8 : 0.8) });
      else throw changed();
      return true;
    }
    default: throw changed();
  }
}
