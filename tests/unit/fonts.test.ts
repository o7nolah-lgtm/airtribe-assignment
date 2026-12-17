import { describe, expect, it } from "vitest";
import { fileFor, woff2Urls } from "../../scripts/fonts";

const CSS = `/* Satoshi */
@font-face {
  font-family: 'Satoshi';
  src: url('//cdn.fontshare.com/wf/AAA/BBB/CCC.woff2') format('woff2'),
       url('//cdn.fontshare.com/wf/AAA/BBB/CCC.woff') format('woff');
  font-weight: 400;
  font-display: swap;
  font-style: normal;
}
@font-face {
  font-family: 'Satoshi';
  src: url('//cdn.fontshare.com/wf/DDD/EEE/FFF.woff2') format('woff2');
  font-weight: 400;
  font-style: italic;
}
@font-face {
  font-family: 'Satoshi';
  src: url('//cdn.fontshare.com/wf/GGG/HHH/III.woff2') format('woff2');
  font-weight: 700;
  font-style: normal;
}`;

describe("Satoshi download", () => {
  it("takes the upright woff2 for each weight, as https", () => {
    expect([...woff2Urls(CSS)]).toEqual([
      [400, "https://cdn.fontshare.com/wf/AAA/BBB/CCC.woff2"],
      [700, "https://cdn.fontshare.com/wf/GGG/HHH/III.woff2"],
    ]);
  });

  it("names files the way globals.css loads them", () => {
    expect(fileFor(500)).toBe("Satoshi-500.woff2");
  });
});
