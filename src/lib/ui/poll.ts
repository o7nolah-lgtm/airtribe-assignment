// When the chat polls again: quickly while the bot is working, and every
// 3 s after a failed poll until one works. null: don't poll.

export const POLL_MS = 1_200;
export const RECONNECT_MS = 3_000;

export function pollDelay(s: { busy: boolean; failures: number }): number | null {
  if (s.failures > 0) return RECONNECT_MS;
  return s.busy ? POLL_MS : null;
}
