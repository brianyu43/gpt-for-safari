// Test-only browser primitives in the same isolated world as content.js.
const harness = window.__harness = { submitted: 0, emitted: 0, store: {} };
window.browser = {
  storage: { local: { async set(update) { Object.assign(harness.store, update); } } },
  runtime: {
    id: "luma-test",
    getURL(path) {
      if (path !== "panel.html") throw new Error("Unexpected resource");
      return "about:blank";
    },
    async sendMessage() { harness.emitted++; },
  },
};

// The actual shadow root remains closed. Retain a test-only reference in the
// isolated world to send keyboard events through the production resize handle.
const attach = Element.prototype.attachShadow;
Element.prototype.attachShadow = function(init) {
  const root = attach.call(this, init);
  if (this.localName === "luma-chat-panel") harness.root = root;
  return root;
};
document.addEventListener("submit", event => { event.preventDefault(); harness.submitted++; });
