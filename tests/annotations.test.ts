import { describe, expect, it } from "vitest";
import {
  buildEditPrompt,
  normalizeAnnotations,
  type AnnotationInput,
} from "../src/core/annotations.js";

describe("annotation export seam", () => {
  it("exports normalized geometry and separates modify from preserve regions", () => {
    const annotations: AnnotationInput[] = [
      {
        id: "a1",
        kind: "rect",
        mode: "modify",
        instruction: "修复手指结构",
        bounds: { left: 120, top: 80, width: 200, height: 160 },
      },
      {
        id: "a2",
        kind: "ellipse",
        mode: "preserve",
        instruction: "保持面部表情",
        bounds: { left: 500, top: 100, width: 120, height: 120 },
      },
    ];

    const result = normalizeAnnotations(annotations, { width: 800, height: 600 });

    expect(result[0]?.normalizedBounds).toEqual({ x: 0.15, y: 0.1333, width: 0.25, height: 0.2667 });
    expect(result[1]?.mode).toBe("preserve");
  });

  it("builds an edit prompt that explicitly protects unselected content", () => {
    const prompt = buildEditPrompt({
      globalInstruction: "保持原图整体风格",
      annotations: normalizeAnnotations(
        [
          {
            id: "a1",
            kind: "lasso",
            mode: "modify",
            instruction: "删除路人",
            bounds: { left: 20, top: 20, width: 100, height: 200 },
          },
          {
            id: "a2",
            kind: "rect",
            mode: "preserve",
            instruction: "人物脸部完全不变",
            bounds: { left: 300, top: 80, width: 80, height: 90 },
          },
        ],
        { width: 600, height: 800 },
      ),
    });

    expect(prompt).toContain("只修改明确标注为【修改】的区域");
    expect(prompt).toContain("删除路人");
    expect(prompt).toContain("人物脸部完全不变");
    expect(prompt).toContain("其他未标注区域保持不变");
  });
});
