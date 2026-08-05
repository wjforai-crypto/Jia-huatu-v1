import { describe, expect, it } from "vitest";
import { sanitizeCompositionSvg } from "../../src/ui/composition-preview.js";

describe("composition preview safety boundary", () => {
  it("removes scripts, event handlers and embedded HTML from incoming SVG", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><foreignObject><div>bad</div></foreignObject><text onclick="alert(3)">安全文字</text></svg>';
    const clean = sanitizeCompositionSvg(svg);
    expect(clean).toContain("安全文字");
    expect(clean).not.toMatch(/script|foreignObject|onload|onclick|alert/i);
  });

  it("rejects non-SVG input", () => {
    expect(sanitizeCompositionSvg("<html><script>alert(1)</script></html>")).toBe("");
  });
});
