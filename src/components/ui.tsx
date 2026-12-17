// Small shared pieces. Square corners, 1px lines, no shadows.

import type { ButtonHTMLAttributes, ReactNode } from "react";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export { cx };

// The one main action on a screen, as on airtribe.live: white, black text, a
// lavender block with a chevron, and a thin white frame 2px outside it.
// Disabled (e.g. Send with nothing typed): a quiet outline instead.
export function MainButton({ children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const off = !!rest.disabled;
  return (
    <button
      {...rest}
      className={cx(
        "inline-flex h-9 shrink-0 items-stretch text-sm font-medium",
        off
          ? "cursor-not-allowed border border-field bg-transparent text-text-3"
          : "bg-white text-black outline outline-1 outline-offset-2 outline-white focus-visible:outline-2 focus-visible:outline-purple",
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
        "inline-flex h-8 shrink-0 items-center gap-1.5 border border-field px-2.5 text-sm text-text-2 hover:border-text-3 hover:text-text",
        "disabled:cursor-not-allowed disabled:border-line disabled:text-text-3",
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
  return <span className={cx("inline-flex h-5 items-center border border-line px-1.5 text-2xs text-text-2", className)}>{children}</span>;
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
      className="flex shrink-0 items-center justify-center rounded-full border border-line bg-panel-2 text-2xs font-medium text-text-2"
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
  return <span aria-hidden className={cx("block bg-panel-2", className)} />;
}
