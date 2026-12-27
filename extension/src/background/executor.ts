// The caller supplies only full-page attachments of this turn, already scoped
// to the owning Safari profile. There is no active-tab or window fallback.
import type { ToolResult } from "../shared/protocol";
import { allowedLink, parseCommand } from "./policy";

export interface ExecutionContext {
  pages: { tabId: number; docId: string; url: string; text: string }[];
  signal: AbortSignal;
  rpc(tabId: number, request: any): Promise<any>;
  approve(request: { summary: string; reason: string; host?: string; value?: string }): Promise<boolean>;
  openLink(tabId: number, url: string): Promise<void>;
}

const text = (value: string, isError = false): ToolResult =>
  ({ content: [{ type: "text", text: value }], isError });

function findInExcerpt(excerpt: string, query: string) {
  const matches: string[] = [];
  const term = query.toLowerCase();
  for (const line of excerpt.split("\n")) {
    const i = line.toLowerCase().indexOf(term);
    if (i < 0) continue;
    matches.push(line.slice(Math.max(0, i - 70), i + term.length + 70));
    if (matches.length === 8) break;
  }
  return text(matches.length ? matches.join("\n") : "공유한 범위에서 찾지 못했습니다.");
}

export async function executeTool(name: string, args: unknown, ctx: ExecutionContext): Promise<ToolResult> {
  const { signal } = ctx;
  const stopped = () => { if (signal.aborted) throw new Error("중지됨"); };
  try {
    stopped();
    const { tabId, command } = parseCommand(name, args);
    const matches = ctx.pages.filter(p => p.tabId === tabId);
    if (matches.length !== 1) return text("이 요청에 탭의 페이지 본문이 첨부되지 않았습니다.", true);
    const { docId, url, text: excerpt } = matches[0];
    const source = new URL(url);
    if (!/^https?:$/.test(source.protocol) || !docId || !excerpt) return text("이 탭에 접근할 수 없습니다.", true);
    const rpc = async (op: string, body: Record<string, unknown> = {}) => {
      stopped();
      const result = await ctx.rpc(tabId, { op, docId, ...body });
      stopped();
      return result;
    };
    if (command.name === "find") {
      if (await rpc("validate") !== true) throw new Error();
      return findInExcerpt(excerpt, command.query);
    }
    if (command.name === "scroll") {
      if (await rpc("scroll", { direction: command.direction }) !== true) throw new Error();
      return text("첨부한 페이지를 스크롤했습니다.");
    }

    // No change happens at prepare time. Only the isolated world retains the
    // target identity and draft. Both approval and commit use that same ticket.
    const proposal = await rpc("prepare", { command, excerpt });
    if (!proposal || typeof proposal.ticket !== "string" || !proposal.ticket ||
        typeof proposal.label !== "string" || !proposal.label) throw new Error();
    const { ticket, label, href } = proposal;
    const opening = command.name === "open_link";
    if (opening && (typeof href !== "string" || !allowedLink(href, label))) throw new Error();
    let consumed = false;
    try {
      const allow = await ctx.approve({
        host: source.host,
        summary: opening ? `탭 ${tabId} · ‘${label}’ 링크 열기` : `탭 ${tabId} · ‘${label}’에 초안 입력`,
        reason: opening ? "아래 주소를 새 탭에서 한 번 엽니다." :
          "빈 입력란에 아래 내용을 채웁니다. 제출하지 않지만 사이트에서 입력한 내용을 읽거나 저장할 수 있습니다.",
        value: opening ? href : command.text,
      });
      stopped();
      if (allow !== true) return text("사용자가 거절했거나 승인이 만료되었습니다. 다시 시도하지 마세요.", true);
      const result = await rpc("perform", { ticket });
      consumed = true;
      if (opening) {
        if (result?.href !== href) throw new Error();
        stopped();
        await ctx.openLink(tabId, href);
        return text("승인한 링크를 새 탭에서 열었습니다.");
      }
      if (result !== true) throw new Error();
      return text("승인한 초안을 입력했습니다. 제출하지 않았습니다.");
    } finally {
      // Cleanup must not require a live run. The document also expires tickets.
      if (!consumed) void ctx.rpc(tabId, { op: "discard", docId, ticket }).catch(() => {});
    }
  } catch {
    // Browser errors can mention full URLs. Never relay them to the model.
    return text(signal.aborted ? "작업을 중지했습니다." :
      "작업이 차단되었습니다. 첨부한 탭과 대상을 다시 확인하세요. 자동으로 재시도하지 마세요.", true);
  }
}
