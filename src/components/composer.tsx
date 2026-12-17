"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { MainButton } from "./ui";

export const MAX_CHARS = 2_000; // same cap as the API

// Enter sends, Shift+Enter adds a line. Enter while an input method is
// composing (Hindi, Tamil keyboards) picks the word instead of sending.
export function Composer({ onSend, autoFocus }: { onSend: (body: string) => void; autoFocus?: boolean }) {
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
    onSend(text.trim());
    setText("");
    ref.current?.focus();
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className="flex items-end gap-2 border-t border-line bg-panel p-3"
    >
      <label htmlFor={id} className="sr-only">
        Message
      </label>
      <div className="flex min-w-0 flex-1 flex-col">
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
          className="block max-h-40 min-h-9 w-full resize-none border border-field bg-bg px-3 py-[7px] text-md leading-5 text-text placeholder:text-text-3 focus:border-purple focus-visible:outline-none"
        />
        <p id={`${id}-hint`} className="mt-1 flex justify-between text-2xs text-text-3">
          <span>Enter to send · Shift+Enter for a new line</span>
          {text.length > MAX_CHARS - 200 && (
            <span className={over ? "text-bad" : undefined}>
              {text.length}/{MAX_CHARS}
              {over && " · too long"}
            </span>
          )}
        </p>
      </div>
      <MainButton type="submit" disabled={empty || over} className="mb-5">
        Send
      </MainButton>
    </form>
  );
}
