// Executed as the body of WKWebView.callAsyncJavaScript with a phase argument.
const suite = window.__harness;
const check = (condition, label) => {
  if (!condition) throw new Error(phase + " — " + label);
};
const send = async message => {
  const reply = await window.__lumaHandle(message);
  check(reply.result !== undefined, reply.error || "Missing result");
  return reply.result;
};
const deny = async message => {
  const reply = await window.__lumaHandle(message);
  check(!!reply.error && reply.result === undefined, "Should refuse " + (message.request?.op ?? message.kind));
};
const host = () => document.querySelector("luma-chat-panel");
const margin = () => getComputedStyle(document.documentElement).marginRight;
const checkSplit = () => {
  const right = host().getBoundingClientRect().left - 10;
  const bounds = selector => document.querySelector(selector).getBoundingClientRect();
  for (const selector of ["main", "header", ".viewport"]) {
    check(Math.abs(bounds(selector).right - right) < 1, selector + " did not reflow to " + right + " (got " + bounds(selector).right + ")");
  }
  check(Math.abs(bounds(".floating").right - (right - 14)) < 1, "Fixed button overlapped the chat");
  check(bounds(".floating").width === 64 && bounds("main").width > 210, "One pane was obscured");
};
const dom = request => ({ kind: "dom", url: location.href, request });
const key = () => suite.documentKey;
const token = "private-test-nonce";

if (phase === "open") {
  check(typeof window.__lumaHandle === "function", "Production handler not installed");
  check(innerWidth === 1200 && margin() === "19px", "Unexpected layout before panel");
  // Always-visible macOS scrollbars can make the layout viewport narrower
  // than innerWidth. Compare restored elements to their actual starting bounds.
  suite.initialRight = document.querySelector(".floating").getBoundingClientRect().right;
  suite.initialWidth = document.querySelector(".viewport").getBoundingClientRect().width;
  check(suite.initialRight === document.documentElement.clientWidth - 14, "Unexpected fixed button baseline");
  suite.markup = document.documentElement.outerHTML;
  const state = await send({ kind: "state" });
  suite.documentKey = state.documentKey;
  check(key() && !state.open, "Page should start with no panel");
  // A previous Safari build can leave an inert host and an unlabelled
  // style in the same document even after its scripts have gone away.
  const orphan = document.createElement("luma-chat-panel");
  orphan.style.cssText = "position:fixed!important;z-index:2147483646!important;contain:layout style!important;width:421px!important;";
  document.documentElement.append(orphan);
  const oldDock = document.createElement("style");
  oldDock.textContent = "html {margin-right:441px!important;width:auto!important}";
  document.head.append(oldDock);
  await deny({ kind: "show", documentKey: "stale", token });
  const preselected = document.createRange();
  preselected.selectNodeContents(document.getElementById("passage"));
  getSelection().addRange(preselected);
  await send({ kind: "show", documentKey: key(), token, width: 408, overlay: false });
  getSelection().removeAllRanges();
  check(!orphan.isConnected && !oldDock.isConnected, "Stale panel from previous version");
  check(host()?.getBoundingClientRect().width === 408 && margin() === "428px", "Docked width");
  checkSplit();
  const frame = suite.root.querySelector("iframe");
  check(frame.src === "about:blank#" + token && frame.referrerPolicy === "no-referrer", "Frame handshake");
  await deny({ kind: "verify", token: "unrelated", opening: true });
  const initial = await send({ kind: "verify", token, opening: true });
  check(initial.documentKey === key() && initial.page.text.includes("여행 계획") &&
    !/비공개|private|token=/.test(initial.page.text), "Only visible text on open");
  check(initial.selection.text === "가격 비교 결과" && initial.selection.docId === initial.page.docId,
    "Selection before opening was lost");
  check(!(await send({ kind: "verify", token, opening: true })).page, "Do not restage removed excerpts");
  const separator = suite.root.querySelector('[role="separator"]');
  separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
  check(host().getBoundingClientRect().width === 432 && margin() === "452px", "Sidebar resize");
  checkSplit();
  check(suite.store.panelWidth === 432, "Resize remembered");
  check(getComputedStyle(document.querySelector("header")).position === "fixed", "Page header changed");
  await deny({ kind: "overlay", token: "wrong", enabled: true });
  await send({ kind: "overlay", token, enabled: true });
  check(margin() === "19px", "Overlay failed to restore the site layout");
  check(document.querySelector(".floating").getBoundingClientRect().right === suite.initialRight, "Overlay kept a shifted fixed button");
  await send({ kind: "overlay", token, enabled: false });
  check(margin() === "452px", "Panel did not redock");
  checkSplit();
  const late = document.createElement("div");
  late.className = "floating";
  document.body.append(late);
  await Promise.resolve();
  check(late.getBoundingClientRect().right === document.documentElement.clientWidth - 452 - 14, "Late fixed element overlapped panel");
  late.remove();
  return "✓ Dock, closed frame handshake, keyboard resize and overlay";
}
if (phase === "narrow" || phase === "restore") {
  // The WebKit process receives view-size changes asynchronously.
  const narrow = phase === "narrow";
  for (let i = 0; i < 40 && innerWidth !== (narrow ? 540 : 1200); i++) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  check(innerWidth === (narrow ? 540 : 1200), "Wrong viewport width " + innerWidth);
  window.dispatchEvent(new Event("resize"));
  check(margin() === (narrow ? "300px" : "452px"), "Narrow layout changes");
  checkSplit();
  check(suite.store.panelWidth === 432, "Automatic fit lost the preferred width");
  check(host().getBoundingClientRect().right <= innerWidth, "Panel overflow");
  return narrow ? "✓ Both panes visible at 540px" : "✓ Wide layout restored";
}
if (phase === "actions") {
  const paragraph = document.getElementById("passage");
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  const snippet = await send(dom({ op: "capture", kind: "selection" }));
  check(snippet.text === "가격 비교 결과", "Korean range extraction " + snippet.text);
  selection.removeAllRanges();
  const { docId, text: excerpt, truncated } = await send(dom({ op: "capture", kind: "page" }));
  check(docId === snippet.docId && !truncated && excerpt.includes("여행 계획"), "Page capture");
  check(!/비공개|private|token=/.test(excerpt), "Hidden text or form or query leak");
  const field = document.querySelector("#draft");
  const ref = excerpt.match(/\[입력 (f\d+)\] 비교 메모/)?.[1];
  const link = excerpt.match(/\[링크 (l\d+)\] 안내 문서/)?.[1];
  check(ref && link && !/\[링크 l\d+\] 삭제하기/.test(excerpt), "Wrong action inventory " + excerpt);
  const command = { name: "fill_draft", ref, text: "서울과 부산 비교" };
  const prepare = (c = command) => send(dom({ op: "prepare", docId, command: c, excerpt }));
  const perform = ticket => dom({ op: "perform", docId, ticket });
  const rejected = await prepare();
  check(field.value === "" && rejected.label === "비교 메모", "Proposal changed the form");
  await send(dom({ op: "discard", docId, ticket: rejected.ticket }));
  await deny(perform(rejected.ticket));
  const stale = await prepare();
  field.readOnly = true;
  await deny(perform(stale.ticket));
  field.readOnly = false;
  check(field.value === "", "Rejected approval wrote a field");
  const approved = await prepare();
  check(await send(perform(approved.ticket)) === true, "Approved write failed");
  await deny(perform(approved.ticket));
  check(field.value === command.text && suite.submitted === 0, "Draft was not retained or was submitted");
  const open = { name: "open_link", ref: link };
  const checked = await prepare(open);
  const result = await send(perform(checked.ticket));
  check(result.href === "https://luma.invalid/guide", "Link proposal changed");
  const moved = await prepare(open);
  await deny({ ...perform(moved.ticket), url: "https://luma.invalid/other" });
  await deny(dom({ op: "perform", docId: "other-doc", ticket: moved.ticket }));
  history.pushState(null, "", "#different-page");
  await deny(perform(moved.ticket));
  await deny(dom({ op: "validate", docId }));
  await send(dom({ op: "scroll", docId: (await send(dom({ op: "capture", kind: "page" }))).docId, direction: "down" }));
  check(window.scrollY > 0, "Page scroll");
  checkSplit();
  check(document.querySelector("header").getBoundingClientRect().top === 0, "Header stopped sticking on scroll");
  return "✓ Korean selection, redaction, reject, single-use approval, draft, link, navigation invalidation and scroll";
}
if (phase === "close") {
  await send({ kind: "hide", documentKey: "stale" });
  check(host(), "Stale close request removed the panel");
  await send({ kind: "hide", documentKey: key() });
  check(!host() && !(await send({ kind: "state" })).open && !suite.emitted, "Unexpected panel lifetime");
  await deny({ kind: "verify", token });
  check(margin() === "19px" && suite.markup === document.documentElement.outerHTML, "Site markup was not restored");
  check(document.adoptedStyleSheets.length === 0, "Dock stylesheet still active");
  check(document.querySelector(".viewport").getBoundingClientRect().width === suite.initialWidth, "Viewport width was not restored");
  check(document.querySelector(".floating").getBoundingClientRect().right === suite.initialRight, "Button was not restored");
  await send({ kind: "show", documentKey: key(), token: "next", width: 408, overlay: false });
  checkSplit();
  const close = suite.root.querySelector('button[aria-label="패널 닫기"]');
  check(close && close.getBoundingClientRect().width >= 32, "Missing local close button");
  window.browser.runtime.sendMessage = () => { throw new Error("disconnected") };
  close.click();
  check(!host() && margin() === "19px" && suite.markup === document.documentElement.outerHTML,
        "Local close must restore the original page even if the extension disconnected");
  return "✓ Local close works offline and restores markup after an extension update";
}
throw new Error("Unknown phase");
