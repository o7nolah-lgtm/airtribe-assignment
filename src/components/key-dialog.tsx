"use client";

import { useEffect, useId, useRef, useState } from "react";
import { api, type Ui } from "@/lib/client/api";
import { llmHeaders, useKeyStore } from "@/lib/client/key-store";
import { FREE_MODEL, MODELS, type ModelId } from "@/lib/llm/config";
import { cx, MainButton, OutlineButton, replay, Status, TextButton } from "./ui";

type Check =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "connected" } //  saved; the popup stays open to show it
  | { kind: "failed"; steps: { key: boolean; model: boolean }; ui: Ui };

// Where people make a key. Both /keys and /settings/keys land on the same page.
const KEYS_URL = "https://openrouter.ai/settings/keys";

export function KeyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useKeyStore();
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const keyRow = useRef<HTMLDivElement>(null);
  const [key, setKey] = useState("");
  const [model, setModel] = useState<ModelId>(store.model);
  const [show, setShow] = useState(false);
  const [check, setCheck] = useState<Check>({ kind: "idle" });
  const ids = { title: useId(), key: useId(), help: useId(), result: useId() };

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setKey(store.key ?? "");
      setModel(store.model);
      setCheck({ kind: "idle" });
      setShow(false);
      d.showModal();
      // Start in the key field, not on a button.
      input.current?.focus();
    }
    if (!open && d.open) d.close();
    // Only when it opens: typing must not be reset by store updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The key itself was the problem: one shake, with the reason in text below.
  function fail(next: Extract<Check, { kind: "failed" }>) {
    setCheck(next);
    if (!next.steps.key) replay(keyRow.current, "motion-shake");
  }

  async function test(e: React.FormEvent) {
    e.preventDefault();
    const k = key.trim();
    if (!k) {
      fail({ kind: "failed", steps: { key: false, model: false }, ui: { title: "Paste your key first", body: "It starts with sk-or-.", offerFreeModel: false } });
      return;
    }
    setCheck({ kind: "testing" });
    const r = await api.testKey(llmHeaders({ key: k, model }));
    if (!r.ok) {
      fail({ kind: "failed", steps: { key: false, model: false }, ui: r.error.ui ?? { title: "Couldn't test the key", body: r.error.message, offerFreeModel: false } });
      return;
    }
    if (!r.data.ok) {
      fail({ kind: "failed", steps: r.data.steps, ui: r.data.error.ui });
      return;
    }
    store.setKey(k, model);
    setCheck({ kind: "connected" });
  }

  const reset = () => {
    if (check.kind === "failed" || check.kind === "connected") setCheck({ kind: "idle" });
  };
  const testing = check.kind === "testing";
  const connected = check.kind === "connected";
  const keyFailed = check.kind === "failed" && !check.steps.key;

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby={ids.title}
      className="m-auto w-[min(460px,calc(100vw-24px))] rounded-xl bg-panel-2 p-0 text-text"
    >
      <form onSubmit={test} className="flex flex-col gap-6 p-6">
        <header className="-mr-2 -mt-2 flex items-center justify-between">
          <h2 id={ids.title} className="text-md font-semibold">
            OpenRouter key
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid size-8 place-items-center rounded-md text-text-3 hover:bg-fill hover:text-text">
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
              <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between">
            <label htmlFor={ids.key} className="text-xs text-text-2">
              API key
            </label>
            <a href={KEYS_URL} target="_blank" rel="noreferrer" className="text-xs text-text-2 underline decoration-text-3 underline-offset-2 hover:text-text">
              Get a key<span className="sr-only"> on OpenRouter (opens in a new tab)</span> ↗
            </a>
          </div>
          {/* One soft filled field; show/hide is an eye inside it. */}
          <div
            ref={keyRow}
            className="flex h-10 items-center rounded-lg bg-fill pl-3 pr-1 has-[input:focus-visible]:outline-1 has-[input:focus-visible]:outline-purple has-[input:focus-visible]:outline-solid"
          >
            <input
              ref={input}
              id={ids.key}
              type={show ? "text" : "password"}
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                reset();
              }}
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-or-v1-…"
              aria-describedby={`${ids.help} ${ids.result}`}
              aria-invalid={keyFailed || undefined}
              className="h-full min-w-0 flex-1 bg-transparent font-mono text-xs text-text placeholder:text-text-3 focus-visible:outline-none"
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              aria-label={show ? "Hide key" : "Show key"}
              aria-pressed={show}
              className="grid size-8 shrink-0 place-items-center rounded-md text-text-3 hover:bg-raised hover:text-text"
            >
              <Eye off={show} />
            </button>
          </div>
          <p id={ids.help} className="text-xs text-text-3 [text-wrap:pretty]">
            Kept in this tab only and sent with each chat request. Never saved on our server.
          </p>
        </div>

        {/* One list, no boxes: the chosen model gets a soft fill and a purple check. */}
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-2 text-xs text-text-2">Model</legend>
          {MODELS.map((m) => {
            const on = model === m.id;
            return (
              <label
                key={m.id}
                className={cx(
                  "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5",
                  "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-purple has-[:focus-visible]:outline-solid",
                  on ? "bg-fill" : "hover:bg-fill/60",
                )}
              >
                <input
                  type="radio"
                  name="model"
                  value={m.id}
                  checked={on}
                  onChange={() => {
                    setModel(m.id);
                    reset();
                  }}
                  className="sr-only"
                />
                <span className="min-w-0 flex-1 truncate text-sm">
                  <span className={on ? "text-text" : "text-text-2"}>{m.label}</span>
                  <span className="text-text-3">, {m.blurb}</span>
                </span>
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden className={cx("shrink-0 text-purple", !on && "invisible")}>
                  <path d="M2.5 7.25 5.5 10.25 11.5 3.75" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </label>
            );
          })}
        </fieldset>

        {/* One slot: idle, testing, connected or failed swap in place. */}
        <div id={ids.result} aria-live="polite" className="-mt-1">
          {check.kind === "idle" && (
            <p key="idle" className="motion-in text-xs text-text-3">
              Test &amp; save checks the key, then makes one short call to the model.
            </p>
          )}
          {testing && (
            <p key="testing" className="motion-in flex flex-wrap items-center gap-x-2 text-xs text-text-2">
              <Status tone="none">Testing</Status>
              Checking the key, then one short call to the model…
            </p>
          )}
          {connected && (
            <div key="connected" className="motion-in flex flex-col gap-1.5 rounded-lg bg-fill px-3.5 py-3">
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <Status tone="ok">Key valid</Status>
                <Status tone="ok">Model answered</Status>
              </div>
              <p className="text-sm text-text">Connected. Saved in this tab, you can chat now.</p>
            </div>
          )}
          {check.kind === "failed" && (
            <div key="failed" className="motion-in flex flex-col gap-1.5 rounded-lg bg-fill px-3.5 py-3">
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <Status tone={check.steps.key ? "ok" : "bad"}>{check.steps.key ? "Key valid" : key.trim() ? "Key not accepted" : "No key"}</Status>
                {check.steps.key && <Status tone="bad">Model didn&apos;t answer</Status>}
              </div>
              <p className="text-sm text-text">{check.ui.title}</p>
              <p className="text-xs text-text-2">{check.ui.body}</p>
              {check.ui.offerFreeModel && model !== FREE_MODEL && (
                <OutlineButton
                  type="button"
                  className="mt-1 self-start"
                  onClick={() => {
                    setModel(FREE_MODEL);
                    setCheck({ kind: "idle" });
                  }}
                >
                  Use the free model instead
                </OutlineButton>
              )}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-2">
          <div>
            {store.key && (
              <TextButton
                type="button"
                onClick={() => {
                  store.clear();
                  onClose();
                }}
              >
                Remove key
              </TextButton>
            )}
          </div>
          <div className="flex gap-2">
            {!connected && (
              <OutlineButton type="button" onClick={onClose}>
                Cancel
              </OutlineButton>
            )}
            {/* One element throughout, so focus stays on it when it turns into Done. */}
            <MainButton type={connected ? "button" : "submit"} onClick={connected ? onClose : undefined} disabled={testing}>
              {testing ? "Testing…" : connected ? "Done" : "Test & save"}
            </MainButton>
          </div>
        </footer>
      </form>
    </dialog>
  );
}

function Eye({ off }: { off: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.3" />
      {off && <path d="M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />}
    </svg>
  );
}
