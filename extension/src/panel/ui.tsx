import React, { useId, useLayoutEffect, useRef } from "react";
import type { PanelToBackground, TabChoice } from "../shared/protocol";

export type Send = (message: PanelToBackground) => void;

// Orbit's 20-point line icons, with a matching set for the tab controls.
const icons = {
  edit: "M9 4H5.5A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16h9a1.5 1.5 0 0 0 1.5-1.5V11M14.2 3.3a1.5 1.5 0 0 1 2.1 2.1L10 11.7 7.5 12.5l.8-2.5z",
  clock: "M3.6 10a6.4 6.4 0 1 0 1.9-4.5M3.3 3.6v3h3M10 6.6V10l2.4 1.5",
  close: "M5 5l10 10M15 5 5 15",
  back: "M12 4.5L6.5 10l5.5 5.5",
  chevron: "M5 8l5 5 5-5",
  enter: "M6 14l8-8M6 6h8v8",
  up: "M10 16V4.5M5 9.5L10 4.5l5 5",
  down: "M10 4v11.5M5 10.5l5 5 5-5",
  check: "M4 10.5l4 4L16 6.5",
  screenshot: "M2 7h3.5L7 4h6l1.5 3H18v10H2zM13 11.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  page: "M11.5 3H6A1.5 1.5 0 0 0 4.5 4.5v11A1.5 1.5 0 0 0 6 17h8a1.5 1.5 0 0 0 1.5-1.5V7l-4-4ZM11.5 3v4h4M7.5 10H12m-4.5 3h3",
  selection: "M7.5 4.5H4v3M12.5 4.5H16v3M7.5 15.5H4v-3M12.5 15.5H16v-3M7 8h6M7 11.5h4",
  tabs: "M3 12V5a2 2 0 0 1 2-2h8M8 6.5h7.5A1.5 1.5 0 0 1 17 8v7.5a1.5 1.5 0 0 1-1.5 1.5H8a1.5 1.5 0 0 1-1.5-1.5V8A1.5 1.5 0 0 1 8 6.5ZM7 10h10",
  trash: "M3.5 5.5h13M8 5.5V3.4h4v2.1m-6.8 0 .8 11h8l.8-11M8.5 9v4.5m3-4.5v4.5",
  copy: "M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7m2-6h5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z",
  settings: "M3 6h3m4 0h7M3 14h7m4 0h3M6 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0m4 8a2 2 0 1 0 4 0 2 2 0 0 0-4 0",
  dock: "M4.5 3.5h11A1.5 1.5 0 0 1 17 5v10a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 15V5a1.5 1.5 0 0 1 1.5-1.5ZM11 4v12",
  overlay: "M7 14H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v3m-6 0h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z",
  shield: "M10 3l5.5 2v4.3c0 3.5-2.4 6.2-5.5 7.7-3.1-1.5-5.5-4.2-5.5-7.7V5zM7.6 10l1.7 1.7 3.2-3.4",
  search: "M9 3a6 6 0 1 0 0 12A6 6 0 0 0 9 3M13.5 13.5 17 17",
  stop: "M6 4h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
};
export type SymbolName = keyof typeof icons;

export function Icon({ name, size = 18 }: { name: SymbolName; size?: number }) {
  return <svg viewBox="0 0 20 20" width={size} height={size} fill={name === "stop" ? "currentColor" : "none"}
    stroke="currentColor" strokeWidth={name === "up" ? 2 : 1.55} strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true"><path d={icons[name]} /></svg>;
}

export function IconButton({ name, label, ...props }: {
  name: SymbolName; label: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="icon-btn" aria-label={label} title={label} {...props}><Icon name={name} /></button>;
}

export function Usage() {
  return <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">사용량 관리<Icon name="enter" size={13} /></a>;
}

export function titleOf(tab: TabChoice) {
  return tab.title || tab.url || `탭 ${tab.tabId}`;
}

// Native dialogs trap Tab navigation and put their siblings in the inert subtree.
export function Dialog({ title, cancel, children }: {
  title: string; cancel: () => void; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={e => { e.preventDefault(); cancel(); }}>
    <h2 id={id}>{title}</h2>
    {children}
  </dialog>;
}
