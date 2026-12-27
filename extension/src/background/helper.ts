// Connection to the native helper (Safari Agent.app).
//
// Bootstrap: the background asks the Safari web extension handler (native
// app extension) for the helper's loopback port and a per-launch secret via
// browser.runtime.sendNativeMessage. It then opens a WebSocket to
// ws://127.0.0.1:<port> and authenticates with the secret. The helper rejects
// connections whose Origin is a web page, so websites cannot talk to it.

declare const browser: any;

export type HelperListener = (msg: any) => void;

let cachedInstanceId: string | null = null;
async function localInstanceId(): Promise<string> {
  if (cachedInstanceId) return cachedInstanceId;
  try {
    const s = await browser.storage.local.get("lumaInstanceId");
    if (s?.lumaInstanceId) return (cachedInstanceId = String(s.lumaInstanceId));
    const id = "local-" + (crypto.randomUUID());
    await browser.storage.local.set({ lumaInstanceId: id });
    return (cachedInstanceId = id);
  } catch {
    throw new Error("Safari 프로필을 확인할 수 없습니다.");
  }
}

export class HelperConnection {
  private ws: WebSocket | null = null;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: any }>();
  private seq = 0;
  private connecting: Promise<void> | null = null;
  private backoff = 500;
  private reconnectTimer: any = null;
  state: "connecting" | "connected" | "helper_unavailable" | "error" = "connecting";
  detail = "";
  /** Safari profile of this extension instance (from the native app extension). */
  profileId = "default";


  constructor(
    private hello: () => any,
    private onMessage: HelperListener,
    private onState: () => void,
  ) {}

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN && this.state === "connected";
  }

  private connectingSince = 0;

  ensure(): Promise<void> {
    if (this.connected) return Promise.resolve();
    // An attempt can hang forever, e.g. when Safari never answers a native message
    // because the native app was replaced mid-request. Never wait on one for long.
    if (this.connecting && Date.now() - this.connectingSince > 12000) this.connecting = null;
    if (!this.connecting) {
      this.connectingSince = Date.now();
      const attempt: Promise<void> = this.connect().finally(() => {
        if (this.connecting === attempt) this.connecting = null;
      });
      this.connecting = attempt;
    }
    return this.connecting;
  }

  private setState(s: HelperConnection["state"], detail = "") {
    this.state = s;
    this.detail = detail;
    this.onState();
  }

  private async connect(): Promise<void> {
    clearTimeout(this.reconnectTimer);
    this.setState("connecting");
    let info: any;
    try {
      info = await Promise.race([
        browser.runtime.sendNativeMessage("app.safarigpt.Luma", { type: "connection_info", fallbackProfile: await localInstanceId() }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("The GPT for Safari app extension didn't answer.")), 8000)),
      ]);
    } catch (e: any) {
      this.setState("helper_unavailable", "Safari에서 GPT for Safari에 연결하지 못했습니다. Mac 앱을 열고 확장을 켜 주세요.");
      this.scheduleReconnect();
      throw e;
    }
    // Safari names the profile in native messages (SFExtensionProfileKey) where it can.
    // Otherwise each profile's extension instance keeps its own random id in its own
    // storage (extension storage is separate per Safari profile).
    if (!info?.profile || !Number.isInteger(info.port) || info.port < 1 || info.port > 65535 || !info.token) {
      this.setState("helper_unavailable", info?.error || "Mac에서 GPT for Safari를 열어 주세요.");
      this.scheduleReconnect();
      throw new Error("helper unavailable");
    }
    this.profileId = String(info.profile);
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${info.port}/extension`);
      let settled = false;
      const fail = (why: string) => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* ignore */ }
        this.setState("helper_unavailable", why);
        this.scheduleReconnect();
        reject(new Error(why));
      };
      const timer = setTimeout(() => fail("GPT for Safari 연결 시간이 초과되었습니다."), 6000);
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: "hello", token: info.token, role: "extension", profile: this.profileId, ...this.hello() }));
      };
      ws.onmessage = (ev) => {
        let msg: any;
        try { msg = JSON.parse(String(ev.data)); } catch { return; }
        if (!settled) {
          if (msg.type === "welcome") {
            settled = true;
            clearTimeout(timer);
            this.ws = ws;
            this.backoff = 500;
            this.setState("connected");
            resolve();
          } else if (msg.type === "rejected") {
            clearTimeout(timer);
            fail(msg.reason || "GPT for Safari에서 연결을 거부했습니다.");
          }
          if (msg.type === "welcome") this.onMessage(msg);
          return;
        }
        if (this.ws !== ws) return;
        if (msg.type === "res" && msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || String(msg.error)));
          else p.resolve(msg.result);
          return;
        }
        this.onMessage(msg);
      };
      ws.onerror = () => fail("GPT for Safari에 연결하지 못했습니다.");
      ws.onclose = () => {
        clearTimeout(timer);
        if (!settled) return fail("GPT for Safari가 연결을 종료했습니다.");
        if (this.ws === ws) {
          this.ws = null;
          for (const [, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(new Error("GPT for Safari 연결이 끊겼습니다."));
          }
          this.pending.clear();
          this.setState("helper_unavailable", "연결이 끊겼습니다. 다시 연결하는 중…");
          this.scheduleReconnect();
        }
      };
    });
  }

  private scheduleReconnect() {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.ensure().catch(() => {}), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 15000);
  }

  reconnectNow() {
    this.backoff = 500;
    if (this.connected) return Promise.resolve();
    return this.ensure();
  }

  send(msg: any) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error("GPT for Safari와 연결되지 않았습니다.");
    this.ws.send(JSON.stringify(msg));
  }

  async request<T = any>(method: string, params: any = {}, timeoutMs = 30000): Promise<T> {
    await this.ensure();
    const id = `r${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`GPT for Safari가 응답하지 않습니다.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ type: "req", id, method, params });
      } catch (e: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
}
