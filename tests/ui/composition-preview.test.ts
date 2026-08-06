import { describe, expect, it } from "vitest";
import {
  applyCompositionGeometry,
  nudgeCompositionGeometry,
  sanitizeCompositionSvg,
} from "../../src/ui/composition-preview.js";
import type { CompositionDocument } from "../../src/composition/index.js";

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

  it("updates subject and text-zone geometry without mutating the source document", () => {
    const source: CompositionDocument = {
      schema: "visual-image-studio.composition",
      schemaVersion: 1,
      version: "1.0",
      rendererVersion: "svg-composition-v1",
      title: "微调测试",
      prompt: "A quiet editorial scene",
      aspectRatio: "3:4",
      width: 900,
      height: 1200,
      canvas: {
        aspectRatio: "3:4",
        width: 900,
        height: 1200,
        safeArea: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
      },
      camera: "medium shot",
      visualCenter: "Subject",
      lighting: "soft light",
      palette: ["#111111"],
      style: ["editorial"],
      meaning: ["clarity"],
      negativeConstraints: [],
      subjects: [{ id: "person", label: "人物", role: "subject", pose: "standing", emphasis: "primary", x: 0.2, y: 0.25, width: 0.3, height: 0.4 }],
      layers: [{ id: "mid", kind: "midground", label: "主体", description: "subject", depth: 0.5 }],
      textZones: [{ id: "headline", label: "标题", alignment: "left", x: 0.1, y: 0.1, width: 0.4, height: 0.12 }],
      notes: [],
      requiredContent: [],
      forbiddenContent: [],
    };

    const subjectMoved = nudgeCompositionGeometry(source, { kind: "subject", id: "person" }, { x: 0.01, y: -0.02 });
    expect(subjectMoved.subjects[0]).toMatchObject({ x: 0.21, y: 0.23, width: 0.3, height: 0.4 });
    expect(source.subjects[0]).toMatchObject({ x: 0.2, y: 0.25 });

    const zoneResized = applyCompositionGeometry(subjectMoved, { kind: "text-zone", id: "headline" }, { x: 0.72, y: 0.8, width: 0.5, height: 0.5 });
    expect(zoneResized.textZones[0]).toMatchObject({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
  });

  it("rejects unknown composition targets", () => {
    const document = { subjects: [], textZones: [] } as unknown as CompositionDocument;
    expect(() => applyCompositionGeometry(document, { kind: "subject", id: "missing" }, { x: 0, y: 0, width: 0.2, height: 0.2 })).toThrow();
  });

});
