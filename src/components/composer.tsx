"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { Status, TextButton } from "./ui";

export const MAX_CHARS = 2_000; // same cap as the API

// Enter sends, Shift+Enter adds a line. Enter while an input method is
// composing (Hindi, Tamil keyboards) picks the word instead of sending.
// Without a key the box stays visible and keeps what's typed; Send opens the
// key popup instead of sending. Nothing is sent until there's a key.
export function Composer({ onSend, autoFocus, noKey, onNeedKey }: { onSend: (body: string) => void; autoFocus?: boolean; noKey?: boolean; onNeedKey?: () => void }) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const over = text.length > MAX_CHARS;
  const empty = text.trim().length === 0;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  function send() {
    if (empty || over) return;
    if (noKey) {
      onNeedKey?.();
      return;
    }
    onSend(text.trim());
    setText("");
    ref.current?.focus();
  }

  // One soft filled shape: the text and a round send button inside it. Enter
  // sends, as in any chat app, so the keyboard hint is for screen readers only.
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className="shrink-0 px-4 pb-4 pt-2 sm:px-6"
    >
      {noKey && (
        <p className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-x-2 gap-y-1 px-4 text-xs text-text-2">
          <Status tone="warn">No key</Status>
          <span>Chat uses your own OpenRouter key. Past chats, leads and tickets still open.</span>
          <TextButton type="button" onClick={onNeedKey}>
            Add key
          </TextButton>
        </p>
      )}
      <label htmlFor={id} className="sr-only">
        Message
      </label>
      <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl bg-fill py-1.5 pl-4 pr-1.5 has-[textarea:focus-visible]:outline-1 has-[textarea:focus-visible]:outline-purple has-[textarea:focus-visible]:outline-solid">
        <textarea
          id={id}
          ref={ref}
          rows={1}
          value={text}
          autoFocus={autoFocus}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="Write as the contact…"
          aria-describedby={`${id}-hint`}
          aria-invalid={over || undefined}
          className="block max-h-40 min-h-8 w-full resize-none bg-transparent py-1.5 text-md leading-5 text-text placeholder:text-text-3 focus-visible:outline-none"
        />
        <button
          type="submit"
          disabled={empty || over}
          aria-label={noKey ? "Add a key to send" : "Send"}
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white text-black disabled:cursor-not-allowed disabled:bg-raised disabled:text-text-3"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
            <path d="M7 12V2M7 2L2.5 6.5M7 2l4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <p id={`${id}-hint`} className="sr-only">
        Enter to send, Shift+Enter for a new line.
      </p>
      {text.length > MAX_CHARS - 200 && (
        <p className={over ? "mx-auto mt-1.5 max-w-3xl px-4 text-right text-2xs text-bad" : "mx-auto mt-1.5 max-w-3xl px-4 text-right text-2xs text-text-3"}>
          {text.length}/{MAX_CHARS}
          {over && " · too long"}
        </p>
      )}
    </form>
  );
}
