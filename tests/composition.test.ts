import { describe, expect, it } from "vitest";
import {
  normalizeCompositionSpec,
  renderCompositionSvg,
  type CompositionSpecInput,
} from "../src/core/composition.js";
import {
  COMPOSITION_RENDERER_VERSION,
  buildGenerationPrompt,
  compileGenerationEffect,
  createCompositionDocument,
  renderComposition,
  renderCompositionSvg as renderVersionedCompositionSvg,
  validateCompositionDocument,
} from "../src/composition/index.js";

interface SvgRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function subjectLabelRects(svg: string): SvgRect[] {
  return [...svg.matchAll(/<g data-region="subject-\d+">([\s\S]*?)<\/g>/g)].map((group) => {
    const rects = [...group[1]!.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)];
    const label = rects.at(-1);
    if (!label) throw new Error("Subject label rectangle missing from rendered SVG.");
    return {
      x: Number(label[1]),
      y: Number(label[2]),
      width: Number(label[3]),
      height: Number(label[4]),
    };
  });
}

function decodedTextNodes(svg: string): string[] {
  return [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((match) => match[1]!
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'"));
}

function rectsOverlap(first: SvgRect, second: SvgRect): boolean {
  return Math.min(first.x + first.width, second.x + second.width) > Math.max(first.x, second.x)
    && Math.min(first.y + first.height, second.y + second.height) > Math.max(first.y, second.y);
}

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

  it("keeps overlapping subject label badges separate", () => {
    const document = createCompositionDocument({
      prompt: "cinematic rainy street with one red umbrella",
      aspectRatio: "16:9",
      subjects: [
        { id: "umbrella", label: "Red umbrella", x: 0.68, y: 0.59, width: 0.2, height: 0.31 },
        { id: "street", label: "Wet street", x: 0.06, y: 0.58, width: 0.88, height: 0.35, emphasis: "secondary" },
      ],
      meaning: ["shelter"],
      style: ["cinematic"],
    });

    const svg = renderVersionedCompositionSvg(document);
    const labels = subjectLabelRects(svg);

    expect(labels).toHaveLength(2);
    expect(rectsOverlap(labels[0]!, labels[1]!)).toBe(false);
    expect(svg).toContain('data-marker="subject-bracket"');
    expect(svg).toContain('data-marker="subject-center"');
    expect(svg).not.toContain("<circle");
  });

  it("wraps the right panel without truncating Camera, Visual center, Lighting, or Brief", () => {
    const camera = "A very wide camera framing description";
    const visualCenter = "The primary visual center is the umbrella";
    const lighting = "Soft directional light with a clear rim";
    const prompt = "A long brief that should wrap across multiple right panel lines without losing any words.";
    const document = createCompositionDocument({
      prompt,
      aspectRatio: "3:4",
      camera,
      visualCenter,
      lighting,
      meaning: ["shelter"],
      style: ["cinematic"],
    });

    const text = decodedTextNodes(renderVersionedCompositionSvg(document)).join("");

    expect(text).toContain(camera);
    expect(text).toContain(visualCenter);
    expect(text).toContain(lighting);
    expect(text).toContain(prompt);
  });

  it("compiles a generation effect without executing a model", () => {
    const document = createCompositionDocument({ prompt: "A red umbrella in rain", meaning: ["shelter"] });
    const effect = compileGenerationEffect(document, { includePreviewSvg: true });
    expect(effect.type).toBe("GenerationEffect");
    expect(effect.prompt).toContain("A red umbrella in rain");
    expect(effect.preview.svg).toContain("<svg");
    expect(effect.rendererVersion).toBe(COMPOSITION_RENDERER_VERSION);
  });

  it("preserves composition-stage markups and compiles their instructions", () => {
    const document = createCompositionDocument({
      prompt: "A stable water tank with one slow drop",
      aspectRatio: "16:9",
      markups: [{
        id: "markup-1",
        kind: "freehand",
        points: [{ x: 0.52, y: 0.42 }, { x: 0.61, y: 0.48 }],
        instruction: "把水杯向左靠近水滴",
      }],
    });

    expect(document.markups).toEqual([{
      id: "markup-1",
      kind: "freehand",
      points: [{ x: 0.52, y: 0.42 }, { x: 0.61, y: 0.48 }],
      instruction: "把水杯向左靠近水滴",
    }]);
    expect(validateCompositionDocument(document).valid).toBe(true);
    expect(compileGenerationEffect(document).prompt).toContain("把水杯向左靠近水滴");
  });

  it("treats the SVG as an interpretive storyboard by default instead of tracing exact geometry", () => {
    const document = createCompositionDocument({
      prompt: "A stable water tank with one slow drop and Xiaohei catching it with an emergency cup",
      aspectRatio: "16:9",
      subjects: [
        { id: "tank", label: "稳定的大水箱", role: "metaphor", pose: "still", emphasis: "primary", x: 0.08, y: 0.24, width: 0.42, height: 0.58 },
        { id: "xiaohei", label: "认真接水的小黑", role: "character", pose: "holding a cup", emphasis: "secondary", x: 0.53, y: 0.48, width: 0.18, height: 0.32 },
      ],
      requiredContent: ["exactly one slow drop", "small emergency cup"],
    });

    const prompt = buildGenerationPrompt(document);
    expect(prompt).toContain("interpretive storyboard");
    expect(prompt).toContain("You may improve silhouettes, spacing, scale, perspective, and visual rhythm");
    expect(prompt).toContain("稳定的大水箱");
    expect(prompt).not.toContain("normalized position (0.080,0.240)");
    expect(prompt).not.toContain("size 0.420x0.580");
    expect(prompt).toContain("exactly one slow drop");
  });

  it("supports an explicit strict mode when exact placement really matters", () => {
    const document = createCompositionDocument({
      prompt: "A red umbrella in rain",
      compositionGuidance: "strict",
      subjects: [{ id: "umbrella", label: "red umbrella", role: "subject", pose: "open", emphasis: "primary", x: 0.55, y: 0.12, width: 0.38, height: 0.42 }],
    });

    const prompt = buildGenerationPrompt(document);
    expect(prompt).toContain("Strict composition fidelity");
    expect(prompt).toContain("normalized position (0.550,0.120)");
    expect(prompt).toContain("size 0.380x0.420");
  });
});
