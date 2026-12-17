"use client";

import { useEffect, useId, useRef, useState } from "react";
import { api, type Ui } from "@/lib/client/api";
import { llmHeaders, useKeyStore } from "@/lib/client/key-store";
import { FREE_MODEL, MODELS, type ModelId } from "@/lib/llm/config";
import { cx, MainButton, OutlineButton, Status } from "./ui";

type Check =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "failed"; steps: { key: boolean; model: boolean }; ui: Ui };

const TIER = { default: "Default", backup: "Backup", free: "Free" } as const;

export function KeyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useKeyStore();
  const ref = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState("");
  const [model, setModel] = useState<ModelId>(store.model);
  const [show, setShow] = useState(false);
  const [check, setCheck] = useState<Check>({ kind: "idle" });
  const ids = { key: useId(), help: useId(), models: useId(), result: useId() };

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setKey(store.key ?? "");
      setModel(store.model);
      setCheck({ kind: "idle" });
      setShow(false);
      d.showModal();
    }
    if (!open && d.open) d.close();
    // Only when it opens: typing must not be reset by store updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function test(e: React.FormEvent) {
    e.preventDefault();
    const k = key.trim();
    if (!k) {
      setCheck({ kind: "failed", steps: { key: false, model: false }, ui: { title: "Paste your key first", body: "It starts with sk-or-.", offerFreeModel: false } });
      return;
    }
    setCheck({ kind: "testing" });
    const r = await api.testKey(llmHeaders({ key: k, model }));
    if (!r.ok) {
      setCheck({ kind: "failed", steps: { key: false, model: false }, ui: r.error.ui ?? { title: "Couldn't test the key", body: r.error.message, offerFreeModel: false } });
      return;
    }
    if (!r.data.ok) {
      setCheck({ kind: "failed", steps: r.data.steps, ui: r.data.error.ui });
      return;
    }
    store.setKey(k, model);
    onClose();
  }

  const testing = check.kind === "testing";

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby={`${ids.key}-title`}
      className="m-auto w-[min(480px,calc(100vw-24px))] border border-line bg-panel p-0 text-text"
    >
      <form onSubmit={test} className="flex flex-col">
        <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 id={`${ids.key}-title`} className="text-base font-semibold">
            OpenRouter key
          </h2>
          <button type="button" onClick={onClose} className="px-1 text-text-2 hover:text-text" aria-label="Close">
            ✕
          </button>
        </header>

        <div className="flex flex-col gap-5 px-5 py-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.key} className="text-xs text-text-2">
              API key
            </label>
            <div className="flex">
              <input
                id={ids.key}
                type={show ? "text" : "password"}
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                  if (check.kind === "failed") setCheck({ kind: "idle" });
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder="sk-or-v1-…"
                aria-describedby={ids.help}
                className="h-9 min-w-0 flex-1 border border-field bg-bg px-2.5 font-mono text-xs text-text placeholder:text-text-3 focus:border-purple focus-visible:outline-none"
              />
              <button type="button" onClick={() => setShow((s) => !s)} className="-ml-px h-9 border border-field px-2.5 text-xs text-text-2 hover:text-text">
                {show ? "Hide" : "Show"}
              </button>
            </div>
            <p id={ids.help} className="text-xs text-text-3">
              Kept in this tab only and sent with each chat request. Never saved on our server.
            </p>
          </div>

          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-xs text-text-2">Model</legend>
            {MODELS.map((m) => (
              <label
                key={m.id}
                className={cx(
                  "flex cursor-pointer items-start gap-3 border px-3 py-2.5",
                  model === m.id ? "border-purple bg-panel-2" : "border-line hover:border-field",
                )}
              >
                <input
                  type="radio"
                  name="model"
                  value={m.id}
                  checked={model === m.id}
                  onChange={() => setModel(m.id)}
                  className="mt-1 accent-purple"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-2 text-sm text-text">
                    {m.label}
                    <span className="text-2xs text-text-3">{TIER[m.tier]}</span>
                  </span>
                  <span className="truncate font-mono text-2xs text-text-3">{m.id}</span>
                  {m.note && <span className="text-xs text-text-2">{m.note}</span>}
                </span>
              </label>
            ))}
          </fieldset>

          <div id={ids.result} aria-live="polite" className="min-h-0">
            {testing && <p className="text-xs text-text-2">Checking the key, then one short call to the model…</p>}
            {check.kind === "failed" && (
              <div className="flex flex-col gap-2 border border-line border-l-2 border-l-bad bg-panel-2 px-3 py-2.5">
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  <Status tone={check.steps.key ? "ok" : "bad"}>Key {check.steps.key ? "valid" : "not accepted"}</Status>
                  {check.steps.key && <Status tone="bad">Model didn&apos;t answer</Status>}
                </div>
                <p className="text-sm text-text">{check.ui.title}</p>
                <p className="text-xs text-text-2">{check.ui.body}</p>
                {check.ui.offerFreeModel && model !== FREE_MODEL && (
                  <OutlineButton type="button" className="self-start" onClick={() => { setModel(FREE_MODEL); setCheck({ kind: "idle" }); }}>
                    Use the free model instead
                  </OutlineButton>
                )}
              </div>
            )}
          </div>
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
          <div>
            {store.key && (
              <OutlineButton type="button" onClick={() => { store.clear(); onClose(); }}>
                Remove key
              </OutlineButton>
            )}
          </div>
          <div className="flex gap-2">
            <OutlineButton type="button" onClick={onClose}>
              Cancel
            </OutlineButton>
            <MainButton type="submit" disabled={testing}>
              {testing ? "Testing…" : "Test & save"}
            </MainButton>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
