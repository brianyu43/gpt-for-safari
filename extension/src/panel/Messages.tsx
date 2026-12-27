import React, { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Block, PanelState, UIMessage, WebCitation } from "../shared/protocol";
import { renderMarkdown, webSources } from "./markdown";
import { Icon, IconButton, titleOf, Usage, type Send } from "./ui";

function Markdown({ text, citations }: { text: string; citations?: WebCitation[] }) {
  const html = useMemo(() => renderMarkdown(text, citations), [text, citations]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} onClick={async event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-copy]");
    if (!button) return;
    const code = button.closest(".code")?.querySelector("code")?.textContent;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      button.textContent = "복사됨";
    } catch { button.textContent = "복사할 수 없음"; }
    window.setTimeout(() => { button.textContent = "복사"; }, 1500);
  }} />;
}

function Copy({ text }: { text: string }) {
  const [status, setStatus] = useState("");
  return <button className="copy-answer" onClick={async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("복사됨");
    } catch { setStatus("텍스트를 선택해 복사하세요"); }
    window.setTimeout(() => setStatus(""), 2000);
  }}><Icon name={status === "복사됨" ? "check" : "copy"} size={15} />{status || "복사"}</button>;
}

function Step({ block }: { block: Extract<Block, {type:"tool"}> }) {
  const status = {running:"진행 중",done:"완료",denied:"거절됨",error:"실패"}[block.status];
  return <div className={"tool " + block.status}>
    <Icon name={block.status === "done" ? "check" : "clock"} size={14} />
    <span>{block.summary || block.name}</span><small>{status}</small>
  </div>;
}

// Keep previously streamed Markdown stable when the background publishes deltas.
const Message = memo(function Message({ message, live }: { message: UIMessage; live: boolean }) {
  const text = message.blocks.map(b => b.type === "text" ? b.text : "").join("\n").trim();
  const sources = webSources(message.blocks.flatMap(b => b.type === "text" ? b.webCitations ?? [] : []));
  return <article className={"message " + message.role} aria-label={message.role === "user" ? "나" : "ChatGPT"}>
    {message.blocks.map((block, i) => {
      switch (block.type) {
        case "text": return message.role === "user"
          ? <div key={i} className="bubble" dir="auto">{block.text}</div>
          : <Markdown key={i} text={block.text} citations={block.webCitations} />;
        case "error": return <div className="error" role="alert" key={i}>{block.text}<Usage /></div>;
        case "notice": return <p className="note" key={i}>{block.text}</p>;
        case "attachment": return <span key={i} className="note"><Icon name="page" size={14} /> <bdi>{block.name}</bdi></span>;
        case "tool": return <Step key={block.id} block={block} />;
      }
    })}
    {message.role === "assistant" && sources.size > 0 && <details className="web-sources">
      <summary>웹 출처 {sources.size}개</summary>
      {[...sources.values()].map(source =>
        <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" title={source.title}>
          <span><bdi className="ellipsis">{source.title}</bdi><small><bdi>{source.host}</bdi></small></span>
          <Icon name="enter" size={14} />
        </a>)}
    </details>}
    {message.role === "assistant" && text && !live && <Copy text={text} />}
  </article>;
}, (a, b) => a.live === b.live && a.message.id === b.message.id &&
  JSON.stringify(a.message.blocks) === JSON.stringify(b.message.blocks));

export function Messages({ s, send }: { s: PanelState; send: Send }) {
  const messages = s.conversation?.messages ?? [];
  const log = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const newestQuestion = [...messages].reverse().find(m => m.role === "user")?.id;
  useLayoutEffect(() => { setFollowing(true); }, [newestQuestion, s.conversation?.id]);
  useLayoutEffect(() => {
    if (following) log.current!.scrollTop = log.current!.scrollHeight;
  }, [following, messages, s.statusText, s.running]);

  return <div className="transcript">
    <div className="messages scroll" ref={log} tabIndex={0} role="log" aria-label="대화 내용" aria-busy={s.running}
      onScroll={e => {
        const el = e.currentTarget;
        setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
      }}>
      {messages.map((message, index) => {
        const tabs = s.citations[message.id] ?? [];
        return <div key={message.id} className="turn">
          <Message message={message} live={s.running && index === messages.length - 1} />
          {tabs.length > 0 && <div className="citations">
            <small>참고한 탭</small>
            {tabs.map((tab, i) => <button key={i} title={titleOf(tab)} onClick={() => send({type: "switch_tab", tabId: tab.tabId})}>
              <bdi className="ellipsis">{titleOf(tab)}</bdi><Icon name="enter" size={14} />
            </button>)}
          </div>}
        </div>;
      })}
      {s.running && <div className="progress" role="status"><span className="pulse" />{s.statusText || "응답 생성 중"}</div>}
    </div>
    {!following && <IconButton className="scroll-end" label="최신 메시지로 이동" name="down" onClick={() => setFollowing(true)} />}
  </div>;
}
