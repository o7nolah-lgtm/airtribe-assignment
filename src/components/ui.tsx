// Small shared pieces. Soft corners, filled shapes, no outlines except on
// secondary buttons, no shadows.

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export { cx };

// The one main action on a screen, as on airtribe.live: white, black text and
// a lavender block with a chevron. Same height and corners as every other
// button. Disabled: a quiet outline instead.
export function MainButton({ children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const off = !!rest.disabled;
  return (
    <button
      {...rest}
      className={cx(
        "inline-flex h-9 shrink-0 items-stretch overflow-hidden rounded-md text-sm font-medium",
        off
          ? "cursor-not-allowed border border-field bg-transparent text-text-3"
          : "bg-white text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple",
        className,
      )}
    >
      <span className="flex items-center px-3.5">{children}</span>
      <span aria-hidden className={cx("flex w-8 items-center justify-center", off ? "border-l border-field" : "bg-lavender")}>
        <Chevron />
      </span>
    </button>
  );
}

const Chevron = () => (
  <svg width="8" height="12" viewBox="0 0 8 12" fill="none" aria-hidden>
    <path d="M1.5 1L6.5 6L1.5 11" stroke="currentColor" strokeWidth="1.6" />
  </svg>
);

export function OutlineButton({ children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={cx(
        "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line px-3.5 text-sm text-text-2 hover:border-field hover:text-text",
        "disabled:cursor-not-allowed disabled:text-text-3 disabled:hover:border-line",
        className,
      )}
    >
      {children}
    </button>
  );
}

// Plain text button for small links ("Retry", "Why").
export function TextButton({ children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className={cx("text-xs text-text-2 underline decoration-field underline-offset-2 hover:text-text", className)}>
      {children}
    </button>
  );
}

// A status colour is always next to a word.
export function Status({ tone, children }: { tone: "ok" | "warn" | "bad" | "none"; children: ReactNode }) {
  const dot = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", none: "bg-text-3" }[tone];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-text-2">
      <span aria-hidden className={cx("size-1.5 rounded-full", dot)} />
      {children}
    </span>
  );
}

export function Tag({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx("inline-flex h-5 items-center rounded-sm bg-fill px-1.5 text-2xs text-text-2", className)}>{children}</span>;
}

// Initials, or a person icon when we don't have a name yet.
export function Avatar({ name, size = 32 }: { name: string | null; size?: number }) {
  const initials = name
    ?.split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-full bg-raised text-2xs font-medium text-text-2"
    >
      {initials || (
        <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="5.5" r="2.75" stroke="currentColor" strokeWidth="1.2" />
          <path d="M2.75 14c.6-2.9 2.7-4.5 5.25-4.5s4.65 1.6 5.25 4.5" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      )}
    </span>
  );
}

export const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

// For the times centred between message groups: "Today, 11:35",
// "Yesterday, 09:02", "17 Dec, 18:40".
export function dayTime(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  const day =
    d.toDateString() === now.toDateString()
      ? "Today"
      : d.toDateString() === y.toDateString()
        ? "Yesterday"
        : d.toLocaleDateString([], { day: "numeric", month: "short" });
  return `${day}, ${time(iso)}`;
}

export function relativeDay(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return time(iso);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cx("skeleton block rounded-md bg-fill", className)} />;
}

// Plays a one-off motion class again, e.g. the shake on a second wrong try.
export function replay(el: HTMLElement | null, cls: string) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth; // restart the animation
  el.classList.add(cls);
}

// Copies an id. The icon swaps to a check for a moment; screen readers hear
// "Copied". If the browser refuses, it says so instead.
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    timer.current = setTimeout(() => setState("idle"), 1500);
  }

  const swap = "col-start-1 row-start-1 transition-[opacity,transform] duration-150 ease-[var(--motion-ease)]";
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={label}
        title={state === "failed" ? "Couldn't copy" : label}
        className="grid size-6 place-items-center rounded-sm text-text-3 hover:bg-fill hover:text-text"
      >
        <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden className={cx(swap, state === "copied" ? "scale-75 opacity-0" : "opacity-100")}>
          <rect x="4" y="4" width="7.5" height="7.5" rx="1.5" stroke="currentColor" strokeWidth="1.2" />
          <path d="M8.5 2.5v-.25A1.25 1.25 0 0 0 7.25 1h-5A1.25 1.25 0 0 0 1 2.25v5A1.25 1.25 0 0 0 2.25 8.5h.25" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden className={cx(swap, "text-text", state === "copied" ? "opacity-100" : "scale-75 opacity-0")}>
          <path d="M2 6.75 5 9.5l6-6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <span role="status" className={state === "failed" ? "text-2xs text-text-3" : "sr-only"}>
        {state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : ""}
      </span>
    </span>
  );
}
