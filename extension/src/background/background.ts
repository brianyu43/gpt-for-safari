// Each document owns one panel and at most one turn. A turn holds an immutable
// set of approved excerpts and may act only on its explicit page attachments.
import type {
  ApprovalRequest, ChatEvent, Conversation, ConversationSummary, PanelState, PanelToBackground,
  ProviderStatus, Source, TabChoice, TabPanelState, ToolResult,
} from "../shared/protocol";
import { TOOLS } from "../shared/tools";
import { modelChoice, requestIntent } from "../shared/intent";
import { HelperConnection } from "./helper";
import { applyTo } from "./chat";
import { executeTool } from "./executor";
import { tabRpc } from "./tabrpc";
import { capture, captureScreen, choice, EmptySelection, excerpt, sameReceipt, toModel, validateSnapshot, webTab, type Snapshot } from "./sources";

declare const browser: any;

type Account = { accountId: string; providers: ProviderStatus[]; error?: string };
type Turn = {
  id: string;
  controller: AbortController;
  sources: Snapshot[];
  actions: boolean;
  calls: Set<string>;
  waiting?: { request: ApprovalRequest; finish: (allow: boolean) => void };
  status?: string;
};
type Slot = {
  id: number;
  documentKey: string;
  url: string;
  token: string;
  port?: any;
  tab: TabPanelState;
  conversation: Conversation | null;
  loading: number;
  model?: string;
  effort?: string;
  overlay: boolean;
  error?: string;
  turn?: Turn;
  tabs: Map<number, { choice: TabChoice; url: string }>;
  attachments: Snapshot[];
  omitted: Set<Source["kind"]>;
  capturing?: symbol;
  selectionHelp?: boolean;
  selectionRequest?: symbol;
  citations: Record<string, TabChoice[]>;
};

const slots = new Map<number, Slot>();
let account: Account = { accountId: "", providers: [] };
let history: ConversationSummary[] = [];
let accountGeneration = 0;
let historyRequest = 0;
let providersRequest = 0;
const description = (error: unknown) => error instanceof Error ? error.message : "요청을 처리하지 못했습니다.";

function slotFor(id: number, url: string, documentKey: string): Slot {
  let slot = slots.get(id);
  if (slot?.documentKey === documentKey && slot.url === url) return slot;
  if (slot) dispose(slot);
  slot = {
    id, url, documentKey, token: "", conversation: null, overlay: false,
    tab: { draft: "", restoreFocus: false }, attachments: [], omitted: new Set(), tabs: new Map(), citations: {}, loading: 0,
  };
  slots.set(id, slot);
  return slot;
}

function notify(s: Slot) {
  if (!s.port) return;
  const state: PanelState = {
    connection: helper.state, connectionDetail: helper.detail, providers: account.providers,
    conversation: s.conversation, conversations: history, running: !!s.turn,
    statusText: s.turn?.status, approvals: s.turn?.waiting ? [s.turn.waiting.request] : [],
    error: s.error, model: s.model, effort: s.effort, overlay: s.overlay,
    tabs: Array.from(s.tabs.values(), item => item.choice),
    sources: s.attachments.map(item => item.source), citations: s.citations,
    capturing: !!s.capturing, selectionHelp: s.selectionHelp, omitted: [...s.omitted],
  };
  try { s.port.postMessage({ type: "state", state, tab: s.tab }); } catch { /* disconnected */ }
}

function broadcast() { slots.forEach(notify); }

function detach(s: Slot) {
  s.attachments = [];
  s.capturing = undefined;
  s.selectionHelp = false;
  s.selectionRequest = undefined;
  s.omitted.clear();
  s.tabs.clear();
}

function stop(s: Slot, cancel = true) {
  const run = s.turn;
  if (!run) return;
  delete s.turn;
  run.controller.abort();
  run.waiting?.finish(false);
  if (cancel && helper.connected) helper.request("cancel", { runId: run.id }).catch(() => {});
  if (cancel) {
    const last = s.conversation?.messages.at(-1);
    if (last?.role === "assistant") {
      for (const b of last.blocks) if (b.type === "tool" && b.status === "running") b.status = "denied";
      last.blocks.push({ type: "notice", text: "중지했습니다." });
    }
  }
  notify(s);
}

function reset(s: Slot) {
  stop(s);
  ++s.loading;
  s.conversation = null;
  s.citations = {};
  s.error = undefined;
  s.tab = { draft: "", restoreFocus: false };
  detach(s);
}

function dispose(s: Slot) {
  if (slots.get(s.id) !== s) return;
  slots.delete(s.id);
  const port = s.port;
  s.port = undefined;
  reset(s);
  port?.disconnect();
}

async function updateHistory() {
  const revision = ++historyRequest;
  if (!account.accountId || !helper.connected) { history = []; return; }
  const list = await helper.request<ConversationSummary[]>("conversations", { accountId: account.accountId });
  if (historyRequest === revision) {
    history = list;
    broadcast();
  }
}

function setAccount(info: Account) {
  if (info.accountId !== account.accountId) {
    ++accountGeneration;
    ++historyRequest;
    history = [];
    for (const s of slots.values()) {
      if (account.accountId) reset(s);
      s.model = undefined;
      s.effort = undefined;
    }
  }
  account = info;
  if (info.error) for (const s of slots.values()) s.error = info.error;
  broadcast();
  updateHistory().catch(() => {});
}

async function refreshProviders(retry = false) {
  const seq = ++providersRequest;
  const info = await helper.request<Account>("providers", { retry });
  if (providersRequest === seq) setAccount(info);
}

const helper = new HelperConnection(
  () => ({ tools: TOOLS }),
  msg => {
    if (msg.type === "providers") { ++providersRequest; setAccount(msg); }
    if (msg.type === "chat" || msg.type === "tool_call") {
      for (const s of slots.values()) {
        const run = s.turn;
        if (!run || run.id !== msg.runId) continue;
        if (msg.type === "chat") chatEvent(s, run, msg.conversationId, msg.event);
        else void toolCall(s, run, msg);
        break;
      }
    }
  },
  () => {
    if (helper.connected) {
      refreshProviders().catch(e => { for (const s of slots.values()) s.error = description(e); broadcast(); });
    } else {
      ++providersRequest;
      ++historyRequest;
      for (const s of slots.values()) stop(s);
    }
    broadcast();
  },
);

function stage(s: Slot, item: Snapshot) {
  const { tabId, kind, text, active } = item.source;
  const same = (other: Snapshot) => other.source.tabId === tabId && other.source.kind === kind;
  if (kind === "selection") {
    s.selectionHelp = false;
    // Only the automatic quote follows the current range. Explicitly attaching
    // that same text keeps it even after the range collapses.
    const existing = s.attachments.find(i => same(i) && i.docId === item.docId && i.source.text === text);
    if (existing && !item.liveSelection) {
      existing.liveSelection = false;
      return;
    }
    if (item.liveSelection) {
      s.attachments = s.attachments.filter(i => !i.liveSelection || i === existing);
      if (existing) return;
    }
  }
  // Refresh a page or replace a previous image only
  // when its replacement has been captured and validated successfully.
  const keep = kind === "selection" ? s.attachments : s.attachments.filter(i => !same(i));
  if (keep.length >= 5) throw new Error("한 번에 자료를 5개까지 보낼 수 있습니다.");
  s.attachments = [...keep, item];
  if (active) s.omitted.delete(kind);
}

async function attach(s: Slot, kind: "page" | "selection", id = s.id) {
  const expected = id === s.id ? s.url : s.tabs.get(id)?.url;
  if (!expected || !["page","selection"].includes(kind) || (kind !== "page" && id !== s.id)) {
    throw new Error("탭을 다시 선택하세요.");
  }
  const owner = s.loading;
  if (s.attachments.length >= 5 && !s.attachments.some(i => i.source.tabId === id && i.source.kind === kind))
    throw new Error("한 번에 자료를 5개까지 보낼 수 있습니다.");
  const item = await capture(id, s.id, kind, expected).catch(e => {
    if (e instanceof EmptySelection) return null;
    throw e;
  });
  if (slots.get(s.id) !== s || owner !== s.loading || s.turn) return;
  if (item) stage(s, item);
  else s.selectionHelp = true;
  s.error = undefined;
  notify(s);
}

async function attachRegion(s: Slot) {
  if (s.turn || s.capturing) return;
  if (s.attachments.length >= 5 && !s.attachments.some(i => i.source.kind === "screenshot"))
    throw new Error("한 번에 자료를 5개까지 보낼 수 있습니다.");
  const pending = s.capturing = Symbol();
  const current = () => s.capturing === pending && slots.get(s.id) === s && !!s.port;
  s.error = undefined;
  notify(s);
  try {
    await checkPanel(s, true);
    if (!current()) return;
    const item = await captureScreen(s.id, s.url, s.token, s.documentKey, true);
    if (!item || !current()) return;
    await checkPanel(s, true);
    if (current()) stage(s, item);
  } catch (e) {
    if (current()) s.error = description(e);
  } finally {
    if (current()) { s.capturing = undefined; notify(s); }
  }
}

async function stageSelection(s: Slot, data: unknown) {
  const port = s.port, revision = s.loading;
  if (!port || s.capturing) return;
  const request = s.selectionRequest = Symbol();
  const current = () => port === s.port && revision === s.loading && request === s.selectionRequest && !s.capturing;
  try {
    const tab = await webTab(s.id, s.url);
    if (!tab.active) return;
    const item = excerpt(tab, s.id, "selection", data);
    if (!item) return;
    await Promise.all([checkPanel(s, true), validateSnapshot(item)]);
    if (!current()) return;
    stage(s, { ...item, liveSelection: true });
    s.error = undefined;
    notify(s);
  } catch (e) {
    if (current()) { s.error = description(e); notify(s); }
  }
}

async function listTabs(s: Slot) {
  const tabs: any[] = await browser.tabs.query({});
  s.tabs.clear();
  for (const tab of tabs) {
    if (tab.incognito || !Number.isInteger(tab.id) || !/^https?:\/\//i.test(tab.url || "")) continue;
    s.tabs.set(tab.id, { choice: choice(tab, s.id), url: tab.url });
  }
  notify(s);
}

async function switchToSource(s: Slot, id: number) {
  const tab = await webTab(id);
  const current = choice(tab, s.id);
  if (!Object.values(s.citations).flat().some(c => c.tabId === id && c.url === current.url)) {
    throw new Error("출처가 닫혔거나 주소가 변경되었습니다.");
  }
  await browser.tabs.update(id, { active: true });
  if (tab.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true });
}

async function checkPanel(s: Slot, active = false) {
  const tab = await webTab(s.id, s.url);
  if (active && !tab.active) throw new Error("원래 탭으로 돌아와 다시 시도하세요.");
  const verified = await tabRpc(s.id, { kind: "verify", token: s.token, url: s.url });
  if (!s.port || slots.get(s.id) !== s || verified?.documentKey !== s.documentKey) {
    throw new Error("이 대화창은 더 이상 활성 상태가 아닙니다.");
  }
}

async function send(s: Slot, msg: Extract<PanelToBackground, { type: "send" }>) {
  const text = msg.text.trim();
  if (s.capturing) throw new Error("캡처를 마친 뒤 보내세요.");
  if (s.turn || !text || text.length > 10000) throw new Error("질문은 1~10,000자로 입력하세요.");
  if (!helper.connected || !account.accountId || !account.providers.some(p => p.available)) {
    throw new Error("ChatGPT 연결과 플랜 사용 권한을 확인하세요.");
  }
  const generation = accountGeneration;
  const revision = ++s.loading;
  const matches = () => {
    if (!account.providers[0]?.available) return false;
    const { model, effort } = modelChoice(account.providers[0], s.model, s.effort);
    return model?.id === msg.model && !!effort && effort === msg.effort && sameReceipt(s.attachments, msg.sourceIds);
  };
  const stable = () => {
    if (s.turn || revision !== s.loading || generation !== accountGeneration || !matches() || !helper.connected)
      throw new Error("전송할 자료나 모델 설정이 바뀌었습니다. 다시 시도하세요.");
  };
  stable();
  const manual = s.attachments;
  const sources = [...manual];
  const omitted = [...s.omitted];
  let intent = requestIntent(text, sources.map(i => i.source), omitted);
  // Additional context explicitly requested in the question is single-use.
  while (intent.needed) {
    if (sources.length >= 5) throw new Error("한 번에 자료를 5개까지 보낼 수 있습니다.");
    await checkPanel(s, true);
    stable();
    const item = intent.needed === "screenshot"
      ? await captureScreen(s.id, s.url, s.token, s.documentKey)
      : await capture(s.id, s.id, intent.needed, s.url);
    stable();
    if (!item) throw new Error("캡처가 취소되었습니다.");
    sources.push(item);
    intent = requestIntent(text, sources.map(i => i.source), omitted);
  }
  await Promise.all([checkPanel(s, true), ...sources.map(validateSnapshot)]);
  stable();

  const previous = s.conversation;
  const run: Turn = { id: crypto.randomUUID(), controller: new AbortController(), sources,
    actions: intent.actions, calls: new Set() };
  const params = {
    runId: run.id, accountId: account.accountId, text, conversationId: previous?.id,
    model: msg.model, effort: msg.effort, sources: run.sources.map(toModel), actions: run.actions,
  };
  if (new TextEncoder().encode(JSON.stringify(params)).length > 1030000)
    throw new Error("자료 용량이 너무 큽니다. 일부 자료를 빼고 다시 보내세요.");
  s.turn = run;
  s.error = undefined;
  const conversation: Conversation = previous ? { ...previous, messages: [...previous.messages] } :
    { id: "", provider: "chatgpt", messages: [], title: text.slice(0, 50), updatedAt: Date.now() };
  conversation.messages.push({ id: run.id, createdAt: Date.now(), role: "user", blocks: [{ type: "text", text }] });
  s.conversation = conversation;
  s.tab.draft = "";
  detach(s);
  notify(s);
  try {
    const reply = await helper.request("send", params);
    if (s.conversation === conversation) conversation.id = reply.conversationId;
  } catch (error) {
    if (s.turn !== run) return;
    stop(s);
    s.conversation = previous;
    s.tab.draft = text;
    s.attachments = manual;
    s.omitted = new Set(omitted);
    throw error;
  }
}

function chatEvent(s: Slot, run: Turn, id: string, ev: ChatEvent) {
  const conv = s.conversation;
  if (!conv || !id || (conv.id && conv.id !== id)) return;
  conv.id = id;
  if (ev.kind === "status") run.status = ev.text;
  if (ev.kind === "message_start" && run.sources.length) {
    s.citations[ev.messageId] = [...new Map(run.sources.map(({ source }) => [source.tabId, {
      tabId: source.tabId, url: source.url, active: source.active, title: source.title,
    }])).values()];
  }
  applyTo(conv, ev);
  if (ev.kind === "done") {
    stop(s, false);
    updateHistory().catch(() => {});
  } else notify(s);
}

async function toolCall(s: Slot, run: Turn, msg: { id: string; name: string; args: unknown }) {
  if (!msg.id || run.calls.has(msg.id)) return;
  run.calls.add(msg.id);
  const active = () => {
    if (!helper.connected || !s.port || s.turn !== run || run.controller.signal.aborted) throw new Error("작업을 중지했습니다.");
  };
  const pages = run.sources.filter(item => item.source.kind === "page").map(item => ({
    tabId: item.source.tabId, docId: item.docId, url: item.fullURL, text: item.source.text,
  }));
  let result: ToolResult;
  try {
    if (!run.actions || !pages.length || run.waiting) throw new Error();
    active();
    result = await executeTool(msg.name, msg.args, {
      pages, signal: run.controller.signal,
      async rpc(tabId, request) {
        const page = pages.find(p => p.tabId === tabId);
        if (!page) throw new Error();
        await webTab(tabId, page.url);
        if (request.op !== "discard") {
          await checkPanel(s, request.op === "perform");
          active();
        }
        return tabRpc(tabId, { kind: "dom", url: page.url, request });
      },
      async approve(details) {
        await checkPanel(s, true);
        active();
        if (run.waiting) return false;
        return new Promise<boolean>(resolve => {
          const request = { ...details, tool: msg.name, id: crypto.randomUUID(), conversationId: s.conversation!.id };
          const timeout = setTimeout(() => finish(false), 60000);
          function finish(allow: boolean) {
            if (run.waiting?.request.id !== request.id) return;
            clearTimeout(timeout);
            delete run.waiting;
            resolve(allow && s.turn === run);
            notify(s);
          }
          run.waiting = { request, finish };
          notify(s);
        });
      },
      async openLink(id, url) {
        const item = run.sources.find(i => i.source.tabId === id && i.source.kind === "page");
        if (!item) throw new Error();
        const tab = await webTab(id, item.fullURL);
        await validateSnapshot(item);
        await checkPanel(s, true);
        active();
        await browser.tabs.create({ windowId: tab.windowId, url, active: false });
      },
    });
  } catch {
    result = { isError: true, content: [{ type: "text", text: "허용되지 않은 작업입니다." }] };
  }
  if (s.turn === run && helper.connected) {
    try { helper.send({ type: "tool_result", id: msg.id, runId: run.id, result }); }
    catch { stop(s); }
  }
}

async function panelMessage(s: Slot, msg: PanelToBackground) {
  switch (msg.type) {
    case "init": notify(s); return;
    case "draft": s.tab.draft = msg.text.slice(0, 10000); return;
    case "focus_state": s.tab.restoreFocus = msg.focused; return;
    case "dismiss_error": s.error = undefined; break;
    case "close_panel":
      ++s.loading;
      stop(s);
      detach(s);
      await tabRpc(s.id, { kind: "hide", documentKey: s.documentKey });
      return;
    case "overlay":
      await tabRpc(s.id, { kind: "overlay", token: s.token, enabled: msg.enabled });
      s.overlay = !!msg.enabled;
      break;
    case "list_tabs": return listTabs(s);
    case "switch_tab": return switchToSource(s, msg.tabId);
    case "capture_region": return attachRegion(s);
    case "attach":
      if (!s.turn) await attach(s, msg.kind, msg.tabId);
      return;
    case "remove_source": {
      const removed = s.attachments.find(item => item.source.id === msg.id)?.source;
      if (removed?.active) s.omitted.add(removed.kind);
      s.attachments = s.attachments.filter(item => item.source.id !== msg.id);
      break;
    }
    case "model":
      if (s.turn || !account.providers[0]?.models.some(m => m.id === msg.model && m.efforts?.includes(msg.effort)))
        throw new Error("모델과 추론 강도를 다시 선택하세요.");
      s.model = msg.model;
      s.effort = msg.effort;
      break;
    case "chatgpt_signin": case "chatgpt_signout":
      await checkPanel(s, true);
      if (msg.type === "chatgpt_signout") slots.forEach(reset);
      s.error = undefined;
      await helper.request(msg.type);
      break;
    case "refresh_providers": return refreshProviders(true);
    case "reconnect":
      s.error = undefined;
      if (helper.connected) await refreshProviders(true);
      else await helper.reconnectNow();
      break;
    case "new_conversation": reset(s); break;
    case "load_conversation": {
      if (!history.some(c => c.id === msg.id)) return;
      reset(s);
      const current = s.loading;
      const conv = await helper.request<Conversation>("load", { conversationId: msg.id, accountId: account.accountId });
      if (s.loading === current && conv?.id === msg.id) {
        s.conversation = conv;
        s.model = conv.model;
        s.effort = conv.effort;
      }
      break;
    }
    case "delete_conversation": {
      if (!history.some(c => c.id === msg.id) && s.conversation?.id !== msg.id) return;
      for (const other of slots.values()) if (other.conversation?.id === msg.id) stop(other);
      await helper.request("delete", { conversationId: msg.id, accountId: account.accountId });
      for (const other of slots.values()) if (other.conversation?.id === msg.id) reset(other);
      await updateHistory();
      break;
    }
    case "send": return send(s, msg);
    case "cancel": ++s.loading; stop(s); break;
    case "approval": {
      const run = s.turn;
      const waiting = run?.waiting;
      if (waiting && waiting.request.id === msg.id) {
        if (msg.allow === true) {
          try {
            await checkPanel(s, true);
            waiting.finish(true);
          } catch { waiting.finish(false); }
        } else waiting.finish(false);
      }
      break;
    }
    default: return;
  }
  notify(s);
}

// A web-accessible HTML URL alone cannot authorize a port. Independently
// verify the private nonce against the isolated handler in its owning tab.
browser.runtime.onConnect.addListener((port: any) => {
  const prefix = "luma-panel:";
  const token: string = String(port.name || "").slice(prefix.length);
  const id = port.sender?.tab?.id;
  const fromURL: string | undefined = port.sender?.url;
  if (!port.name?.startsWith(prefix) || !/^[a-f0-9-]{36}$/i.test(token) || !Number.isInteger(id) ||
      port.sender.tab.incognito || (port.sender.id && port.sender.id !== browser.runtime.id) ||
      (fromURL && fromURL.split("#")[0] !== browser.runtime.getURL("panel.html"))) {
    port.disconnect();
    return;
  }
  let disconnected = false;
  let owner: Slot | undefined;
  port.onDisconnect.addListener(() => {
    disconnected = true;
    if (owner?.port === port && owner) {
      owner.port = undefined;
      ++owner.loading;
      stop(owner);
      detach(owner);
    }
  });
  const checked = (async () => {
    const tab = await webTab(id);
    const v = await tabRpc(id, { kind: "verify", token, url: tab.url, opening: !!tab.active });
    if (disconnected) return;
    if (!v?.documentKey) { port.disconnect(); return; }
    const s = slotFor(id, tab.url, v.documentKey);
    if (s.port && s.port !== port) s.port.disconnect();
    s.token = token;
    s.overlay = !!v.overlay;
    owner = s;
    s.port = port;
    // The first verified port receives the page and any pre-existing range
    // before the composer can send. Reconnects cannot undo a removal.
    if (tab.active && v.page && !s.turn) {
      const page = excerpt(tab, id, "page", v.page);
      const selection = excerpt(tab, id, "selection", v.selection);
      if (page) stage(s, page);
      if (selection && selection.docId === v.page.docId) stage(s, { ...selection, liveSelection: true });
    }
    notify(s);
    helper.ensure().catch(() => {});
    return s;
  })().catch(() => { port.disconnect(); });
  port.onMessage.addListener(async (msg: PanelToBackground) => {
    const s = await checked;
    if (!s || s.port !== port || disconnected) return;
    try { await panelMessage(s, msg); }
    catch (e) { s.error = description(e); notify(s); }
  });
});

function feedback(tabId: number, error?: string) {
  const action = browser.action;
  action.setBadgeText?.({ tabId, text: error ? "!" : "" })?.catch?.(() => {});
  action.setTitle?.({ tabId, title: error || "GPT for Safari (⌥G)" })?.catch?.(() => {});
}

async function openPanel(tab: any, kind?: "selection" | "page") {
  const id = tab?.id;
  if (!Number.isInteger(id)) return;
  try {
    if (tab.incognito) throw new Error("비공개 창에서는 GPT for Safari를 사용할 수 없습니다.");
    const current = await webTab(id);
    const state = await tabRpc(id, { kind: "state", url: current.url }, true);
    if (!state?.documentKey) throw new Error("페이지를 새로고침한 뒤 다시 시도하세요.");
    const s = slotFor(id, current.url, state.documentKey);
    feedback(id);
    if (!kind && state.open) {
      ++s.loading;
      stop(s);
      detach(s);
      await tabRpc(id, { kind: "hide", documentKey: s.documentKey });
      return;
    }
    // The page menu only opens the panel. Its first verified connection
    // already stages the page, and an open panel keeps its current draft.
    if (kind === "selection" && !s.turn) {
      try { await attach(s, kind); }
      catch (e) { s.error = description(e); }
    }
    if (!state.open || !s.port) {
      const { panelWidth } = await browser.storage.local.get("panelWidth").catch(() => ({}));
      s.overlay = false;
      s.token = crypto.randomUUID();
      await tabRpc(id, { kind: "show", url: current.url, token: s.token, width: panelWidth,
        documentKey: s.documentKey, overlay: s.overlay });
    } else notify(s);
  } catch (e) { feedback(id, description(e)); }
}

// Safari routes the reserved _execute_action command to the toolbar action.
// Don't toggle twice if Safari also delivers the same keydown to the document.
let lastToggle: { id: number; source: "action" | "page"; at: number } | undefined;
function toggle(tab: any, source: "action" | "page") {
  const at = performance.now();
  if (lastToggle && tab?.id === lastToggle.id && source !== lastToggle.source && at - lastToggle.at < 150) return;
  lastToggle = { id: tab?.id, source, at };
  return openPanel(tab);
}
browser.action.onClicked.addListener((tab: any) => toggle(tab, "action"));
browser.runtime.onInstalled.addListener(() => {
  for (const context of ["selection", "page"]) {
    browser.contextMenus.create({
      id: context, contexts: [context], title: browser.i18n.getMessage(context),
      documentUrlPatterns: ["https://*/*", "http://*/*"],
    });
  }
});
browser.contextMenus.onClicked.addListener((info: any, tab: any) => {
  if (info.menuItemId === "selection" || info.menuItemId === "page") return openPanel(tab, info.menuItemId);
});
browser.runtime.onMessage.addListener((msg: any, sender: any) => {
  if (msg?.type === "toggle_from_page") {
    const tab = sender.tab;
    if (sender.id !== browser.runtime.id || sender.frameId !== 0 || !tab?.active || tab.incognito ||
        !/^https?:\/\//i.test(tab.url || "") || (sender.url && sender.url !== tab.url)) return;
    return toggle(tab, "page");
  }
  const s = slots.get(sender.tab?.id);
  if (!s || !s.token || s.token !== msg?.token) return;
  if (msg.type === "selection_ready" || msg.type === "selection_cleared") {
    if (sender.id !== browser.runtime.id || sender.frameId !== 0 || !sender.tab.active || sender.tab.incognito ||
        sender.tab.url !== s.url || (sender.url && sender.url !== s.url) || s.documentKey !== msg.documentKey) return;
    if (msg.type === "selection_ready") return stageSelection(s, msg.selection);
    // Invalidate an in-flight read even if the chip hasn't appeared yet.
    s.selectionRequest = undefined;
    if (s.attachments.some(item => item.liveSelection)) {
      s.attachments = s.attachments.filter(item => !item.liveSelection);
      s.omitted.add("selection");
      notify(s);
    }
    return;
  }
  if (msg.type === "frame_failed") feedback(s.id, "페이지에서 패널을 열 수 없습니다. 새로고침하거나 다른 탭에서 열어 보세요.");
  if (msg.type === "panel_closed") {
    ++s.loading;
    stop(s);
    detach(s);
  }
});

function invalidate(id: number) {
  const current = slots.get(id);
  if (current) dispose(current);
  for (const s of slots.values()) {
    s.tabs.delete(id);
    if (s.turn?.sources.some(i => i.source.tabId === id)) stop(s);
    if (s.attachments.some(i => i.source.tabId === id)) {
      // Never silently deliver a partial comparison.
      detach(s);
      s.error = "첨부한 탭이 닫혔거나 변경되어 자료를 해제했습니다. 다시 선택하세요.";
    }
    notify(s);
  }
}
browser.tabs.onRemoved.addListener((id: number) => invalidate(id));
browser.tabs.onUpdated.addListener((id: number, changes: any) => {
  if (changes.status === "loading" || changes.url) invalidate(id);
});
browser.tabs.onActivated.addListener(({ tabId }: { tabId: number }) => {
  for (const s of slots.values()) if (s.id !== tabId && s.turn?.actions) stop(s);
});
browser.permissions?.onRemoved?.addListener(() => {
  for (const s of slots.values()) {
    ++s.loading;
    stop(s);
    detach(s);
    s.error = "Safari 접근 권한이 변경되었습니다. 자료를 다시 선택하세요.";
    notify(s);
  }
});
