import type { Source, TabChoice } from "../shared/protocol";
import { pixelBounds, type Region } from "../shared/region";
import { NoPageAccess, tabRpc } from "./tabrpc";

declare const browser: any;

export interface Snapshot {
  source: Source;
  liveSelection?: boolean;
  docId: string;
  fullURL: string;
}

export async function webTab(id: number, expectedURL?: string) {
  const tab = await browser.tabs.get(id).catch(() => null);
  if (!tab || tab.id !== id || tab.incognito || !/^https?:\/\//i.test(tab.url || "")) throw new NoPageAccess();
  if (expectedURL && tab.url !== expectedURL) throw new Error("탭 주소가 바뀌었습니다. 자료를 다시 첨부하세요.");
  return tab;
}

export function choice(tab: any, owner: number): TabChoice {
  const url = new URL(tab.url);
  const clean = url.origin + url.pathname;
  return {
    tabId: tab.id, active: owner === tab.id, url: clean.slice(0, 2048),
    title: String(tab.title || url.hostname).replace(/https?:\/\/[^\s<>"']+/gi, token => {
      try { const u = new URL(token); return u.origin + u.pathname; }
      catch { return "[주소 생략]"; }
    }).slice(0, 240),
  };
}

export function excerpt(tab: any, owner: number, kind: "page" | "selection", data: any): Snapshot | undefined {
  if (typeof data?.docId !== "string" || !data.docId || typeof data.text !== "string" ||
      !data.text.trim() || data.text.length > 16000) return;
  return {
    source: { ...choice(tab, owner), text: data.text, id: crypto.randomUUID(), kind, truncated: !!data.truncated },
    docId: data.docId, fullURL: tab.url,
  };
}

export class EmptySelection extends Error {
  constructor() { super("페이지에서 문장을 드래그하면 자동으로 첨부됩니다."); }
}

export async function capture(id: number, owner: number, kind: "page" | "selection", expectedURL?: string): Promise<Snapshot> {
  const tab = await webTab(id, expectedURL);
  const data = await tabRpc(id, { kind: "dom", url: tab.url, request: { op: "capture", kind } }, true);
  const item = excerpt(tab, owner, kind, data);
  if (!item) throw kind === "selection" ? new EmptySelection() : new Error("공유할 본문을 찾지 못했습니다.");
  return item;
}

// Image pixels stay in extension pages. Never pass the captured data URL to
// the content script, and bound the base64 payload for the local transport.
async function fitImage(data: string, area?: Region) {
  const max = 620000;
  if (!area && /^data:image\/jpeg;base64,/.test(data) && data.length <= max) return data;
  if (!/^data:image\/(png|jpeg);base64,/.test(data)) throw new Error("캡처 형식을 확인할 수 없습니다.");
  const img = new Image();
  img.src = data;
  await img.decode();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const { left, top, width, height } = area ? pixelBounds(area, img.naturalWidth, img.naturalHeight)
    : { left: 0, top: 0, width: img.naturalWidth, height: img.naturalHeight };
  let scale = Math.min(1, 2000 / Math.max(width, height));
  for (let i = 0; ctx && i < 6; i++, scale *= 0.78) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    ctx.drawImage(img, left, top, width, height, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.84);
    if (jpeg.startsWith("data:image/jpeg;base64,") && jpeg.length <= max) return jpeg;
  }
  throw new Error("이미지가 너무 큽니다. Safari 창을 줄이고 다시 캡처하세요.");
}

export async function captureScreen(owner: number, url: string, token: string, documentKey: string, partial = false): Promise<Snapshot | null> {
  const tab = await webTab(owner, url);
  const changed = new Error("캡처 도중 탭이 바뀌었습니다. 현재 탭에서 다시 시도하세요.");
  if (!tab.active || !Number.isInteger(tab.windowId)) throw changed;
  const id = crypto.randomUUID();
  const proof = { token, documentKey, id };
  let switched = false;
  const onActivated = (info: any) => {
    if (info.windowId === tab.windowId && info.tabId !== owner) switched = true;
  };
  const checkTab = async () => {
    const current = await webTab(owner, url);
    if (switched || !current.active || tab.windowId !== current.windowId) throw changed;
  };
  browser.tabs.onActivated.addListener(onActivated);
  let docId: string, raw: string;
  let area: Region | undefined;
  try {
    const result = await tabRpc(owner, { ...proof, kind: "begin_capture", url, partial });
    if (partial && result === null) return null;
    docId = partial ? result?.docId : result;
    if (partial) {
      area = result?.area;
      if (!area) throw changed;
      pixelBounds(area, area.viewportWidth, area.viewportHeight);
    }
    if (!docId) throw changed;
    await checkTab();
    try {
      raw = await browser.tabs.captureVisibleTab(tab.windowId, partial ? { format: "png" } : { format: "jpeg", quality: 82 });
    } catch {
      throw new Error("Safari에서 캡처할 수 없습니다. 이 탭에서 도구 막대의 GPT for Safari를 열고 다시 시도하세요.");
    }
    await checkTab();
  } finally {
    browser.tabs.onActivated.removeListener(onActivated);
    if (!await tabRpc(owner, { ...proof, kind: "end_capture" }).catch(() => false)) switched = true;
  }
  if (switched) throw changed;
  const imageURL = await fitImage(raw, area);
  const result: Snapshot = {
    source: { ...choice(tab, owner), id, kind: "screenshot", text: "", imageURL, partial, truncated: false },
    docId, fullURL: url,
  };
  await validateSnapshot(result);
  return result;
}

// Keep the URL with query, the document handle and the user consent receipt local.
export async function validateSnapshot({ source, docId, fullURL }: Snapshot) {
  await webTab(source.tabId, fullURL);
  if (!await tabRpc(source.tabId, { kind: "dom", url: fullURL, request: { op: "validate", docId } })) {
    throw new Error("처음 선택한 문서가 아닙니다. 자료를 다시 첨부하세요.");
  }
}

export function toModel({ source }: Snapshot) {
  const { tabId, title, url, kind, text } = source;
  return { tabId, title, url, kind, text, ...(kind === "screenshot" ? { imageURL: source.imageURL } : {}) };
}

export function sameReceipt(items: Snapshot[], ids: string[]) {
  return Array.isArray(ids) && ids.length === items.length && items.every((item, i) => item.source.id === ids[i]);
}
