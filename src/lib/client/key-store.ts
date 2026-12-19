"use client";

// The user's OpenRouter key and model, kept in sessionStorage only (gone when
// the tab closes) and sent in headers on each chat request. Never stored on
// the server, never in localStorage, never in a URL.

import { useCallback, useSyncExternalStore } from "react";
import { DEFAULT_MODEL, MODELS, type ModelId } from "@/lib/llm/config";
import type { LlmErrorKind } from "@/lib/llm/errors";

const STORE = "airtribe.openrouter";

export type KeyStatus =
  | { kind: "none" }
  | { kind: "checked" } //            "Test & save" passed
  | { kind: "error"; error: LlmErrorKind; title: string }; // a later chat call failed with a key error

export type KeyState = { key: string | null; model: ModelId; status: KeyStatus };

const EMPTY: KeyState = { key: null, model: DEFAULT_MODEL, status: { kind: "none" } };

// A message just worked with this key: a key error shown before is over.
export function statusAfterWorking(s: KeyStatus): KeyStatus {
  return s.kind === "error" ? { kind: "checked" } : s;
}

let cache: KeyState | null = null;
const listeners = new Set<() => void>();

function load(): KeyState {
  if (cache) return cache;
  try {
    const raw = sessionStorage.getItem(STORE);
    const parsed = raw ? (JSON.parse(raw) as Partial<KeyState>) : null;
    const model = MODELS.some((m) => m.id === parsed?.model) ? (parsed!.model as ModelId) : DEFAULT_MODEL;
    cache = parsed?.key ? { key: parsed.key, model, status: parsed.status ?? { kind: "checked" } } : { ...EMPTY, model };
  } catch {
    cache = EMPTY;
  }
  return cache;
}

function save(next: KeyState) {
  cache = next;
  try {
    sessionStorage.setItem(STORE, JSON.stringify(next));
  } catch {
    // Private mode or storage full: the key lives in memory for this page.
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useKeyStore() {
  const state = useSyncExternalStore(subscribe, load, () => EMPTY);
  const setKey = useCallback((key: string, model: ModelId) => save({ key, model, status: { kind: "checked" } }), []);
  // Only on the user's click ("Use free model"): never switched silently.
  const setModel = useCallback((model: ModelId) => save({ ...load(), model }), []);
  const markError = useCallback((error: LlmErrorKind, title: string) => save({ ...load(), status: { kind: "error", error, title } }), []);
  const markWorking = useCallback(() => {
    const now = load();
    const status = statusAfterWorking(now.status);
    if (status !== now.status) save({ ...now, status });
  }, []);
  const clear = useCallback(() => save({ ...EMPTY, model: load().model }), []);
  return { ...state, setKey, setModel, markError, markWorking, clear };
}

export const modelLabel = (id: string) => MODELS.find((m) => m.id === id)?.label ?? id;
export const modelShort = (id: string) => MODELS.find((m) => m.id === id)?.short ?? id;

export function llmHeaders(s: { key: string | null; model: string }): Record<string, string> {
  return s.key ? { "x-openrouter-key": s.key, "x-openrouter-model": s.model } : {};
}
