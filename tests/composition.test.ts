import { describe, expect, it } from "vitest";
import {
  normalizeCompositionSpec,
  renderCompositionSvg,
  type CompositionSpecInput,
} from "../src/core/composition.js";
import {
  COMPOSITION_RENDERER_VERSION,
  compileGenerationEffect,
  createCompositionDocument,
  renderComposition,
  validateCompositionDocument,
} from "../src/composition/index.js";

describe("composition preview seam", () => {
  it("turns a partial visual brief into a bounded composition specification", () => {
    const input: CompositionSpecInput = {
      prompt: "雨夜里，一个保险顾问站在车站灯箱旁，画面克制而有希望",
      aspectRatio: "3:4",
      subjects: [
        {
          label: "保险顾问",
          role: "情绪主体",
          x: -0.2,
          y: 0.18,
          width: 1.4,
          height: 0.62,
          pose: "侧身看向灯箱",
        },
      ],
    };

    const result = normalizeCompositionSpec(input);

    expect(result.aspectRatio).toBe("3:4");
    expect(result.width).toBe(900);
    expect(result.height).toBe(1200);
    expect(result.subjects[0]).toMatchObject({ x: 0, width: 1, label: "保险顾问" });
    expect(result.layers.map((layer) => layer.kind)).toEqual([
      "background",
      "midground",
      "foreground",
    ]);
  });

  it("renders semantic callouts and safely escapes user text in SVG", () => {
    const spec = normalizeCompositionSpec({
      prompt: "人物 < 城市 & 光",
      meaning: ["从孤独走向希望"],
      subjects: [
        {
          label: "人物 <主角>",
          role: "视觉中心",
          x: 0.28,
          y: 0.18,
          width: 0.42,
          height: 0.62,
        },
      ],
    });

    const svg = renderCompositionSvg(spec);

    expect(svg).toContain("<svg");
    expect(svg).toContain("人物 &lt;主角&gt;");
    expect(svg).not.toContain("人物 <主角>");
    expect(svg).toContain("从孤独走向希望");
    expect(svg).toContain("data-region=\"subject-1\"");
  });

  it("validates a versioned document and renders deterministically", () => {
    const document = createCompositionDocument({
      prompt: "A quiet portrait",
      aspectRatio: "16:9",
      subjects: [{ id: "person", label: "person", x: 0.2, y: 0.2, width: 0.3, height: 0.6 }],
    });
    expect(validateCompositionDocument(document).valid).toBe(true);
    const first = renderComposition(document);
    const second = renderComposition(document);
    expect(first.rendererVersion).toBe(COMPOSITION_RENDERER_VERSION);
    expect(first.svg).toBe(second.svg);
    expect(first.sha256).toBe(second.sha256);
    expect(first.svg).toContain(`data-renderer-version="${COMPOSITION_RENDERER_VERSION}"`);
    expect(first.width / first.height).toBeCloseTo(16 / 9, 4);
  });

  it("compiles a generation effect without executing a model", () => {
    const document = createCompositionDocument({ prompt: "A red umbrella in rain", meaning: ["shelter"] });
    const effect = compileGenerationEffect(document, { includePreviewSvg: true });
    expect(effect.type).toBe("GenerationEffect");
    expect(effect.prompt).toContain("A red umbrella in rain");
    expect(effect.preview.svg).toContain("<svg");
    expect(effect.rendererVersion).toBe(COMPOSITION_RENDERER_VERSION);
  });
});
