"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Decision, type Poll, type ServerMessage, type Ui } from "@/lib/client/api";
import { llmHeaders, useKeyStore } from "@/lib/client/key-store";
import { FREE_MODEL, type ModelId } from "@/lib/llm/config";
import type { LlmErrorKind } from "@/lib/llm/errors";
import { groupPlaces } from "@/lib/ui/groups";
import { standing } from "@/lib/ui/lead-progress";
import { Composer } from "./composer";
import { DecisionPanel, type PanelSubject } from "./decision-panel";
import { Avatar, cx, MainButton, OutlineButton, Skeleton, Status, TextButton, time } from "./ui";

// A message the user sent from this tab, before (or instead of) the server
// having it: shown at once, then replaced by the server's copy.
type Local = {
  clientMessageId: string;
  body: string;
  createdAt: string;
  state: "sending" | "failed";
  error?: { kind: LlmErrorKind | "network" | "http"; ui: Ui };
};

// One row in the chat. User messages are keyed by their client id, so a
// selection survives the switch from the local copy to the server's.
type Row = {
  key: string;
  role: "user" | "bot";
  body: string;
  createdAt: string;
  serverId: number | null;
  clientMessageId: string | null;
  sending: boolean;
  error: { kind: string; ui: Ui } | null;
};

const KEY_ERRORS = new Set(["invalid_key", "no_credits", "no_model_access", "rate_limited", "model_not_allowed"]);
const POLL_MS = 1_200;

export function ChatPane(props: { conversationId: string; onOpenKey: () => void; onTurn: () => void; onBack: () => void }) {
  const { conversationId, onOpenKey, onTurn, onBack } = props;
  const store = useKeyStore();
  const [poll, setPoll] = useState<Poll | null>(null);
  const [decisions, setDecisions] = useState<{ list: Decision[]; programs: Map<string, string> } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [decisionsError, setDecisionsError] = useState<string | null>(null);
  const [locals, setLocals] = useState<Local[]>([]);
  const [inFlight, setInFlight] = useState(0);
  const [picked, setPicked] = useState<string | null>(null); // null: follow the latest
  const [drawer, setDrawer] = useState(false);
  // Polls send the key too: the backstop can run a stuck message with it.
  const headers = useRef<Record<string, string>>(llmHeaders(store));
  useEffect(() => {
    headers.current = llmHeaders({ key: store.key, model: store.model });
  }, [store.key, store.model]);

  const load = useCallback(async () => {
    const [p, d] = await Promise.all([api.poll(conversationId, headers.current), api.decisions(conversationId)]);
    if (p.ok) {
      setPoll(p.data);
      setLoadError(null);
    } else if (!p.ok) {
      setLoadError(p.error.message);
    }
    if (d.ok) {
      setDecisions({ list: d.data.decisions, programs: new Map(d.data.programs.map((x) => [x.id, x.name])) });
      setDecisionsError(null);
    } else {
      setDecisionsError(d.error.message);
    }
  }, [conversationId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep polling while the bot is working on something.
  const busy = inFlight > 0 || !!poll?.processing || !!poll?.pending;
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(t);
  }, [busy, poll, load]);

  // Drop local copies once the server has them.
  const serverIds = useMemo(() => new Set((poll?.messages ?? []).map((m) => m.clientMessageId).filter(Boolean)), [poll]);

  const rows: Row[] = useMemo(() => {
    const byId = new Map(locals.map((l) => [l.clientMessageId, l]));
    const server = (poll?.messages ?? []).map((m: ServerMessage): Row => {
      const local = m.clientMessageId ? byId.get(m.clientMessageId) : undefined;
      const retrying = local?.state === "sending";
      return {
        key: m.role === "user" && m.clientMessageId ? `c${m.clientMessageId}` : `m${m.id}`,
        role: m.role,
        body: m.body,
        createdAt: m.createdAt,
        serverId: m.id,
        clientMessageId: m.clientMessageId,
        sending: retrying || m.status === "pending",
        error: !retrying && m.status === "failed" ? (m.error ?? { kind: "upstream", ui: { title: "Not sent", body: "Try again.", offerFreeModel: false } }) : null,
      };
    });
    const onlyLocal = locals
      .filter((l) => !serverIds.has(l.clientMessageId))
      .map((l): Row => ({
        key: `c${l.clientMessageId}`,
        role: "user",
        body: l.body,
        createdAt: l.createdAt,
        serverId: null,
        clientMessageId: l.clientMessageId,
        sending: l.state === "sending",
        error: l.state === "failed" ? l.error! : null,
      }));
    return [...server, ...onlyLocal];
  }, [poll, locals, serverIds]);

  const places = useMemo(() => groupPlaces(rows.map((r) => ({ role: r.role, failed: !!r.error }))), [rows]);

  const selectedKey = picked && rows.some((r) => r.key === picked) ? picked : (rows.at(-1)?.key ?? null);

  async function send(body: string, clientMessageId: string = crypto.randomUUID(), model?: ModelId) {
    const createdAt = new Date().toISOString();
    setLocals((ls) => [...ls.filter((l) => l.clientMessageId !== clientMessageId), { clientMessageId, body, createdAt, state: "sending" }]);
    setPicked(null); // follow the latest again
    setInFlight((n) => n + 1);
    const h = model ? llmHeaders({ key: store.key, model }) : headers.current;
    const r = await api.send(conversationId, { clientMessageId, body }, h);
    setInFlight((n) => n - 1);

    let error: Local["error"] | undefined;
    if (!r.ok) {
      error = r.network
        ? { kind: "network", ui: { title: "Couldn't reach the server", body: "Check your connection and retry.", offerFreeModel: false } }
        : { kind: (r.error.code as LlmErrorKind) ?? "http", ui: r.error.ui ?? { title: "Not sent", body: r.error.message, offerFreeModel: false } };
    } else if (r.data.status === "failed") {
      error = r.data.error;
    }
    if (error && KEY_ERRORS.has(error.kind)) store.markError(error.kind as LlmErrorKind, error.ui.title);
    setLocals((ls) => ls.map((l) => (l.clientMessageId === clientMessageId ? { ...l, state: error ? "failed" : "sending", error } : l)));
    await load();
    // Sent and handled: the server's copy replaces the local one.
    if (!error) setLocals((ls) => ls.filter((l) => l.clientMessageId !== clientMessageId));
    onTurn();
  }

  function retry(row: Row, model?: ModelId) {
    if (!row.clientMessageId) return;
    if (model) store.setModel(model); // the user clicked "Use free model"
    void send(row.body, row.clientMessageId, model);
  }

  // ─── Decision panel subject ─────────────────────────────────────────────────
  const subject: PanelSubject = useMemo(() => {
    const row = rows.find((r) => r.key === selectedKey);
    if (!row) return { kind: "none" };
    const list = decisions?.list ?? [];
    if (row.role === "bot") {
      const d = list.find((x) => x.replyMessageId === row.serverId);
      return d ? { kind: "decision", decision: d, attempts: tries(list, d), role: "bot" } : { kind: "no_decision", reason: "Sent from a template (a nudge), not by a decision." };
    }
    if (row.serverId === null) return row.error ? { kind: "not_sent", reason: row.error.ui.title.toLowerCase() } : { kind: "waiting" };
    const handled = list.find((x) => x.messages.some((m) => m.messageId === row.serverId && m.handled));
    const failed = list.filter((x) => x.messages.some((m) => m.messageId === row.serverId && !m.handled));
    if (handled) return { kind: "decision", decision: handled, attempts: failed, role: "user" };
    if (row.sending) return { kind: "waiting" };
    const last = failed.at(-1);
    return last ? { kind: "decision", decision: last, attempts: failed.slice(0, -1), role: "user" } : { kind: "waiting" };
  }, [rows, selectedKey, decisions]);

  // ─── Scroll to the newest message ───────────────────────────────────────────
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [rows.length, busy]);

  const contact = poll?.contact ?? null;
  const panel = (
    <DecisionPanel subject={subject} contact={contact} programs={decisions?.programs ?? new Map()} loading={!poll && !loadError} error={decisionsError} />
  );

  return (
    <div className="flex min-w-0 flex-1">
      <section aria-label="Chat" className="flex min-w-0 flex-1 flex-col">
        <ChatHeader poll={poll} onBack={onBack} onDecision={() => setDrawer(true)} />

        <div
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6"
        >
          {!poll && !loadError && <ChatSkeleton />}
          {loadError && !poll && (
            <div role="alert" className="mx-auto flex max-w-sm flex-col items-start gap-2 py-12">
              <p className="text-sm text-text">Couldn&apos;t load this chat.</p>
              <p className="text-xs text-text-2">{loadError}</p>
              <OutlineButton onClick={() => void load()}>Try again</OutlineButton>
            </div>
          )}
          {poll && rows.length === 0 && (
            <div className="mx-auto flex max-w-sm flex-col gap-2 py-12 text-center">
              <p className="text-sm text-text">No messages yet.</p>
              <p className="text-xs text-text-2">
                Write as the contact would on WhatsApp: a question about a program, a problem with a course, or anything else. The bot already knows their number.
              </p>
            </div>
          )}
          {rows.length > 0 && (
            <ol aria-label="Messages" className="mx-auto flex max-w-3xl flex-col">
              {rows.map((r, i) => (
                <MessageRow
                  key={r.key}
                  row={r}
                  place={places[i]!}
                  selected={r.key === selectedKey}
                  onSelect={() => setPicked(r.key)}
                  onRetry={(model) => retry(r, model)}
                  canUseFree={store.model !== FREE_MODEL}
                  onOpenKey={onOpenKey}
                />
              ))}
              {busy && <Typing />}
            </ol>
          )}
          {loadError && poll && (
            <p role="status" className="mx-auto mt-3 max-w-2xl text-xs text-text-2">
              <Status tone="warn">Reconnecting</Status> {loadError}
            </p>
          )}
        </div>

        {store.key ? (
          <>
            {store.status.kind === "error" && <KeyErrorStrip title={store.status.title} onOpenKey={onOpenKey} />}
            <Composer onSend={(b) => void send(b)} autoFocus />
          </>
        ) : (
          <NoKey onOpenKey={onOpenKey} />
        )}
      </section>

      {/* Beside the chat from 1100px; a drawer below that. */}
      <aside aria-label="Decision" className="hidden w-[360px] shrink-0 min-[1280px]:w-[400px] flex-col border-l border-line bg-panel panel:flex">
        <PanelHeader />
        <div className="min-h-0 flex-1 overflow-y-auto">{panel}</div>
      </aside>
      <Drawer open={drawer} onClose={() => setDrawer(false)}>
        {panel}
      </Drawer>
    </div>
  );
}

function tries(list: Decision[], handled: Decision): Decision[] {
  const ids = new Set(handled.messages.map((m) => m.messageId));
  return list.filter((x) => x.outcome === "failed" && x.messages.some((m) => ids.has(m.messageId) && !m.handled));
}

function ChatHeader({ poll, onBack, onDecision }: { poll: Poll | null; onBack: () => void; onDecision: () => void }) {
  const c = poll?.contact;
  return (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-3 sm:px-4">
      <button onClick={onBack} className="-ml-1 px-1.5 py-1 text-text-2 hover:text-text md:hidden" aria-label="Back to chats">
        ←
      </button>
      {c ? (
        <>
          <Avatar name={c.name} />
          <div className="flex min-w-0 flex-1 flex-col gap-1 py-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-sm font-medium text-text">{c.name ?? "Name not given yet"}</span>
              <span className="shrink-0 font-mono text-2xs text-text-3">{c.phone}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {standing(c).map((t) =>
                t.kind === "not_interested" ? (
                  <span key={t.text} className="inline-flex h-5 items-center border border-line px-1.5">
                    <Status tone="warn">{t.text}</Status>
                  </span>
                ) : (
                  <span key={t.text} className={cx("inline-flex h-5 items-center border px-1.5 text-2xs", t.kind === "enrolled" ? "border-lavender/40 text-lavender" : "border-line text-text-2")}>
                    {t.text}
                  </span>
                ),
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="flex flex-1 items-center gap-3">
          <Skeleton className="size-8 rounded-full" />
          <Skeleton className="h-3 w-40" />
        </div>
      )}
      <OutlineButton onClick={onDecision} className="panel:hidden" aria-haspopup="dialog">
        Decision
      </OutlineButton>
    </header>
  );
}

function MessageRow(props: {
  row: Row;
  place: { first: boolean; last: boolean };
  selected: boolean;
  onSelect: () => void;
  onRetry: (model?: ModelId) => void;
  canUseFree: boolean;
  onOpenKey: () => void;
}) {
  const { row, place, selected, onSelect, onRetry, canUseFree, onOpenKey } = props;
  const user = row.role === "user";
  const keyProblem = row.error && ["invalid_key", "model_not_allowed", "no_key"].includes(row.error.kind);
  // About 60 characters a line at most: Satoshi's average letter is about
  // half an em wide (ch, the width of "0", would allow about 85).
  const width = "max-w-[min(31em,88%)]";
  return (
    <li className={cx("flex flex-col", user ? "items-end" : "items-start", place.first ? "mt-5 first:mt-0" : "mt-1")}>
      <div
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        aria-label={`${user ? "Your message" : "Bot reply"} at ${time(row.createdAt)}. Show its decision.`}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
        className={cx(
          width,
          "cursor-pointer whitespace-pre-wrap break-words px-3.5 py-2.5 text-md [text-wrap:pretty]",
          user ? "bg-purple text-white focus-visible:outline-white" : "border bg-panel-2 text-text",
          !user && (selected ? "border-purple" : "border-line hover:border-field"),
          user && selected && "outline outline-1 outline-offset-2 outline-lavender",
          row.error && "opacity-80",
        )}
      >
        {row.body}
      </div>
      {place.last && (
        <div className="mt-1.5 flex items-center gap-2 font-mono text-2xs text-text-3">
          <time dateTime={row.createdAt}>{time(row.createdAt)}</time>
          {user && row.sending && !row.error && <span>· sending</span>}
        </div>
      )}
      {row.error && (
        <div role="alert" className={cx(width, "mt-1.5 flex flex-col gap-1.5 border border-line border-l-2 border-l-bad bg-panel px-3 py-2")}>
          <Status tone="bad">Not sent · {row.error.ui.title}</Status>
          <p className="text-xs text-text-2">{row.error.ui.body}</p>
          <div className="flex flex-wrap items-center gap-3 pt-0.5">
            {keyProblem ? (
              <OutlineButton onClick={onOpenKey}>Change key</OutlineButton>
            ) : (
              <OutlineButton onClick={() => onRetry()}>Retry</OutlineButton>
            )}
            {row.error.ui.offerFreeModel && canUseFree && <OutlineButton onClick={() => onRetry(FREE_MODEL)}>Retry with the free model</OutlineButton>}
            {keyProblem && <TextButton onClick={() => onRetry()}>Retry</TextButton>}
          </div>
        </div>
      )}
    </li>
  );
}

function Typing() {
  return (
    <li className="mt-5 flex items-start" aria-live="polite">
      <span className="sr-only">The bot is replying</span>
      <span aria-hidden className="flex h-9 items-center gap-1 border border-line bg-panel-2 px-3">
        {[0, 1, 2].map((i) => (
          <span key={i} className="typing-dot size-1.5 rounded-full bg-text-2" style={{ animationDelay: `${i * 0.15}s` }} />
        ))}
      </span>
    </li>
  );
}

function ChatSkeleton() {
  return (
    <div aria-label="Loading messages" className="mx-auto flex max-w-2xl flex-col gap-4">
      <Skeleton className="h-9 w-2/5 self-end" />
      <Skeleton className="h-16 w-3/5" />
      <Skeleton className="h-9 w-1/3 self-end" />
      <Skeleton className="h-12 w-1/2" />
    </div>
  );
}

function NoKey({ onOpenKey }: { onOpenKey: () => void }) {
  return (
    <div className="flex flex-col gap-3 border-t border-line bg-panel p-4 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm text-text">Add your OpenRouter key to chat</p>
        <p className="text-xs text-text-2">Chat uses your own key. Past chats, leads and tickets still open without one.</p>
      </div>
      <MainButton onClick={onOpenKey} className="self-start sm:self-auto">
        Add key
      </MainButton>
    </div>
  );
}

function KeyErrorStrip({ title, onOpenKey }: { title: string; onOpenKey: () => void }) {
  return (
    <div role="status" className="flex items-center gap-3 border-t border-line bg-panel px-4 py-2">
      <Status tone="bad">{title}</Status>
      <span className="flex-1" />
      <OutlineButton onClick={onOpenKey}>Key settings</OutlineButton>
    </div>
  );
}

function PanelHeader({ onClose }: { onClose?: () => void }) {
  return (
    <div className="flex h-16 shrink-0 items-center justify-between border-b border-line px-4">
      <span className="text-sm font-medium text-text">Decision</span>
      {onClose && (
        <OutlineButton onClick={onClose} aria-label="Close decision">
          Close
        </OutlineButton>
      )}
    </div>
  );
}

// The decision panel below 1100px: a modal dialog from the right. Esc and
// the backdrop close it; focus stays inside while it's open.
function Drawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      aria-label="Decision"
      className="m-0 ml-auto h-dvh max-h-none w-[min(400px,100vw)] max-w-none border-0 border-l border-line bg-panel p-0 text-text"
    >
      {open && (
        <div className="flex h-full flex-col">
          <PanelHeader onClose={onClose} />
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </div>
      )}
    </dialog>
  );
}
