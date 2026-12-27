// Option can produce © or a layout-specific character on macOS. Match the
// physical key so a Korean or English input source uses the same shortcut.
export function handlePanelKey(event: KeyboardEvent, toggle: () => void) {
  if (!event.isTrusted || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      event.code !== "KeyG") return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.repeat) toggle();
}

export function listenForPanelKey(toggle: () => void) {
  const onKey = (event: KeyboardEvent) => handlePanelKey(event, toggle);
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
