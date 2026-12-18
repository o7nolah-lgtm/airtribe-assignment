import Link from "next/link";
import { cx } from "./ui";

const PAGES = [
  { href: "/", label: "Chats" },
  { href: "/leads", label: "Leads" },
  { href: "/tickets", label: "Tickets" },
  { href: "/contacts", label: "Contacts" },
] as const;

export function Nav({ current }: { current: (typeof PAGES)[number]["href"] }) {
  return (
    <nav aria-label="Pages" className="flex gap-1">
      {PAGES.map((p) => (
        <Link
          key={p.href}
          href={p.href}
          aria-current={p.href === current ? "page" : undefined}
          className={cx("flex h-8 items-center rounded-md px-3 text-sm", p.href === current ? "bg-raised text-text" : "text-text-2 hover:bg-fill hover:text-text")}
        >
          {p.label}
        </Link>
      ))}
    </nav>
  );
}
