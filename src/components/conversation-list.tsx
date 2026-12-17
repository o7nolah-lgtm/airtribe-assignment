"use client";

import { useEffect, useId, useState } from "react";
import { api, type ConversationItem } from "@/lib/client/api";
import { Avatar, cx, OutlineButton, relativeDay, Skeleton } from "./ui";

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; items: ConversationItem[] };

export function ConversationList(props: { selectedId: string | null; onSelect: (id: string) => void; refreshToken: number }) {
  const { selectedId, onSelect, refreshToken } = props;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let live = true;
    // The open chat is always listed, even before its first message.
    api.list(selectedId).then((r) => {
      if (!live) return;
      setLoad(r.ok ? { kind: "ready", items: r.data.conversations } : { kind: "error", message: r.error.message });
    });
    return () => {
      live = false;
    };
  }, [refreshToken, retry, selectedId]);

  return (
    <div className="flex min-h-0 w-full flex-col">
      <div className="flex items-baseline justify-between px-4 pb-2 pt-4">
        <h1 className="font-serif text-[26px] leading-none text-text">Chats</h1>
        {load.kind === "ready" && <span className="font-mono text-2xs text-text-3">{load.items.length}</span>}
      </div>
      <NewChat onOpened={onSelect} />
      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line">
        {load.kind === "loading" && (
          <ul aria-label="Loading chats" className="flex flex-col">
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="flex gap-3 border-b border-line px-4 py-3">
                <Skeleton className="size-8 rounded-full" />
                <span className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-3 w-1/2" />
                  <Skeleton className="h-3 w-5/6" />
                </span>
              </li>
            ))}
          </ul>
        )}
        {load.kind === "error" && (
          <div role="alert" className="flex flex-col items-start gap-2 px-4 py-6">
            <p className="text-sm text-text">Couldn&apos;t load chats.</p>
            <p className="text-xs text-text-2">{load.message}</p>
            <OutlineButton onClick={() => { setLoad({ kind: "loading" }); setRetry((n) => n + 1); }}>Try again</OutlineButton>
          </div>
        )}
        {load.kind === "ready" && load.items.length === 0 && (
          <div className="px-4 py-6">
            <p className="text-sm text-text">No chats yet.</p>
            <p className="mt-1 text-xs text-text-2">Start one with a phone number above. It stands in for the contact writing to us on WhatsApp.</p>
          </div>
        )}
        {load.kind === "ready" && load.items.length > 0 && (
          <ul className="flex flex-col">
            {load.items.map((c) => (
              <li key={c.id}>
                <button
                  onClick={() => onSelect(c.id)}
                  aria-current={c.id === selectedId ? "true" : undefined}
                  className={cx(
                    "relative flex w-full items-center gap-3 border-b border-b-line py-3 pl-4 pr-4 text-left focus-visible:outline-offset-[-2px]",
                    c.id === selectedId ? "bg-panel-3" : "hover:bg-panel-2",
                  )}
                >
                  {c.id === selectedId && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-purple" />}
                  <Avatar name={c.contact.name} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-baseline justify-between gap-2">
                      {c.contact.name ? (
                        <span className="truncate text-sm font-medium text-text">{c.contact.name}</span>
                      ) : (
                        <span className="truncate font-mono text-xs text-text">{c.contact.phone}</span>
                      )}
                      <span className="shrink-0 font-mono text-2xs text-text-3">{relativeDay(c.lastMessageAt)}</span>
                    </span>
                    <span className="truncate text-xs text-text-3">
                      {c.lastMessage === null
                        ? "No messages yet"
                        : `${c.lastMessage.failed ? "Not sent: " : c.lastMessage.role === "bot" ? "Bot: " : ""}${c.lastMessage.body}`}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// Opens a chat as a contact. The phone stands in for the WhatsApp number the
// message would come from; the bot never asks for it.
function NewChat({ onOpened }: { onOpened: (id: string) => void }) {
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  async function open(e: React.FormEvent) {
    e.preventDefault();
    if (!phone.trim()) {
      setError("Enter the contact's phone number.");
      return;
    }
    setBusy(true);
    setError(null);
    const r = await api.open(phone);
    setBusy(false);
    if (!r.ok) {
      setError(r.error.message);
      return;
    }
    setPhone("");
    onOpened(r.data.conversation.id);
  }

  return (
    <form onSubmit={open} className="flex flex-col gap-1.5 px-4 pb-3">
      <label htmlFor={id} className="text-2xs text-text-3">
        New chat as a contact
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          inputMode="tel"
          autoComplete="off"
          placeholder="Phone, e.g. 99900 00001"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-err` : undefined}
          className="h-8 min-w-0 flex-1 border border-field bg-bg px-2 font-mono text-xs text-text placeholder:text-text-3 focus:border-purple focus-visible:outline-none"
        />
        <OutlineButton type="submit" disabled={busy}>
          {busy ? "Opening…" : "Start"}
        </OutlineButton>
      </div>
      {error && (
        <p id={`${id}-err`} role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
    </form>
  );
}
