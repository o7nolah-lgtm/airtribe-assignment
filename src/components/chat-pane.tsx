"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, type Decision, type Poll, type ServerMessage, type Ui } from "@/lib/client/api";
import { llmHeaders, useKeyStore } from "@/lib/client/key-store";
import { FREE_MODEL, type ModelId } from "@/lib/llm/config";
import type { LlmErrorKind } from "@/lib/llm/errors";
import { groupPlaces, timeBreaks } from "@/lib/ui/groups";
import { standing } from "@/lib/ui/lead-progress";
import { shownMessages } from "@/lib/ui/messages";
import { pollDelay } from "@/lib/ui/poll";
import { createdNotices, type Notice } from "@/lib/ui/toasts";
import { Composer } from "./composer";
import { DecisionPanel, type PanelSubject } from "./decision-panel";
import { Toasts } from "./toasts";
import { Avatar, cx, dayTime, OutlineButton, Skeleton, Status, Tag, TextButton, time } from "./ui";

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

export function ChatPane(props: { conversationId: string; onOpenKey: () => void; onTurn: () => void; onBack: () => void }) {
  const { conversationId, onOpenKey, onTurn, onBack } = props;
  const store = useKeyStore();
  const [poll, setPoll] = useState<Poll | null>(null);
  const [decisions, setDecisions] = useState<{ list: Decision[]; programs: Map<string, string> } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Failed polls in a row. Each one schedules the next try (pollDelay).
  const [failures, setFailures] = useState(0);
  const [gone, setGone] = useState(false); // no such chat (a bad link)
  const [decisionsError, setDecisionsError] = useState<string | null>(null);
  const [locals, setLocals] = useState<Local[]>([]);
  const [inFlight, setInFlight] = useState(0);
  const [picked, setPicked] = useState<string | null>(null); // null: follow the latest
  const [drawer, setDrawer] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  // Decisions already on screen. null until the first load, which only fills
  // it: opening an old chat shows no toasts.
  const seenDecisions = useRef<Set<string> | null>(null);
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
      setFailures(0);
      setGone(false);
    } else {
      setLoadError(p.error.message);
      setFailures((n) => n + 1);
      setGone(p.status === 404 || p.status === 400);
    }
    if (d.ok) {
      const programs = new Map(d.data.programs.map((x) => [x.id, x.name]));
      if (seenDecisions.current) {
        const fresh = createdNotices(seenDecisions.current, d.data.decisions, (id) => programs.get(id) ?? "a program");
        if (fresh.length) setNotices((ns) => [...ns, ...fresh.filter((f) => !ns.some((n) => n.id === f.id))]);
      }
      seenDecisions.current = new Set([...(seenDecisions.current ?? []), ...d.data.decisions.map((x) => x.id)]);
      setDecisions({ list: d.data.decisions, programs });
      setDecisionsError(null);
    } else {
      setDecisionsError(d.error.message);
    }
  }, [conversationId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep polling while the bot is working on something, and after a failed
  // poll until one works. `failures` changes on every failed try, so each
  // one schedules the next.
  const busy = inFlight > 0 || !!poll?.processing || !!poll?.pending;
  useEffect(() => {
    const delay = pollDelay({ busy, failures, gone });
    if (delay === null) return;
    const t = setTimeout(() => void load(), delay);
    return () => clearTimeout(t);
  }, [busy, poll, failures, gone, load]);

  // Drop local copies once the server has them.
  const serverIds = useMemo(() => new Set((poll?.messages ?? []).map((m) => m.clientMessageId).filter(Boolean)), [poll]);

  const rows: Row[] = useMemo(() => {
    const byId = new Map(locals.map((l) => [l.clientMessageId, l]));
    const server = shownMessages(poll?.messages ?? [], !!poll?.processing).map((m: ServerMessage): Row => {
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
  const breaks = useMemo(() => timeBreaks(rows.map((r) => r.createdAt), places.map((p) => p.first)), [rows, places]);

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
    if (r.ok && r.data.status === "done") store.markWorking(); // the key works again: drop "Out of credits"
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
    <DecisionPanel subject={subject} history={decisions?.list ?? []} contact={contact} programs={decisions?.programs ?? new Map()} loading={!poll && !loadError} error={decisionsError} />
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
          className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-2 sm:px-6"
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
            <ol aria-label="Messages" className="mx-auto flex max-w-3xl flex-col [&>li:first-child>time]:mt-2">
              {rows.map((r, i) => (
                <MessageRow
                  key={r.key}
                  row={r}
                  place={places[i]!}
                  timeAbove={breaks[i]!}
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
            <p role="status" className="mx-auto mt-3 max-w-3xl text-xs text-text-2">
              <Status tone="warn">Reconnecting</Status> {loadError}
            </p>
          )}
        </div>

        {store.key && store.status.kind === "error" && <KeyErrorStrip title={store.status.title} onOpenKey={onOpenKey} />}
        <Composer onSend={(b) => void send(b)} autoFocus noKey={!store.key} onNeedKey={onOpenKey} />
      </section>

      {/* Beside the chat from 1100px; a drawer below that. */}
      <aside aria-label="Decision" className="hidden w-[360px] shrink-0 flex-col border-l border-line bg-panel panel:flex min-[1280px]:w-[400px]">
        <PanelHeader />
        <div className="min-h-0 flex-1 overflow-y-auto">{panel}</div>
      </aside>
      <Toasts notices={notices} onDone={(id) => setNotices((ns) => ns.filter((n) => n.id !== id))} />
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
    <header className="flex h-16 shrink-0 items-center gap-3 px-3 sm:px-6">
      <button onClick={onBack} className="-ml-1 rounded-md px-1.5 py-1 text-text-2 hover:text-text md:hidden" aria-label="Back to chats">
        ←
      </button>
      {c ? (
        <>
          <Avatar name={c.name} size={36} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-md font-semibold text-text">{c.name ?? "Name not given yet"}</span>
              <span className="shrink-0 font-mono text-2xs text-text-3">{c.phone}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {standing(c).map((t) =>
                t.kind === "not_interested" ? (
                  <Tag key={t.text}>
                    <Status tone="warn">{t.text}</Status>
                  </Tag>
                ) : (
                  <Tag key={t.text} className={t.kind === "enrolled" ? "bg-lavender/10 text-lavender" : undefined}>
                    {t.text}
                  </Tag>
                ),
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="flex flex-1 items-center gap-3">
          <Skeleton className="size-9 rounded-full" />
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
  timeAbove: boolean;
  selected: boolean;
  onSelect: () => void;
  onRetry: (model?: ModelId) => void;
  canUseFree: boolean;
  onOpenKey: () => void;
}) {
  const { row, place, timeAbove, selected, onSelect, onRetry, canUseFree, onOpenKey } = props;
  const user = row.role === "user";
  const keyProblem = row.error && ["invalid_key", "model_not_allowed", "no_key"].includes(row.error.kind);
  // About 60 characters a line at most: Satoshi's average letter is about
  // half an em wide (ch, the width of "0", would allow about 85).
  const width = "max-w-[min(31em,85%)]";
  const bubble = useFitWidth(row.body);
  return (
    <li className={cx("flex flex-col", user ? "items-end" : "items-start", timeAbove ? "" : place.first ? "mt-4" : "mt-0.5")}>
      {timeAbove && (
        <time dateTime={row.createdAt} className="mb-3 mt-6 self-center font-mono text-2xs text-text-3">
          {dayTime(row.createdAt)}
        </time>
      )}
      <div className={cx("flex items-stretch gap-2", user ? "flex-row-reverse" : "flex-row", width)}>
        {/* Selected: the message whose decision the panel shows. */}
        <span aria-hidden className={cx("my-1.5 w-[3px] shrink-0 rounded-full", selected ? "bg-purple" : "bg-transparent")} />
        <div
          ref={bubble}
          role="button"
          tabIndex={0}
          aria-pressed={selected}
          aria-label={`${user ? "Your message" : "Bot reply"} at ${time(row.createdAt)}. Show its decision.`}
          title={time(row.createdAt)}
          onClick={onSelect}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelect();
            }
          }}
          className={cx(
            "min-w-0 cursor-pointer whitespace-pre-wrap break-words rounded-xl px-3.5 py-2 text-md [text-wrap:pretty]",
            // Joined corners are tighter on the sender's side.
            user ? [!place.first && "rounded-tr-sm", !place.last && "rounded-br-sm"].filter(Boolean).join(" ") : [!place.first && "rounded-tl-sm", !place.last && "rounded-bl-sm"].filter(Boolean).join(" "),
            user ? "bg-purple text-white focus-visible:outline-white" : selected ? "bg-raised text-text" : "bg-bubble text-text hover:bg-raised",
            row.error && "opacity-80",
          )}
        >
          {row.body}
        </div>
      </div>
      {row.error && (
        <div role="alert" className={cx(width, "mt-2 flex flex-col gap-1.5 rounded-lg bg-fill px-3.5 py-2.5")}>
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

// A wrapped bubble keeps its full max width even when its longest line is
// shorter, leaving a gap on the right. Measure the lines and fit the bubble
// to the longest one. Remeasured when the text or the window size changes.
function useFitWidth(text: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.width = "";
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      if (rects.length < 2) return; // one line already fits its text
      const lines = Math.max(...rects.map((r) => r.right)) - Math.min(...rects.map((r) => r.left));
      const cs = getComputedStyle(el);
      el.style.width = `${Math.ceil(lines + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)) + 1}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [text]);
  return ref;
}

function Typing() {
  return (
    <li className="mt-4 flex items-start pl-[11px]" aria-live="polite">
      <span className="sr-only">The bot is replying</span>
      <span aria-hidden className="flex h-9 items-center gap-1 rounded-xl bg-bubble px-3.5">
        {[0, 1, 2].map((i) => (
          <span key={i} className="typing-dot size-1.5 rounded-full bg-text-2" style={{ animationDelay: `${i * 0.15}s` }} />
        ))}
      </span>
    </li>
  );
}

function ChatSkeleton() {
  return (
    <div aria-label="Loading messages" className="mx-auto flex max-w-3xl flex-col gap-4 pt-6">
      <Skeleton className="h-9 w-2/5 self-end rounded-xl" />
      <Skeleton className="h-16 w-3/5 rounded-xl" />
      <Skeleton className="h-9 w-1/3 self-end rounded-xl" />
      <Skeleton className="h-12 w-1/2 rounded-xl" />
    </div>
  );
}

function KeyErrorStrip({ title, onOpenKey }: { title: string; onOpenKey: () => void }) {
  return (
    <div role="status" className="shrink-0 px-4 pt-2 sm:px-6">
      <div className="mx-auto flex max-w-3xl items-center gap-3 rounded-lg bg-fill py-1.5 pl-4 pr-1.5">
        <Status tone="bad">{title}</Status>
        <span className="flex-1" />
        <OutlineButton onClick={onOpenKey}>Key settings</OutlineButton>
      </div>
    </div>
  );
}

function PanelHeader({ onClose }: { onClose?: () => void }) {
  return (
    <div className="flex h-16 shrink-0 items-center justify-between px-5">
      <span className="text-sm text-text-2">Decision</span>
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
