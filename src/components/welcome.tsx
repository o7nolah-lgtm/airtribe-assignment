"use client";

// The first screen: who to chat as, in one click. Arjun and Riya are seeded
// demo contacts (src/db/seed-data.ts).

import { useState } from "react";
import { api } from "@/lib/client/api";
import { useKeyStore } from "@/lib/client/key-store";
import { Avatar, cx, MainButton, Status } from "./ui";

const CHOICES = [
  { id: "new", name: "New visitor", line: "Become a lead", who: { newVisitor: true } as const },
  { id: "arjun", name: "Arjun, enrolled learner", line: "Report a problem", who: { phone: "+919990000001" } },
  { id: "riya", name: "Riya, past visitor", line: "Continue where she left off", who: { phone: "+919990000011" } },
];

export function Welcome({ onOpened, onOpenKey, className }: { onOpened: (id: string) => void; onOpenKey: () => void; className?: string }) {
  const store = useKeyStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function start(c: (typeof CHOICES)[number]) {
    if (busy) return;
    setBusy(c.id);
    setError(null);
    const r = await api.open(c.who);
    setBusy(null);
    if (r.ok) onOpened(r.data.conversation.id);
    else setError(r.error.message);
  }

  return (
    <div className={cx("flex w-full max-w-sm flex-col gap-6", className)}>
      <div className="flex flex-col gap-2 text-center">
        <h2 className="font-serif text-[28px] leading-none text-text">Try the Airtribe assistant</h2>
        <p className="text-sm text-text-2">Pick who you are, then chat like you would on WhatsApp</p>
      </div>
      <ul className="flex flex-col gap-1.5">
        {CHOICES.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => void start(c)}
              disabled={busy !== null}
              className="flex w-full items-center gap-3 rounded-lg bg-fill px-3.5 py-3 text-left hover:bg-raised focus-visible:outline-offset-[-2px] disabled:cursor-wait"
            >
              {c.id === "new" ? (
                <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-purple text-white">
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                    <path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                </span>
              ) : (
                <Avatar name={c.name.split(",")[0]!} size={36} />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base font-medium text-text">{c.name}</span>
                <span className="truncate text-sm text-text-3">{busy === c.id ? "Opening…" : c.line}</span>
              </span>
              <span aria-hidden className="text-text-3">›</span>
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-center">
          <Status tone="bad">Couldn&apos;t open the chat: {error}</Status>
        </p>
      )}
      {!store.key && (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-fill py-2.5 pl-3.5 pr-2.5">
          <Status tone="warn">You&apos;ll need an OpenRouter key</Status>
          <MainButton onClick={onOpenKey} aria-haspopup="dialog">
            Add key
          </MainButton>
        </div>
      )}
    </div>
  );
}
