// How long a turn can take, how long a request may run, and how long a
// conversation's lease lasts. One place, so they can't drift apart.
//
//   turn     extraction + two reply attempts + time for the database
//   request  the routes' maxDuration (Vercel cuts the function off there)
//   lease    longer than a request, so a running function never loses its
//            lease to another one. A function that dies leaves the lease to
//            run out; then the next poll takes it.
//
// Next.js reads `export const maxDuration` from each route file as a
// literal, so those files repeat REQUEST_SECONDS; a test checks they match.

import { CALLS } from "../llm/config";

const DB_MARGIN_SECONDS = 10;

export const TURN_WORST_SECONDS = CALLS.extraction.timeoutMs / 1000 + (2 * CALLS.reply.timeoutMs) / 1000 + DB_MARGIN_SECONDS;

// Two worst-case turns. Within Vercel Hobby's 300 s limit.
export const REQUEST_SECONDS = 120;

export const LEASE_SECONDS = REQUEST_SECONDS + 30;

// Whether a new turn can still finish before the request is cut off. The
// first turn of a request always runs.
export function roomForAnotherTurn(startedAt: number, now: number, requestSeconds = REQUEST_SECONDS): boolean {
  return now - startedAt + TURN_WORST_SECONDS * 1000 <= requestSeconds * 1000;
}
