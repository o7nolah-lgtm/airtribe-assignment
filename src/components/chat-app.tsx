"use client";

import { useCallback, useEffect, useState } from "react";
import { APP_NAME } from "@/lib/app";
import { modelLabel, modelShort, useKeyStore } from "@/lib/client/key-store";
import { ChatPane } from "./chat-pane";
import { ConversationList } from "./conversation-list";
import { KeyDialog } from "./key-dialog";
import { cx, OutlineButton, Status } from "./ui";

// The open chat lives in the URL (?c=<id>), so reload and the back button
// work. On mobile the list and the chat are separate screens.
function readChat(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("c");
}

export function ChatApp() {
  const [chat, setChat] = useState<string | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [listToken, setListToken] = useState(0);

  useEffect(() => {
    // The URL is only readable after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setChat(readChat());
    const onPop = () => setChat(readChat());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const open = useCallback((id: string | null) => {
    const url = id ? `?c=${id}` : window.location.pathname;
    window.history.pushState(null, "", url);
    setChat(id);
  }, []);

  const refreshList = useCallback(() => setListToken((n) => n + 1), []);
  const openKey = useCallback(() => setKeyOpen(true), []);

  return (
    <div className="flex h-dvh flex-col">
      <TopBar onOpenKey={openKey} />
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Chats" className={cx("min-h-0 w-full shrink-0 border-r border-line bg-panel md:flex md:w-[264px]", chat ? "hidden" : "flex")}>
          <ConversationList selectedId={chat} onSelect={(id) => open(id)} refreshToken={listToken} />
        </nav>
        <main className={cx("min-h-0 min-w-0 flex-1 md:flex", chat ? "flex" : "hidden")}>
          {chat ? (
            <ChatPane key={chat} conversationId={chat} onOpenKey={openKey} onTurn={refreshList} onBack={() => open(null)} />
          ) : (
            <div className="flex flex-1 items-center justify-center p-8">
              <p className="max-w-xs text-center text-sm text-text-2">Pick a chat, or start one with a phone number.</p>
            </div>
          )}
        </main>
      </div>
      <KeyDialog open={keyOpen} onClose={() => setKeyOpen(false)} />
    </div>
  );
}

function TopBar({ onOpenKey }: { onOpenKey: () => void }) {
  const store = useKeyStore();
  // Full words from 640px; shorter ones on a phone so nothing is cut off.
  const [tone, long, short] =
    store.status.kind === "error"
      ? (["bad", store.status.title, "Key error"] as const)
      : store.key
        ? (["ok", "Key checked", "Key ok"] as const)
        : (["warn", "No key", "No key"] as const);
  return (
    <header className="flex h-13 shrink-0 items-center gap-3 border-b border-line bg-bg px-3 sm:gap-4 sm:px-4">
      <span className="shrink-0 whitespace-nowrap text-sm font-semibold leading-none text-text sm:text-md">{APP_NAME}</span>
      <span aria-hidden className="hidden h-4 w-px bg-line sm:block" />
      <span className="hidden text-xs leading-none text-text-2 sm:inline">Chat</span>
      <span className="flex-1" />
      <div className="flex shrink-0 items-center gap-3 whitespace-nowrap leading-none sm:gap-4" aria-label="Model and key">
        <span className="flex items-center gap-1.5 text-xs text-text-3">
          <span className="hidden sm:inline">Model</span>
          <span className="hidden font-mono text-text-2 sm:inline">{modelLabel(store.model)}</span>
          <span className="font-mono text-2xs text-text-2 sm:hidden">{modelShort(store.model)}</span>
        </span>
        <span aria-hidden className="hidden h-4 w-px bg-line sm:block" />
        <Status tone={tone}>
          <span className="hidden sm:inline">{long}</span>
          <span className="sm:hidden">{short}</span>
        </Status>
      </div>
      <OutlineButton onClick={onOpenKey} aria-haspopup="dialog">
        {store.key ? "Change key" : "Add key"}
      </OutlineButton>
    </header>
  );
}
