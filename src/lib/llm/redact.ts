// The user's OpenRouter key must never reach a log, an error message or the
// database. Every text that leaves the LLM layer goes through redact().

const OPENROUTER_KEY = /sk-or-[A-Za-z0-9_-]{8,}/g;
const BEARER = /Bearer\s+\S+/gi;

export const REDACTED = "[redacted]";

export function redact(text: string, ...secrets: (string | null | undefined)[]): string {
  let out = text;
  for (const secret of secrets) {
    // Short strings would redact ordinary words; real keys are long.
    if (secret && secret.length >= 8) out = out.split(secret).join(REDACTED);
  }
  return out.replace(OPENROUTER_KEY, REDACTED).replace(BEARER, `Bearer ${REDACTED}`);
}
