"use client";

import { useEffect, useState } from "react";
import type { Notice } from "@/lib/ui/toasts";

const SHOW_MS = 4_000;
const LEAVE_MS = 120; // matches --motion-fast

// Small notes that a lead or ticket was created. They sit in a corner, never
// cover the message box, and go by themselves; nothing waits for them.
export function Toasts({ notices, onDone }: { notices: Notice[]; onDone: (id: string) => void }) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-24 z-50 flex flex-col items-center gap-2 md:inset-x-auto md:bottom-4 md:right-4 md:items-end"
    >
      {notices.map((n) => (
        <Toast key={n.id} notice={n} onDone={() => onDone(n.id)} />
      ))}
    </div>
  );
}

function Toast({ notice, onDone }: { notice: Notice; onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const a = setTimeout(() => setLeaving(true), SHOW_MS);
    const b = setTimeout(onDone, SHOW_MS + LEAVE_MS);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
    // Timers start once per toast.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      role="status"
      className={`pointer-events-auto flex items-center gap-3 rounded-lg bg-raised py-2 pl-3.5 pr-1.5 text-sm text-text ${leaving ? "motion-toast-out" : "motion-toast-in"}`}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-ok" />
      {notice.text}
      <button type="button" onClick={onDone} aria-label="Dismiss" className="grid size-6 place-items-center rounded-sm text-text-3 hover:bg-fill hover:text-text">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
