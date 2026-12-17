import type { Metadata, Viewport } from "next";
import { Instrument_Serif, Noto_Sans_Devanagari, Noto_Sans_Tamil, Space_Mono } from "next/font/google";
import { APP_NAME } from "@/lib/app";
import "./globals.css";

// next/font downloads these at build time and serves them from our own
// domain: self-hosted, no request to Google from the browser. All four are
// under the SIL Open Font License 1.1. Satoshi (ITF Free Font License) is
// served from public/fonts/satoshi, see scripts/fonts.ts.
const mono = Space_Mono({ subsets: ["latin"], weight: ["400", "700"], variable: "--font-space-mono", display: "swap" });
const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", variable: "--font-instrument-serif", display: "swap" });
const deva = Noto_Sans_Devanagari({ subsets: ["devanagari"], weight: ["400", "500"], variable: "--font-deva", display: "swap", preload: false });
const tamil = Noto_Sans_Tamil({ subsets: ["tamil"], weight: ["400", "500"], variable: "--font-tamil", display: "swap", preload: false });

export const metadata: Metadata = {
  title: APP_NAME,
  description: "Lead and support chat bot",
};

export const viewport: Viewport = { themeColor: "#000000", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${mono.variable} ${serif.variable} ${deva.variable} ${tamil.variable}`}>
      <head>
        {/* The weights the first screen uses, so text doesn't flash in the fallback. */}
        <link rel="preload" href="/fonts/satoshi/Satoshi-400.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/satoshi/Satoshi-500.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
