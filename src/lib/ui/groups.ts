// Messages from the same sender in a row form a group: close together, with
// the joined corners tighter. A failed message ends its group, so its error
// and Retry sit right under it.

export type Groupable = { role: "user" | "bot"; failed: boolean };

export type GroupPlace = { first: boolean; last: boolean };

export function groupPlaces(rows: Groupable[]): GroupPlace[] {
  return rows.map((r, i) => {
    const prev = rows[i - 1];
    const next = rows[i + 1];
    return {
      first: !prev || prev.role !== r.role || prev.failed,
      last: !next || next.role !== r.role || r.failed,
    };
  });
}

// Times sit centred between groups, not under every message: one above the
// first message, then above a group that starts after a pause or on a new
// day (local time). Never inside a group.
export const TIME_BREAK_MS = 5 * 60_000;

export function timeBreaks(times: string[], groupStarts: boolean[]): boolean[] {
  return times.map((t, i) => {
    if (i === 0) return true;
    if (!groupStarts[i]) return false;
    const prev = new Date(times[i - 1]!);
    const now = new Date(t);
    return now.getTime() - prev.getTime() >= TIME_BREAK_MS || now.toDateString() !== prev.toDateString();
  });
}
