import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PanelState, Source, TabChoice, TabPanelState } from "../shared/protocol";
import { modelChoice, requestIntent } from "../shared/intent";
import { Dialog, Icon, IconButton, titleOf, Usage, type Send } from "./ui";

const starters = [
  { icon: "page", label: "이 페이지 요약하기", prompt: "이 페이지의 핵심을 세 문장으로 요약해 주세요." },
  { icon: "selection", label: "선택한 문장 설명하기", prompt: "선택한 문장을 쉽게 설명해 주세요." },
  { icon: "tabs", label: "여러 탭 비교하기", prompt: "첨부한 탭들의 공통점과 차이점을 표로 비교해 주세요." },
] as const;
type Starter = (typeof starters)[number];

const effortNames: Record<string, string> = {
  low: "낮음", medium: "중간", high: "높음", xhigh: "매우 높음", max: "최대",
};

function ModelPicker({ s, send, close }: { s: PanelState; send: Send; close: () => void }) {
  const provider = s.providers[0];
  const [choice, setChoice] = useState(() => modelChoice(provider, s.model, s.effort));
  const { model, effort } = choice;
  return <Dialog title="모델 및 추론 강도" cancel={close}>
    <div className="model-options" role="group" aria-label="모델">
      {provider.models.map(m => <button key={m.id} aria-pressed={model.id === m.id}
        onClick={() => setChoice(modelChoice(provider, m.id, effort))}>{m.name}</button>)}
    </div>
    <div className="effort-options" role="group" aria-label="추론 강도">
      <strong>추론 강도</strong>
      {model.efforts.map(level => <button key={level} aria-pressed={level === effort}
        onClick={() => setChoice({ model, effort: level })}>
        {effortNames[level]}{level === effort && <Icon name="check" size={16} />}
      </button>)}
    </div>
    <div className="dialog-actions">
      <button onClick={close}>취소</button>
      <button className="primary" onClick={() => { send({ type: "model", model: model.id, effort }); close(); }}>적용</button>
    </div>
  </Dialog>;
}

function Preview({ source, expand }: { source: Source; expand?: boolean }) {
  return <details className="preview" open={expand}>
    <summary>
      <bdi>{titleOf(source)}</bdi>
      <small>{source.kind === "screenshot" ? (source.partial ? "부분 캡처" : "현재 탭 화면 캡처") :
        (source.kind === "selection" ? "선택한 내용" : "페이지 본문") + " · " + source.text.length.toLocaleString("ko-KR") + "자"}
        {source.truncated && <strong> · 일부만 포함</strong>}
      </small>
    </summary>
    <div className="preview-url" dir="ltr">{source.url}</div>
    {source.kind === "screenshot" ? <img src={source.imageURL} alt="공유할 화면 캡처" /> :
      <div className="excerpt" tabIndex={0} dir="auto">{source.text}</div>}
  </details>;
}

function Attachments({ sources, send }: { sources: Source[]; send: Send }) {
  const [previewId, show] = useState<string>();
  const selected = sources.find(source => source.id === previewId);
  const chips = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = chips.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [sources.at(-1)?.id]);
  return <div className="chips" aria-label="전송할 자료" aria-live="polite" ref={chips}>
    {sources.map(s => <div className="chip" key={s.id}>
      <button type="button" className="chip-label" title={titleOf(s) + " 미리보기"} onClick={() => show(s.id)}>
        {s.partial ? <img className="crop-thumb" src={s.imageURL} alt="" /> : <Icon name={s.kind} size={16} />}
        {s.active && s.kind === "page" && <small>현재 탭</small>}
        <bdi className="ellipsis">{s.partial ? "부분 캡처" : s.kind === "selection" ? "“" + s.text + "”" : titleOf(s)}</bdi>
        {s.truncated && <small>일부</small>}
      </button>
      <IconButton name="close" label={(s.partial ? "부분 캡처" : s.kind === "selection" ? "선택한 문장 " + s.text.slice(0, 32) : titleOf(s)) + " 첨부 취소"}
        onClick={() => send({ type: "remove_source", id: s.id })} />
    </div>)}
    {selected && <Dialog title="첨부 내용 미리보기" cancel={() => show(undefined)}>
      <Preview source={selected} expand />
      <div className="dialog-actions">
        <button onClick={() => { show(undefined); send({ type: "remove_source", id: selected.id }); }}>첨부 취소</button>
        <button className="primary" onClick={() => show(undefined)}>닫기</button>
      </div>
    </Dialog>}
  </div>;
}

interface Mention { start: number; end: number; query: string }

// Match only the word at the insertion point. Don't hijack an email address.
export function mentionAt(text: string, end: number): Mention | null {
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(text.slice(0, end));
  return match ? { start: end - match[1].length - 1, end, query: match[1] } : null;
}

export function Composer({ s, tab, send, initial }: {
  s: PanelState; tab: TabPanelState; send: Send; initial: boolean;
}) {
  // A background snapshot can be older than the keystroke currently composing.
  // Keep the local edit until the background acknowledges it or starts a turn.
  const [edit, setEdit] = useState<string | null>(null);
  const text = edit ?? tab.draft;
  const [picker, setPicker] = useState<Mention | null>(null);
  const [active, setActive] = useState(0);
  const [showModels, setShowModels] = useState(false);
  const [pending, setPending] = useState<PanelState | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const composer = useRef<HTMLElement>(null);
  const initialFocus = useRef(tab.restoreFocus || new URLSearchParams(location.search).get("focus") === "1");
  const limit = s.sources.length >= 5;
  const intent = requestIntent(text, s.sources, s.omitted);
  const hasCrop = s.sources.some(a => a.partial);
  const hasPage = s.sources.some(a => a.active && a.kind === "page");
  const hasPrompt = text.trim().length > 0;
  const busy = s.running || !!pending || !!s.capturing;
  const tabs = picker ? s.tabs.filter(t =>
    !s.sources.some(a => a.kind === "page" && a.tabId === t.tabId) &&
    (titleOf(t) + " " + t.url).toLowerCase().includes(picker.query.toLowerCase())
  ) : [];
  const selected = Math.max(0, Math.min(active, tabs.length - 1));
  const provider = s.providers[0];
  const { model, effort } = modelChoice(provider, s.model, s.effort);
  const sourceIds = s.sources.map(source => source.id);

  function change(value: string) {
    setEdit(value);
    send({ type: "draft", text: value });
  }
  function startPicker(mention: Mention | null) {
    if (mention && !picker) send({ type: "list_tabs" });
    setPicker(mention);
    setActive(0);
  }
  function choose(tab: TabChoice) {
    if (!picker) return;
    const { start, end } = picker;
    if (start !== end) change(text.slice(0, start) + text.slice(end));
    setPicker(null);
    send({ type: "attach", kind: "page", tabId: tab.tabId });
    input.current?.focus();
    requestAnimationFrame(() => input.current?.setSelectionRange(start, start));
  }

  useLayoutEffect(() => {
    const area = input.current!;
    area.style.height = "0";
    area.style.height = area.scrollHeight + "px";
  }, [text]);
  useEffect(() => {
    if (initialFocus.current) input.current?.focus();
  }, []);
  function startQuestion(starter: Starter) {
    if (!hasPrompt) change(starter.prompt);
    if (starter.icon === "tabs") {
      const point = hasPrompt ? text.length : starter.prompt.length;
      startPicker({ start: point, end: point, query: "" });
    } else if (!s.sources.some(a => a.kind === starter.icon && a.active)) {
      send({ type: "attach", kind: starter.icon });
    }
    input.current?.focus();
  }
  useEffect(() => {
    if (edit === tab.draft) setEdit(null);
  }, [edit, tab.draft]);
  useEffect(() => {
    if (!pending || s === pending) return;
    if (s.running) setEdit(null);
    if (s.running || s.error) setPending(null);
  }, [s, pending]);
  useEffect(() => {
    if (!picker) return;
    const dismiss = (event: Event) => {
      if (!composer.current?.contains(event.target as Node)) setPicker(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [!!picker]);
  useEffect(() => {
    if (picker) document.getElementById("choice-" + selected)?.scrollIntoView?.({ block: "nearest" });
  }, [selected, picker]);

  function submit() {
    if (busy || !hasPrompt || !model || !effort) return;
    setPicker(null);
    setPending(s);
    if (s.error) send({ type: "dismiss_error" });
    send({ type: "send", text: text.trim(), sourceIds, model: model.id, effort });
  }
  function key(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    // WebKit sometimes clears isComposing before Hangul's commit keydown.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (picker) {
      if (event.key === "Escape") {
        event.preventDefault();
        setPicker(null);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (tabs.length) setActive((selected + (event.key === "ArrowDown" ? 1 : -1) + tabs.length) % tabs.length);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (tabs[selected]) choose(tabs[selected]);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) submit();
    }
  }
  const tabPicker = picker && <section className="tab-picker">
      <div className="picker-head">
        <strong>탭 첨부</strong>
        <button onClick={() => send({ type: "list_tabs" })}>새로고침</button>
        <IconButton name="close" label="탭 목록 닫기" onClick={() => setPicker(null)} />
      </div>
      <div role="listbox" aria-label="열린 탭" id="choices">
        {tabs.map((t, i) => <button key={t.tabId} type="button" role="option" id={"choice-" + i} aria-selected={i === selected}
          onPointerDown={e => e.preventDefault()} onClick={() => choose(t)}>
          <Icon name="page" />
          <span>
            <bdi className="ellipsis">{titleOf(t)}</bdi>
            <small className="ellipsis" dir="ltr">{t.url || "이 탭에서 GPT for Safari를 열어 접근 허용"}</small>
          </span>
          {t.active && <small>현재 탭</small>}
        </button>)}
      </div>
      {!tabs.length && <p>첨부할 탭이 없습니다. 다른 탭에서 GPT for Safari를 열어 접근을 허용한 뒤 새로고침하세요.</p>}
    </section>;
  return <main className={initial ? "composer first-query" : "composer"} ref={composer}>
    {initial && <h1>무엇을 도와드릴까요?</h1>}
    {!initial && tabPicker}
    <div className="composer-box">
      {s.sources.length > 0 && <Attachments sources={s.sources} send={send} />}
      <textarea aria-label="질문" placeholder="ChatGPT에게 물어보세요" ref={input} rows={1}
        maxLength={10000} readOnly={!!pending} value={text} onKeyDown={key}
        aria-controls={picker ? "choices" : undefined} aria-autocomplete="list"
        aria-activedescendant={picker && tabs.length ? "choice-" + selected : undefined}
        onChange={event => {
          const { value, selectionStart } = event.currentTarget;
          change(value);
          startPicker(limit || busy ? null : mentionAt(value, selectionStart));
        }}
        onFocus={() => send({ type: "focus_state", focused: true })}
        onBlur={() => send({ type: "focus_state", focused: false })} />
      <div className="composer-bar">
        <IconButton name="page" label={hasPage ? "현재 페이지 본문 다시 읽기" : "현재 페이지 본문 첨부"} disabled={busy || (limit && !hasPage)}
          onClick={() => { setPicker(null); send({ type: "attach", kind: "page" }); }} />
        <IconButton name="selection" label="선택한 내용 첨부" disabled={busy || limit}
          onClick={() => { setPicker(null); send({ type: "attach", kind: "selection" }); }} />
        <IconButton name="screenshot" label={hasCrop ? "부분 캡처 다시 찍기" : "부분 캡처"}
          disabled={busy || (limit && !hasCrop)}
          onClick={() => { setPicker(null); send({ type: "capture_region" }); }} />
        <button className="icon-btn at" disabled={busy || limit} aria-label="열린 탭 첨부" title="열린 탭 첨부"
          aria-expanded={!!picker} onClick={() => {
            const end = input.current?.selectionStart ?? text.length;
            startPicker(picker ? null : { start: end, end, query: "" });
            input.current?.focus();
          }}>@</button>
        {model && effort ? <button className="model" title="모델 및 추론 강도" aria-haspopup="dialog"
          disabled={busy} onClick={() => { setPicker(null); setShowModels(true); }}>
          <span className="ellipsis">{model.name}</span><span>{effortNames[effort]}</span>
          <Icon name="chevron" size={14} />
        </button> : <span className="space" />}
        {s.running ? <IconButton className="send stop" name="stop" label="응답 및 작업 중지" onClick={() => send({ type: "cancel" })} />
          : <IconButton className="send" name="up" label="OpenAI에 보내기"
              disabled={!hasPrompt || busy || !effort} onClick={submit} />}
      </div>
    </div>
    {initial && <div className="suggestions">
      {tabPicker || <div className="starters">
        {starters.map(starter => <button key={starter.icon} disabled={busy || limit}
          onClick={() => startQuestion(starter)}>
          <Icon name={starter.icon} size={18} />
          <span>{starter.label}</span>
          <Icon name="enter" size={15} />
        </button>)}
      </div>}
    </div>}
    {s.selectionHelp && <div role="status" className="disclosure">페이지에서 문장을 드래그하면 여기에 추가됩니다.</div>}
    {(!effort || text.length >= 9500 || limit || intent.needed) && <div className="disclosure">
      {text.length >= 9500 && <span>{text.length.toLocaleString("ko-KR")} / 10,000자 · </span>}
      {limit && <span>최대 5개까지 첨부할 수 있습니다. </span>}
      {!effort ? "GPT for Safari Mac 앱을 업데이트하고 다시 열어 주세요." :
        intent.needed === "screenshot" ? "현재 탭 화면 캡처 포함" :
        intent.needed === "page" ? "현재 페이지 본문 포함" :
        intent.needed === "selection" ? "선택한 내용 포함" : null}
    </div>}
    <div className="plan-line">
      <span>ChatGPT 플랜 사용 중</span><Usage />
    </div>
    {showModels && <ModelPicker s={s} send={send} close={() => setShowModels(false)} />}
  </main>;
}
