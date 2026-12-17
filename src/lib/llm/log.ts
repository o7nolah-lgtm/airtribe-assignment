import { redact } from "./redact";

// The LLM layer's only way to log. Everything is redacted first, including
// any key passed in `secrets`.
export function logLlm(
  level: "info" | "warn" | "error",
  event: string,
  data: Record<string, unknown>,
  secrets: (string | null | undefined)[] = [],
) {
  const line = redact(JSON.stringify({ event, ...data }), ...secrets);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}
