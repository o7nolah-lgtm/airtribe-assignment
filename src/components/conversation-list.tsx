"use client";

import { useEffect, useId, useRef, useState } from "react";
import { api, type ConversationItem } from "@/lib/client/api";
import { CONTACTS } from "@/db/seed-data";
import { personas } from "@/lib/ui/personas";
import { Welcome } from "./welcome";
import { Avatar, cx, OutlineButton, relativeDay, replay, Skeleton, Status } from "./ui";

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; items: ConversationItem[] };

export function ConversationList(props: { selectedId: string | null; onSelect: (id: string) => void; refreshToken: number; onOpenKey: () => void }) {
  const { selectedId, onSelect, refreshToken, onOpenKey } = props;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  const [picking, setPicking] = useState(false);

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
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 px-5 pb-4 pt-5">
        <h1 className="flex items-baseline gap-2 font-serif text-[28px] leading-none text-text">
          Chats
          {load.kind === "ready" && <span className="font-mono text-2xs text-text-3">{load.items.length}</span>}
        </h1>
        <OutlineButton onClick={() => setPicking(true)} aria-haspopup="dialog">
          New chat
        </OutlineButton>
      </div>
      <ChatAsDialog
        open={picking}
        onClose={() => setPicking(false)}
        onOpened={(id) => {
          setPicking(false);
          onSelect(id);
        }}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {load.kind === "loading" && (
          <ul aria-label="Loading chats" className="flex flex-col">
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="flex gap-3 px-3 py-3">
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
          <div role="alert" className="flex flex-col items-start gap-2 px-3 py-6">
            <p className="text-sm text-text">Couldn&apos;t load chats.</p>
            <p className="text-xs text-text-2">{load.message}</p>
            <OutlineButton onClick={() => { setLoad({ kind: "loading" }); setRetry((n) => n + 1); }}>Try again</OutlineButton>
          </div>
        )}
        {load.kind === "ready" && load.items.length === 0 && (
          <>
            {/* On mobile the list is the first screen, so the welcome is here. */}
            <div className="flex justify-center px-3 py-8 md:hidden">
              <Welcome onOpened={onSelect} onOpenKey={onOpenKey} />
            </div>
            <div className="hidden px-3 py-6 md:block">
              <p className="text-sm text-text">No chats yet.</p>
              <p className="mt-1 text-xs text-text-2">Start one with New chat: pick who you are, as if they wrote to us on WhatsApp.</p>
            </div>
          </>
        )}
        {load.kind === "ready" && load.items.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {load.items.map((c) => (
              <li key={c.id}>
                <button
                  onClick={() => onSelect(c.id)}
                  aria-current={c.id === selectedId ? "true" : undefined}
                  className={cx(
                    "relative flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left focus-visible:outline-offset-[-2px]",
                    c.id === selectedId ? "bg-raised" : "hover:bg-fill",
                  )}
                >
                  {c.id === selectedId && <span aria-hidden className="absolute inset-y-3.5 left-0 w-[3px] rounded-full bg-purple" />}
                  <Avatar name={c.contact.name} size={36} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-baseline justify-between gap-2">
                      {c.contact.name ? (
                        <span className="truncate text-base font-medium text-text">{c.contact.name}</span>
                      ) : (
                        <span className="truncate font-mono text-sm text-text">{c.contact.phone}</span>
                      )}
                      <span className="shrink-0 font-mono text-2xs text-text-3">{relativeDay(c.lastMessageAt)}</span>
                    </span>
                    <span className="truncate text-sm text-text-3">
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


const PEOPLE = personas(CONTACTS);

// "Who do you want to chat as?": a new visitor, one of the seeded people, or
// anyone by phone number. The phone stands in for the WhatsApp number the
// message would come from; the bot never asks for it.
function ChatAsDialog({ open, onClose, onOpened }: { open: boolean; onClose: () => void; onOpened: (id: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState<string | null>(null); // the row or number being opened
  const [error, setError] = useState<{ where: "list" | "phone"; message: string } | null>(null);
  const ids = { title: useId(), phone: useId(), err: useId() };

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setPhone("");
      setError(null);
      setBusy(null);
      d.showModal();
      first.current?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);

  async function start(target: { phone: string } | { newVisitor: true }, who: string, where: "list" | "phone") {
    if (busy) return;
    setBusy(who);
    setError(null);
    const r = await api.open(target);
    setBusy(null);
    if (!r.ok) {
      setError({ where, message: r.error.message });
      // A wrong number: one shake, with the reason in text under the field.
      if (where === "phone") replay(row.current, "motion-shake");
      return;
    }
    onOpened(r.data.conversation.id);
  }

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby={ids.title} className="m-auto w-[min(460px,calc(100vw-24px))] rounded-xl bg-panel-2 p-0 text-text">
      <div className="flex max-h-[calc(100dvh-48px)] flex-col">
        <header className="flex shrink-0 items-center justify-between px-6 pb-2 pt-4">
          <h2 id={ids.title} className="text-md font-semibold">
            Who do you want to chat as?
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-2 grid size-8 place-items-center rounded-md text-text-3 hover:bg-fill hover:text-text">
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
              <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="min-h-0 overflow-y-auto px-3 pb-5">
          <PersonaRow ref={first} name="A new visitor" line="Someone we haven't talked to. Gets the next demo number." busy={busy === "new"} onClick={() => void start({ newVisitor: true }, "new", "list")} />
          {error?.where === "list" && (
            <p role="alert" className="px-3 pb-1 pt-2">
              <Status tone="bad">Couldn&apos;t open the chat: {error.message}</Status>
            </p>
          )}
          {(["enrolled", "visitor"] as const).map((g) => {
            const title = g === "enrolled" ? "Enrolled learners" : "Past visitors";
            return (
              <section key={g} aria-label={title} className="mt-4">
                <h3 className="px-3 pb-1 text-xs text-text-3">{title}</h3>
                {PEOPLE.filter((p) => p.group === g).map((p) => (
                  <PersonaRow key={p.phone} name={p.name} phone={p.phone} line={p.line} busy={busy === p.phone} onClick={() => void start({ phone: p.phone }, p.phone, "list")} />
                ))}
              </section>
            );
          })}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!phone.trim()) {
                setError({ where: "phone", message: "Enter a phone number." });
                replay(row.current, "motion-shake");
                return;
              }
              void start({ phone }, "phone", "phone");
            }}
            className="mt-4 flex flex-col gap-1.5 px-3"
          >
            <label htmlFor={ids.phone} className="text-xs text-text-3">
              Someone else, by phone number
            </label>
            <div ref={row} className="flex gap-2">
              <input
                id={ids.phone}
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (error?.where === "phone") setError(null);
                }}
                inputMode="tel"
                autoComplete="off"
                placeholder="e.g. 98765 43210"
                aria-invalid={error?.where === "phone" || undefined}
                aria-describedby={error?.where === "phone" ? ids.err : undefined}
                className="h-9 min-w-0 flex-1 rounded-md bg-fill px-3 font-mono text-xs text-text placeholder:text-text-3 focus-visible:outline-1 focus-visible:outline-offset-0"
              />
              <OutlineButton type="submit" disabled={busy !== null}>
                {busy === "phone" ? "Opening…" : "Start"}
              </OutlineButton>
            </div>
            {error?.where === "phone" && (
              <p id={ids.err} role="alert" className="text-xs text-text-2">
                <Status tone="bad">{error.message}</Status>
              </p>
            )}
          </form>
        </div>
      </div>
    </dialog>
  );
}

function PersonaRow(props: { ref?: React.Ref<HTMLButtonElement>; name: string | null; phone?: string; line: string; busy: boolean; onClick: () => void }) {
  const { ref, name, phone, line, busy, onClick } = props;
  return (
    <button ref={ref} type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-fill focus-visible:outline-offset-[-2px]">
      {phone ? (
        <Avatar name={name} size={32} />
      ) : (
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-purple text-white">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-sm font-medium text-text">{name ?? "No name yet"}</span>
          {phone && <span className="shrink-0 font-mono text-2xs text-text-3">{phone}</span>}
        </span>
        <span className="truncate text-xs text-text-3">{busy ? "Opening…" : line}</span>
      </span>
    </button>
  );
}
