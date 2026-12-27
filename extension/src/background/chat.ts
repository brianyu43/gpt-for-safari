import type { Block, ChatEvent, Conversation, UIMessage } from "../shared/protocol";

function findMessage(conv: Conversation, id: string): UIMessage {
  let m = conv.messages.find((x) => x.id === id);
  if (!m) {
    m = { id, role: "assistant", blocks: [], createdAt: Date.now() };
    conv.messages.push(m);
  }
  return m;
}

export function applyTo(conv: Conversation, ev: ChatEvent) {
  switch (ev.kind) {
    case "message_start":
      findMessage(conv, ev.messageId);
      break;
    case "text_delta": {
      const m = findMessage(conv, ev.messageId);
      const last = m.blocks[m.blocks.length - 1];
      if (last && last.type === "text") last.text += ev.text;
      else m.blocks.push({ type: "text", text: ev.text });
      break;
    }
    case "web_citations": {
      const last = findMessage(conv, ev.messageId).blocks.at(-1);
      if (last?.type === "text") last.webCitations = ev.citations;
      break;
    }
    case "tool_start": {
      const m = findMessage(conv, ev.messageId);
      m.blocks.push({ type: "tool", id: ev.toolId, name: ev.name, summary: ev.summary, status: "running" });
      break;
    }
    case "tool_end": {
      const m = findMessage(conv, ev.messageId);
      const b = m.blocks.find((x) => x.type === "tool" && x.id === ev.toolId) as Extract<Block, { type: "tool" }> | undefined;
      if (b) {
        b.status = ev.status;
        if (ev.detail) b.detail = ev.detail;
      }
      break;
    }
    case "status":
      break;
    case "error": {
      const m = ev.messageId ? findMessage(conv, ev.messageId) : conv.messages[conv.messages.length - 1];
      if (m && m.role === "assistant") m.blocks.push({ type: "error", text: ev.text });
      else conv.messages.push({ id: `err${Date.now()}`, role: "assistant", blocks: [{ type: "error", text: ev.text }], createdAt: Date.now() });
      break;
    }
    case "done":
      conv.updatedAt = Date.now();
      if (ev.cancelled && ev.messageId) {
        const m = findMessage(conv, ev.messageId);
        m.blocks.push({ type: "notice", text: "응답을 중지했습니다." });
      }
      break;
  }
}
