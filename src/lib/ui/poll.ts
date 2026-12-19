// When the chat polls again: quickly while the bot is working, and every
// 3 s after a failed poll until one works. `gone`: the server says there is
// no such chat, so asking again can't help. null: don't poll.

export const POLL_MS = 1_200;
export const RECONNECT_MS = 3_000;

export function pollDelay(s: { busy: boolean; failures: number; gone?: boolean }): number | null {
  if (s.gone) return null;
  if (s.failures > 0) return RECONNECT_MS;
  return s.busy ? POLL_MS : null;
}
