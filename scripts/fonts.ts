// Downloads Satoshi from Fontshare into public/fonts/satoshi/, which is
// gitignored. Runs before `dev` and `build`.
//
// Why not commit the files: the ITF Free Font License (v2.0, Aug 2026)
// allows self-hosting Satoshi for our own app, but forbids passing the font
// files on, including through repositories or publicly accessible servers.
// Each deployment fetches its own copy from Fontshare instead. Files are
// saved exactly as Fontshare serves them: the licence also forbids
// modifying, subsetting or converting them.
//
// No network: a warning, not a failure. The app falls back to the system
// font until the files are there.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WEIGHTS = [400, 500, 700] as const;
const DIR = join(process.cwd(), "public", "fonts", "satoshi");
const CSS_URL = `https://api.fontshare.com/v2/css?f[]=satoshi@${WEIGHTS.join(",")}&display=swap`;

export const fileFor = (weight: number) => `Satoshi-${weight}.woff2`;

// Fontshare's CSS → the woff2 URL for each weight.
export function woff2Urls(css: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const block of css.split("@font-face").slice(1)) {
    const weight = Number(/font-weight:\s*(\d+)/.exec(block)?.[1]);
    const style = /font-style:\s*(\w+)/.exec(block)?.[1] ?? "normal";
    const url = /url\('([^']+\.woff2)'\)/.exec(block)?.[1];
    if (!weight || !url || style !== "normal") continue;
    out.set(weight, url.startsWith("//") ? `https:${url}` : url);
  }
  return out;
}

async function main() {
  const missing = WEIGHTS.filter((w) => !existsSync(join(DIR, fileFor(w))));
  if (missing.length === 0) return;
  try {
    const css = await (await fetch(CSS_URL, { signal: AbortSignal.timeout(15_000) })).text();
    const urls = woff2Urls(css);
    mkdirSync(DIR, { recursive: true });
    for (const w of missing) {
      const url = urls.get(w);
      if (!url || !url.startsWith("https://cdn.fontshare.com/")) throw new Error(`no Fontshare woff2 for weight ${w}`);
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`weight ${w}: HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.subarray(0, 4).toString("latin1") !== "wOF2") throw new Error(`weight ${w}: not a woff2 file`);
      writeFileSync(join(DIR, fileFor(w)), bytes);
    }
    console.log(`fonts: Satoshi ${missing.join(", ")} downloaded from Fontshare`);
  } catch (err) {
    console.warn(`fonts: couldn't download Satoshi (${err instanceof Error ? err.message : String(err)}). The system font stands in.`);
  }
}

if (process.argv[1]?.endsWith("fonts.ts")) void main();
