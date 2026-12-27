// No settings or model-provided flags can expand these permissions.
export type Action = { name: "open_link"; ref: string } | { name: "fill_draft"; ref: string; text: string };
type Command = Action | { name: "scroll"; direction: "up" | "down" | "top" | "bottom" } | { name: "find"; query: string };

const INVISIBLE_CONTROLS = /[\x00-\x08\x0B-\x1F\x7F\u200b\u202a-\u202e\u2066-\u2069]/u;
const invalid = () => new Error("허용되지 않는 작업 또는 입력 형식입니다.");

function nonEmpty(s: unknown, max: number): s is string {
  return typeof s === "string" && s.length <= max && !!s.trim() && !INVISIBLE_CONTROLS.test(s);
}

export function parseCommand(name: string, args: unknown): { tabId: number; command: Command } {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw invalid();
  const params = args as Record<string, unknown>;
  const keys = Object.keys(params).sort().join(",");
  const { tabId, ref, text, query, direction } = params;
  if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0) throw invalid();
  if (name === "find" && keys === "query,tabId" && nonEmpty(query, 120)) {
    return { tabId, command: { name, query: query.trim() } };
  }
  if (name === "scroll" && keys === "direction,tabId" &&
      (direction === "up" || direction === "down" || direction === "top" || direction === "bottom")) {
    return { tabId, command: { name, direction } };
  }
  if (name === "open_link" && keys === "ref,tabId" && typeof ref === "string" && /^l\d{1,12}$/.test(ref)) {
    return { tabId, command: { name, ref } };
  }
  if (name === "fill_draft" && keys === "ref,tabId,text" && typeof ref === "string" &&
      /^f\d{1,12}$/.test(ref) && nonEmpty(text, 2000)) {
    return { tabId, command: { name, ref, text } };
  }
  throw invalid();
}

// Additional disqualifiers, never sufficient to authorize an operation.
// Exact control type, visibility, empty field, rendered label, request scope,
// target identity and explicit approval are checked separately.
const RISKY = /sign[\s_-]*(?:in|out|up)|log[\s_-]*(?:in|out)|passw(?:or)?d|passcode|security.?code|one.?time|verification|authenticat|secret|(?:access|api).?key|token|credit.?card|card.?(?:number|holder|no|exp)|(?:^|[^a-z])(?:pin|otp|cvv|cvc|iban|ssn|cc|mfa|2fa)(?:[^a-z]|$)|withdraw|transfer|deposit|bank.?account|checkout|purchas|billing|payment|donate|delete|deactivate|unsubscribe|remove|destroy|erase|discard|publish|submit|upload|download|abmelden|löschen|bestellen|bezahlen|비밀.?번호|인증|보안.?코드|일회용|계좌|주민.?등록|여권.?번호|로그인|로그아웃|결제|카드|송금|이체|입금|출금|결재|장바구니|구매|주문|탈퇴|삭제|제출|공개하기|게시하기|올리기|전송|발송|구독|등록하기|다운로드|업로드/iu;
const RISKY_WORD = /(?:^|[^a-z])(?:pass|buy|order|pay|push|send|confirm|install|uninstall|reset|trash|destroy|charge|cancel|approve|accept|revoke|save|update|create|post|edit|add|grant|authorize|oauth|email|address|phone|mobile|username|birthday|birthdate|tax|card)(?:[^a-z]|$)|아이디|휴대폰|전화번호|생년월일/iu;
export function sensitive(value: string): boolean {
  const normalized = value.normalize("NFKC").replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
  return RISKY.test(normalized) || RISKY_WORD.test(normalized);
}

/** Only a literal approved anchor, never arbitrary model navigation. */
export function allowedLink(raw: string, label: string): boolean {
  if (!nonEmpty(raw, 1024) || !nonEmpty(label, 160)) return false;
  try {
    const url = new URL(raw);
    // Query/fragment can hide state-changing parameters and credentials. Don't
    // silently rewrite the destination or invoke page-supplied click handlers.
    if (!["https:", "http:"].includes(url.protocol) || !url.host || url.username || url.password ||
        raw.includes("?") || raw.includes("#") || url.href !== raw) return false;
    const path = decodeURIComponent(url.pathname);
    if (/[?#;%\\]/.test(path) || INVISIBLE_CONTROLS.test(path) ||
        /\.(?:zip|tar|dmg|pkg|exe|pdf|csv|docx?|xlsx?|pptx?|mobileconfig|gz|iso|app|sh|command|js)$/i.test(path)) return false;
    return !sensitive([label, url.hostname, path].join(" "));
  } catch {
    return false;
  }
}
