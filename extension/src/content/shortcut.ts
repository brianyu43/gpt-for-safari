import { listenForPanelKey } from "../shared/shortcut";

declare const browser: any;

// Safari may pass Option-G straight through to the page. The isolated listener
// never reads text, selections or other inputs, and only sends a toggle.
const scope = window as any;
if (window === window.top && !browser.extension?.inIncognitoContext && !scope.__gptStopShortcut) {
  scope.__gptStopShortcut = listenForPanelKey(() => {
    try {
      browser.runtime.sendMessage({ type: "toggle_from_page" }).catch(() => {});
    } catch {
      scope.__gptStopShortcut?.();
      delete scope.__gptStopShortcut;
    }
  });
}
