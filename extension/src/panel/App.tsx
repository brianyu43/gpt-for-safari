import React, { useEffect, useState } from "react";
import type { ApprovalRequest, ConversationSummary, PanelState, TabPanelState } from "../shared/protocol";
import { Composer } from "./Composer";
import { Messages } from "./Messages";
import { Dialog, Icon, IconButton, Usage, type Send } from "./ui";

type View = "chat" | "settings" | "history";
type Props = { s: PanelState; send: Send };

function Header({ s, send, view, show }: Props & { view: View; show: (v: View) => void }) {
  const locked = s.running || !s.providers[0]?.available || s.connection !== "connected";
  return <header>
    {view === "chat" ? <>
      <strong className="brand">GPT for Safari</strong>
      <span className="space" />
      <IconButton name="clock" label="대화 기록" disabled={locked} onClick={() => show("history")} />
      <IconButton name="edit" label="새 대화" disabled={locked} onClick={() => send({ type: "new_conversation" })} />
      <IconButton name="settings" label="설정" disabled={s.running} onClick={() => show("settings")} />
    </> : <>
      <IconButton name="back" label="대화로 돌아가기" onClick={() => show("chat")} />
      <strong>{view === "settings" ? "설정" : "대화 기록"}</strong>
      <span className="space" />
    </>}
    <span className="separator" />
    <IconButton name={s.overlay ? "dock" : "overlay"} label={s.overlay ? "페이지 옆에 표시" : "페이지 위에 겹쳐 표시"}
      onClick={() => send({ type: "overlay", enabled: !s.overlay })} />
  </header>;
}

function History({ s, send, close }: Props & { close: () => void }) {
  const [query, filter] = useState("");
  const [deleting, ask] = useState<ConversationSummary>();
  const conversations = s.conversations.filter(c => c.title.toLowerCase().includes(query.trim().toLowerCase()));
  return <main className="scroll history">
    <div className="search">
      <Icon name="search" />
      <input type="search" placeholder="대화 제목 검색" aria-label="대화 제목 검색" value={query} onChange={e => filter(e.target.value)} />
    </div>
    <p className="note">이 Mac의 현재 계정과 Safari 프로필에 저장한 대화입니다.</p>
    {!conversations.length && <div className="empty">{s.conversations.length ? "일치하는 대화가 없습니다." : "저장한 대화가 없습니다."}</div>}
    {conversations.map(c => <div key={c.id} className={"history-item" + (c.id === s.conversation?.id ? " current" : "")}>
      <button className="load" onClick={() => { send({ type: "load_conversation", id: c.id }); close(); }}>
        <bdi className="ellipsis">{c.title || "새 대화"}</bdi>
        <small>{new Date(c.updatedAt).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" })}</small>
      </button>
      <IconButton name="trash" label={c.title + " 삭제"} onClick={() => ask(c)} />
    </div>)}
    {deleting && <Dialog title="대화를 삭제할까요?" cancel={() => ask(undefined)}>
      <p>이 Mac에서 ‘<bdi>{deleting.title}</bdi>’ 대화를 삭제합니다. 삭제한 대화는 복구할 수 없습니다.</p>
      <div className="dialog-actions">
        <button onClick={() => ask(undefined)}>취소</button>
        <button className="destructive" onClick={() => {
          send({ type: "delete_conversation", id: deleting.id });
          ask(undefined);
        }}>삭제</button>
      </div>
    </Dialog>}
  </main>;
}

function SignIn({ send }: { send: Send }) {
  return <button className="sign-in" onClick={() => send({ type: "chatgpt_signin" })}>Continue with ChatGPT</button>;
}

function Settings({ s, send }: Props) {
  const p = s.providers[0];
  const connected = s.connection === "connected";
  return <main className="scroll settings">
    <section>
      <h2>ChatGPT 계정</h2>
      {p?.account && <strong><bdi>{p.account}</bdi></strong>}
      <p>{p?.available ? "ChatGPT 플랜 사용 중" : p?.detail || "계정 연결 상태를 확인하세요."}</p>
      {connected && p?.state !== "checking" && <div className="account-buttons">
        {p?.available || p?.account ?
          <button onClick={() => send({ type: "chatgpt_signout" })}>로그아웃</button> : <SignIn send={send} />}
        <Usage />
      </div>}
      <p className="note">GPT for Safari는 무료입니다. 지원되는 요청에는 ChatGPT 플랜 사용량 또는 사용을 허용한 크레딧이 적용됩니다.</p>
    </section>
    <section>
      <h2>페이지와 대화</h2>
      <p>패널을 열면 현재 탭의 본문이 첨부됩니다. 문장을 드래그하거나 카메라 버튼으로 화면 일부를 선택하세요. 첨부를 누르면 미리 볼 수 있고 ×로 뺄 수 있습니다.</p>
      <p>자료는 질문을 보낼 때만 OpenAI로 전송합니다. “화면 캡처해 줘”라고 요청하면 부분 캡처가 없을 때 보이는 화면 전체를 보냅니다. 링크 열기와 입력은 매번 승인이 필요합니다.</p>
      <p>질문과 답변은 이 Mac에 저장합니다. 첨부 원문은 따로 저장하지 않지만 답변에 일부 내용이 남을 수 있습니다. 대화 기록에서 개별 대화를 삭제할 수 있습니다.</p>
      <p>사이트 접근 권한은 Safari 설정의 확장 프로그램에서 변경하세요.</p>
    </section>
    <section>
      <h2>GPT for Safari 앱</h2>
      <p>{connected ? "이 Mac과 연결됨" : s.connectionDetail || "연결 상태를 확인하세요."}</p>
      <button onClick={() => send({ type: connected ? "refresh_providers" : "reconnect" })}>
        {connected ? "계정 상태 새로고침" : "다시 연결"}
      </button>
    </section>
  </main>;
}

export function Progress({ label }: { label: string }) {
  return <div className="progress center" role="status"><span className="pulse" />{label}</div>;
}

function Welcome({ s, send }: Props) {
  const provider = s.providers[0];
  const connected = s.connection === "connected";
  const checking = s.connection === "connecting" || (connected && (!provider || provider.state === "checking"));
  if (checking) return <Progress label={provider?.detail || "GPT for Safari에 연결하는 중"} />;
  return <main className="welcome scroll">
    <div className="welcome-content">
      {!connected ? <>
        <h1>GPT for Safari 앱에 연결할 수 없습니다</h1>
        <p>{s.connectionDetail || "이 Mac에서 GPT for Safari 앱을 연 다음 다시 연결하세요."}</p>
        <button className="primary" onClick={() => send({type:"reconnect"})}>다시 연결</button>
      </> : <>
        <h1>{provider?.state === "error" ? "계정 연결을 확인해 주세요" : "Safari에서 ChatGPT와 대화하기"}</h1>
        <p>{provider?.detail && provider.state !== "signed_out" ? provider.detail :
          "지금 읽는 페이지를 요약하고 여러 탭을 한곳에서 비교하세요."}</p>
        <SignIn send={send} />
        {provider?.state === "error" && <div className="account-buttons"><Usage /><button onClick={() => send({ type: "refresh_providers" })}>다시 확인</button></div>}
        <p className="note">로그인 후 플랜 사용을 허용하면 ChatGPT 플랜 또는 크레딧으로 질문할 수 있습니다. GPT for Safari의 대화 기록은 이 Mac에만 저장합니다.</p>
      </>}
    </div>
  </main>;
}

function Approval({ approval, send }: { approval: ApprovalRequest; send: Send }) {
  const [decided, setDecided] = useState(false);
  function decide(allow: boolean) {
    if (decided) return;
    setDecided(true);
    send({type: "approval", id: approval.id, allow});
  }
  return <Dialog title="이 작업을 허용할까요?" cancel={() => decide(false)}>
    {approval.host && <div className="host" dir="ltr"><Icon name="shield" /> <bdi>{approval.host}</bdi></div>}
    <p><bdi>{approval.summary}</bdi></p>
    {approval.value !== undefined && <div className="excerpt" tabIndex={0} dir="auto">{approval.value}</div>}
    <p className="note">{approval.reason}</p>
    <div className="dialog-actions approval-buttons">
      <button disabled={decided} onClick={() => decide(false)}>거절</button>
      <button disabled={decided} onClick={() => send({type:"cancel"})}>작업 중지</button>
      <button disabled={decided} className="primary" onClick={e => {
        if (e.isTrusted && document.visibilityState === "visible" && document.hasFocus()) decide(true);
      }}>한 번 허용</button>
    </div>
  </Dialog>;
}

export function App({ s, tab, send, welcome, acknowledge }: Props & {
  tab: TabPanelState; welcome: boolean; acknowledge: () => void;
}) {
  const [view, show] = useState<View>("chat");
  const ready = s.connection === "connected" && !!s.providers[0]?.available;
  const hasThread = !!s.conversation?.messages.length || s.running;
  const [composerKey, reset] = useState(0);
  const approval = s.approvals[0];

  useEffect(() => {
    if ((!ready && view === "history") || s.running) show("chat");
  }, [ready, s.running, view]);
  return <div className="app">
    <Header s={s} send={msg => {
      if (msg.type === "new_conversation") reset(key => key + 1);
      send(msg);
    }} view={view} show={show} />
    {view === "settings" ? <Settings s={s} send={send} /> :
      view === "history" && ready ? <History s={s} send={send} close={() => show("chat")} /> :
      !ready ? <Welcome s={s} send={send} /> : hasThread ? <Messages s={s} send={send} /> : null}
    {s.error && <div className="error banner" role="alert">
      <span>{s.error}</span><IconButton name="close" label="오류 닫기" onClick={() => send({ type: "dismiss_error" })} />
    </div>}
    {ready && view === "chat" && <Composer key={composerKey} s={s} tab={tab} send={send} initial={!hasThread} />}
    {approval && ready && <Approval key={approval.id} approval={approval} send={send} />}
    {ready && welcome && !approval && <Dialog title="ChatGPT 플랜을 사용합니다" cancel={acknowledge}>
      <p>GPT for Safari에서 보낸 질문은 ChatGPT 플랜의 사용 한도에 포함됩니다. 허용한 경우 크레딧도 사용할 수 있습니다. ChatGPT 설정에서 앱별 사용량을 관리하세요.</p>
      <Usage />
      <div className="dialog-actions"><button className="primary" onClick={acknowledge}>확인</button></div>
    </Dialog>}
  </div>;
}
