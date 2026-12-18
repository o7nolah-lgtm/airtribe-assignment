"use client";

import { useCallback, useEffect, useState } from "react";
import { APP_NAME } from "@/lib/app";
import { modelLabel, useKeyStore } from "@/lib/client/key-store";
import { ChatPane } from "./chat-pane";
import { ConversationList } from "./conversation-list";
import { KeyDialog } from "./key-dialog";
import { Nav } from "./nav";
import { Welcome } from "./welcome";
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

  // No bar across the top: the app name, model and key sit in the chat list
  // column, so the only lines on screen are the ones between the columns.
  return (
    <div className="flex h-dvh">
      <nav aria-label="Chat list" className={cx("min-h-0 w-full shrink-0 flex-col border-r border-line bg-panel md:flex md:w-[280px]", chat ? "hidden" : "flex")}>
        <p className="shrink-0 px-5 pt-4 text-sm font-medium text-text-2">{APP_NAME}</p>
        <div className="shrink-0 px-2 pt-2">
          <Nav current="/" />
        </div>
        <ConversationList selectedId={chat} onSelect={(id) => open(id)} refreshToken={listToken} onOpenKey={openKey} />
        <KeyStatus onOpenKey={openKey} />
      </nav>
      <main className={cx("min-h-0 min-w-0 flex-1 md:flex", chat ? "flex" : "hidden")}>
        {chat ? (
          <ChatPane key={chat} conversationId={chat} onOpenKey={openKey} onTurn={refreshList} onBack={() => open(null)} />
        ) : (
          <div className="flex flex-1 items-center justify-center overflow-y-auto p-8">
            <Welcome onOpened={(id) => { open(id); refreshList(); }} onOpenKey={openKey} />
          </div>
        )}
      </main>
      <KeyDialog open={keyOpen} onClose={() => setKeyOpen(false)} />
    </div>
  );
}

function KeyStatus({ onOpenKey }: { onOpenKey: () => void }) {
  const store = useKeyStore();
  const [tone, words] =
    store.status.kind === "error"
      ? (["bad", store.status.title] as const)
      : store.key
        ? (["ok", "Key checked"] as const)
        : (["warn", "No key"] as const);
  return (
    <div aria-label="Model and key" className="m-3 mt-2 flex shrink-0 items-center gap-3 rounded-lg bg-fill py-2.5 pl-3.5 pr-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate font-mono text-2xs text-text-2" title={modelLabel(store.model)}>
          {modelLabel(store.model)}
        </span>
        <Status tone={tone}>
          <span className="truncate">{words}</span>
        </Status>
      </div>
      <OutlineButton onClick={onOpenKey} aria-haspopup="dialog">
        {store.key ? "Change key" : "Add key"}
      </OutlineButton>
    </div>
  );
}
