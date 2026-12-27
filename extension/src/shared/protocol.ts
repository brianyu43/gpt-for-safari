// Messages exchanged between the extension and the native helper (WebSocket),
// and between the panel UI and the background script (runtime Port).

export type ProviderId = "chatgpt";

export interface ModelInfo {
  id: string;
  name: string;
  efforts: string[];
  defaultEffort: string;
}

export interface ProviderStatus {
  id: ProviderId;
  name: string;
  available: boolean; // usable right now
  state: "ready" | "signed_out" | "not_installed" | "error" | "checking";
  detail?: string; // human readable status / fix instructions
  account?: string;
  models: ModelInfo[];
  defaultModel?: string;
}

export interface ToolResultContent {
  type: "text" | "image";
  text?: string;
  data?: string; // base64 for images
  mediaType?: string;
}

export interface ToolResult {
  content: ToolResultContent[];
  isError?: boolean;
}

export interface WebCitation {
  url: string;
  title: string;
  end?: number; // Unicode scalar offset within the text block
}

export type Block =
  | { type: "text"; text: string; webCitations?: WebCitation[] }
  | {
      type: "tool";
      id: string;
      name: string;
      summary: string;
      status: "running" | "done" | "error" | "denied";
      detail?: string;
    }
  | { type: "error"; text: string }
  /** A file attached to a user message (name and type only; the data isn't kept here). */
  | { type: "attachment"; name: string; detail?: string }
  | { type: "notice"; text: string };

export interface UIMessage {
  id: string;
  role: "user" | "assistant";
  blocks: Block[];
  createdAt: number;
}

export interface ConversationSummary {
  id: string;
  title: string;
  provider: ProviderId;
  model?: string;
  effort?: string;
  updatedAt: number;
  profileId?: string;
}

export interface Conversation extends ConversationSummary {
  messages: UIMessage[];
}

// Events streamed from helper for a running conversation.
export type ChatEvent =
  | { kind: "message_start"; messageId: string }
  | { kind: "text_delta"; messageId: string; text: string }
  | { kind: "web_citations"; messageId: string; citations: WebCitation[] }
  | { kind: "tool_start"; messageId: string; toolId: string; name: string; summary: string }
  | { kind: "tool_end"; messageId: string; toolId: string; status: "done" | "error" | "denied"; detail?: string }
  | { kind: "status"; text: string }
  | { kind: "error"; messageId?: string; text: string; code?: string }
  | { kind: "done"; messageId?: string; cancelled?: boolean };

export interface ApprovalRequest {
  id: string;
  conversationId: string;
  tool: string;
  summary: string;
  reason: string;
  host?: string;
  value?: string;
}

export type ConnectionState = "connecting" | "connected" | "helper_unavailable" | "error";
export interface TabChoice {
  tabId: number;
  title: string;
  url: string;
  active: boolean;
}
export interface Source extends TabChoice {
  id: string;
  kind: "page" | "selection" | "screenshot";
  imageURL?: string;
  partial?: boolean;
  text: string;
  truncated: boolean;
}
export interface PanelState {
  connection: ConnectionState;
  connectionDetail?: string;
  providers: ProviderStatus[];
  conversation: Conversation | null;
  conversations: ConversationSummary[];
  running: boolean;
  statusText?: string;
  approvals: ApprovalRequest[];
  error?: string;
  model?: string;
  effort?: string;
  overlay: boolean;
  tabs: TabChoice[];
  sources: Source[];
  capturing?: boolean;
  selectionHelp?: boolean;
  omitted?: Source["kind"][];
  citations: Record<string, TabChoice[]>;
}
export interface TabPanelState { draft: string; restoreFocus: boolean }
export type PanelToBackground =
  | { type: "init" | "cancel" | "new_conversation" | "chatgpt_signin" | "chatgpt_signout" |
      "refresh_providers" | "reconnect" | "close_panel" | "list_tabs" | "dismiss_error" | "capture_region" }
  | { type: "send"; text: string; sourceIds: string[]; model: string; effort: string }
  | { type: "draft"; text: string }
  | { type: "load_conversation" | "delete_conversation" | "remove_source"; id: string }
  | { type: "approval"; id: string; allow: boolean }
  | { type: "model"; model: string; effort: string }
  | { type: "overlay"; enabled: boolean }
  | { type: "attach"; kind: "page" | "selection"; tabId?: number }
  | { type: "switch_tab"; tabId: number }
  | { type: "focus_state"; focused: boolean };
export type BackgroundToPanel = { type: "state"; state: PanelState; tab: TabPanelState };
