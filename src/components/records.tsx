"use client";

// The leads and tickets screens: one line per record, newest first (the API's
// order). A row opens the chat it came from.

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { APP_NAME } from "@/lib/app";
import { api, type LeadItem, type Result, type TicketItem } from "@/lib/client/api";
import { describeExperience } from "@/lib/llm/format";
import { Nav } from "./nav";
import { OutlineButton, relativeDay, Skeleton, Status, Tag } from "./ui";

const LIMIT = 200; // the API's largest page

type Load<T> = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; items: T[] };

function Records<T extends { id: string; conversationId: string }>(props: {
  page: "/leads" | "/tickets";
  title: string;
  empty: string;
  fetch: () => Promise<Result<T[]>>;
  row: (item: T) => ReactNode;
}) {
  const { page, title, empty, fetch, row } = props;
  const [load, setLoad] = useState<Load<T>>({ kind: "loading" });
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let live = true;
    fetch().then((r) => {
      if (live) setLoad(r.ok ? { kind: "ready", items: r.data } : { kind: "error", message: r.error.message });
    });
    return () => {
      live = false;
    };
  }, [fetch, retry]);

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-panel px-5 py-3">
        <p className="text-sm font-medium text-text-2">{APP_NAME}</p>
        <Nav current={page} />
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-2 pb-6 sm:px-4">
          <h1 className="flex items-baseline gap-2 px-3 pb-4 pt-5 font-serif text-[28px] leading-none text-text">
            {title}
            {load.kind === "ready" && <span className="font-mono text-2xs text-text-3">{load.items.length}</span>}
          </h1>
          {load.kind === "loading" && (
            <ul aria-label={`Loading ${title.toLowerCase()}`} className="flex flex-col gap-2 px-3">
              {[0, 1, 2, 3, 4].map((i) => (
                <li key={i}>
                  <Skeleton className="h-9 w-full" />
                </li>
              ))}
            </ul>
          )}
          {load.kind === "error" && (
            <div role="alert" className="flex flex-col items-start gap-2 px-3 py-6">
              <p className="text-sm text-text">Couldn&apos;t load {title.toLowerCase()}.</p>
              <p className="text-xs text-text-2">{load.message}</p>
              <OutlineButton onClick={() => { setLoad({ kind: "loading" }); setRetry((n) => n + 1); }}>Try again</OutlineButton>
            </div>
          )}
          {load.kind === "ready" && load.items.length === 0 && <p className="px-3 py-6 text-sm text-text-2">{empty}</p>}
          {load.kind === "ready" && load.items.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {load.items.map((item) => (
                <li key={item.id}>
                  <Link
                    href={`/?c=${item.conversationId}`}
                    className="flex min-h-11 items-center gap-3 whitespace-nowrap rounded-lg px-3 py-2 hover:bg-fill focus-visible:outline-offset-[-2px]"
                  >
                    {row(item)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {load.kind === "ready" && load.items.length === LIMIT && <p className="px-3 pt-3 text-xs text-text-3">Showing the newest {LIMIT}.</p>}
        </div>
      </main>
    </div>
  );
}

const fetchLeads = async (): Promise<Result<LeadItem[]>> => {
  const r = await api.leads(LIMIT);
  return r.ok ? { ...r, data: r.data.leads } : r;
};
const fetchTickets = async (): Promise<Result<TicketItem[]>> => {
  const r = await api.tickets(LIMIT);
  return r.ok ? { ...r, data: r.data.tickets } : r;
};

const When = ({ iso }: { iso: string }) => <span className="w-16 shrink-0 text-right font-mono text-2xs text-text-3">{relativeDay(iso)}</span>;

export function LeadsScreen() {
  return (
    <Records<LeadItem>
      page="/leads"
      title="Leads"
      empty="No leads yet. A lead appears once a chat has all six details."
      fetch={fetchLeads}
      row={(l) => (
        <>
          <span className="min-w-0 flex-1 truncate text-base font-medium text-text sm:w-40 sm:flex-none">{l.fullName}</span>
          <span className="max-w-[40%] shrink-0 truncate text-sm text-text-2 sm:w-44">{l.programName}</span>
          <span className="hidden min-w-0 flex-1 truncate text-sm text-text-3 md:block">
            {l.email} · {l.phone} · {l.jobRole}, {describeExperience(l.yearsExperience)}
          </span>
          {l.status === "withdrawn" && <Tag>Withdrawn</Tag>}
          <When iso={l.createdAt} />
        </>
      )}
    />
  );
}

export function TicketsScreen() {
  return (
    <Records<TicketItem>
      page="/tickets"
      title="Tickets"
      empty="No tickets yet. One appears when a chat reports a problem."
      fetch={fetchTickets}
      row={(t) => (
        <>
          <span className="shrink-0 font-mono text-xs text-text-2">{t.publicId}</span>
          <span className="min-w-0 flex-1 truncate text-base text-text">{t.summary}</span>
          <span className="hidden w-40 shrink-0 truncate text-sm text-text-3 md:block">{t.contactName ?? t.phone}</span>
          <Tag className="capitalize">{t.category}</Tag>
          <span className="hidden sm:inline-flex">
            <Status tone={t.verified ? "ok" : "warn"}>{t.verified ? "Verified" : "Unverified"}</Status>
          </span>
          <When iso={t.createdAt} />
        </>
      )}
    />
  );
}
