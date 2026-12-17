// Messages from the same sender in a row form a group: close together, one
// time under the last. A failed message ends its group, so its error and
// Retry sit right under it.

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
