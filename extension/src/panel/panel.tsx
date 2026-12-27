import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { BackgroundToPanel, PanelToBackground } from "../shared/protocol";
import { App, Progress } from "./App";
import { listenForPanelKey } from "../shared/shortcut";
import "./panel.css";

declare const browser: any;

const token = location.hash.slice(1);
let port: any;
let reconnect: number;
let timeout: number;

function send(message: PanelToBackground) {
  // Never retry a turn or approval after losing the background.
  try { port.postMessage(message); }
  catch { port?.disconnect(); }
}

function Panel() {
  const [snapshot, setSnapshot] = useState<BackgroundToPanel>();
  const [stalled, setStalled] = useState(false);
  const [welcome, setWelcome] = useState(false);
  useEffect(() => listenForPanelKey(() => send({ type: "close_panel" })), []);
  useEffect(() => {
    let disposed = false;
    let attempts = 0;
    function connect() {
      if (disposed) return;
      if (!token || window.parent === window) { setStalled(true); return; }
      if (!attempts) timeout = window.setTimeout(() => setStalled(true), 8000);
      try {
        const current = browser.runtime.connect({ name: "luma-panel:" + token });
        port = current;
        current.onMessage.addListener((m: BackgroundToPanel) => {
          if (m?.type !== "state" || current !== port || disposed) return;
          attempts = 0;
          clearTimeout(timeout);
          setStalled(false);
          setSnapshot(m);
        });
        current.onDisconnect.addListener(() => {
          if (current !== port || disposed) return;
          port = undefined;
          setSnapshot(undefined);
          if (++attempts > 3) setStalled(true);
          else reconnect = window.setTimeout(connect, attempts * 450);
        });
        send({ type: "init" });
      } catch { setStalled(true); }
    }
    connect();
    return () => {
      disposed = true;
      clearTimeout(timeout);
      clearTimeout(reconnect);
      port?.disconnect();
    };
  }, []);
  useEffect(() => {
    // This flag is the panel's only persistent storage. No account information.
    const change = (changes: any, area: string) => {
      if (area === "local" && changes.lumaPlanWelcomed?.newValue) setWelcome(false);
    };
    browser.storage.onChanged.addListener(change);
    browser.storage.local.get("lumaPlanWelcomed")
      .then((data: any) => setWelcome(!data.lumaPlanWelcomed))
      .catch(() => setWelcome(true));
    return () => browser.storage.onChanged.removeListener(change);
  }, []);
  if (!snapshot) return stalled
    ? <div className="empty">패널을 열 수 없습니다. 페이지를 새로고침한 뒤 도구 막대에서 GPT for Safari를 다시 여세요.</div>
    : <Progress label="GPT for Safari에 연결하는 중" />;
  return <App s={snapshot.state} tab={snapshot.tab} send={send} welcome={welcome} acknowledge={() => {
    setWelcome(false);
    browser.storage.local.set({lumaPlanWelcomed: true}).catch(() => {});
  }} />;
}

createRoot(document.getElementById("root")!).render(<Panel />);
