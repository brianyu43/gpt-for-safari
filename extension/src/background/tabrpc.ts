// Orbit's isolated-world transport. Safari can lose tabs.sendMessage after a
// background restart. Only an explicit open/capture may install a new handler.
declare const browser: any;

function callHandler(request: any) {
  const handle = (window as any).__lumaHandle;
  return typeof handle === "function" ? handle(request) : { missing: true };
}

export class NoPageAccess extends Error {
  constructor() { super("이 탭을 읽을 수 없습니다. 해당 탭에서 GPT for Safari를 열어 사이트 접근을 허용한 뒤 다시 선택하세요."); }
}

async function invoke(tabId: number, request: any) {
  try {
    const [frame] = await browser.scripting.executeScript({
      target: { tabId }, func: callHandler, args: [request],
    });
    if (!frame?.result) throw new NoPageAccess();
    return frame.result;
  } catch {
    throw new NoPageAccess();
  }
}

export async function tabRpc(tabId: number, request: any, inject = false): Promise<any> {
  let reply = await invoke(tabId, request);
  // Never replay an operation after an ambiguous failure.
  // A tab can keep a previous layout handler after an extension update.
  // Upgrade only a closed panel on the next explicit open, preserving live drafts.
  const staleDock = request.kind === "state" && reply.result?.open === false && reply.result.dockVersion !== 4;
  if (inject && (reply.missing || staleDock)) {
    try {
      await browser.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    } catch {
      throw new NoPageAccess();
    }
    reply = await invoke(tabId, request);
  }
  if (reply.missing) throw new NoPageAccess();
  if (reply.error) throw new Error(reply.error);
  return reply.result;
}
