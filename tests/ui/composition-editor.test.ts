// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { mountCompositionPreview } from "../../src/ui/composition-preview.js";
import type { CompositionDocument } from "../../src/composition/index.js";

function compositionFixture(): CompositionDocument {
  return {
    schema: "visual-image-studio.composition",
    schemaVersion: 1,
    version: "1.0",
    rendererVersion: "svg-composition-v1",
    title: "提交测试",
    prompt: "A simple scene",
    aspectRatio: "1:1",
    width: 1080,
    height: 1080,
    canvas: { aspectRatio: "1:1", width: 1080, height: 1080, safeArea: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 } },
    camera: "medium",
    visualCenter: "subject",
    lighting: "soft",
    palette: ["#111111"],
    style: ["editorial"],
    meaning: ["clarity"],
    negativeConstraints: [],
    subjects: [{ id: "subject-1", label: "主体", role: "narrative", pose: "standing", emphasis: "primary", x: 0.2, y: 0.2, width: 0.3, height: 0.3 }],
    layers: [{ id: "midground-1", kind: "midground", label: "主体层", description: "subject", depth: 0.5 }],
    textZones: [{ id: "text-1", label: "标题", alignment: "left", x: 0.1, y: 0.1, width: 0.3, height: 0.1 }],
    notes: [],
    requiredContent: [],
    forbiddenContent: [],
  };
}

describe("composition geometry editor", () => {
  it("submits the complete edited document in a revise-composition intent", async () => {
    const document = compositionFixture();
    const intents: unknown[] = [];
    const bridge = {
      read: async () => ({}),
      sendIntent: async (intent: unknown) => {
        intents.push(intent);
        return { ok: true, message: "saved" };
      },
      subscribe: () => () => undefined,
    };
    const mount = window.document.createElement("div");
    const controller = mountCompositionPreview({
      mount,
      bridge,
      input: { svg: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>", document },
    });
    const subjectButton = [...mount.querySelectorAll("button")].find((button) => button.textContent?.includes("主体 · 主体"));
    expect(subjectButton).toBeTruthy();
    subjectButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const saveButton = [...mount.querySelectorAll("button")].find((button) => button.textContent === "保存构图微调");
    expect(saveButton).toBeTruthy();
    saveButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(intents[0]).toMatchObject({
      type: "revise-composition",
      document: { title: "提交测试", subjects: [{ id: "subject-1", x: 0.21, y: 0.2, width: 0.3, height: 0.3 }], textZones: [{ id: "text-1" }] },
    });
    controller.destroy();
  });

  function interactiveSvg(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600" width="1000" height="600">
      <g data-region="subject-1"><rect x="100" y="100" width="300" height="200"/><text x="112" y="130">主体</text></g>
      <g data-region="text-zone-1"><rect x="520" y="120" width="260" height="90"/><text x="532" y="150">标题</text></g>
    </svg>`;
  }

  function pointer(type: string, x: number, y: number, buttons = 1): MouseEvent {
    return new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, buttons });
  }

  function giveSvgLayout(mount: HTMLElement): SVGSVGElement {
    const svg = mount.querySelector("svg") as SVGSVGElement;
    Object.defineProperty(svg, "getBoundingClientRect", { configurable: true, value: () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) });
    for (const rect of [...svg.querySelectorAll("[data-region] > rect")]) {
      const x = Number(rect.getAttribute("x"));
      const y = Number(rect.getAttribute("y"));
      const width = Number(rect.getAttribute("width"));
      const height = Number(rect.getAttribute("height"));
      Object.defineProperty(rect, "getBoundingClientRect", { configurable: true, value: () => ({ left: x, top: y, width, height, right: x + width, bottom: y + height, x, y, toJSON: () => ({}) }) });
    }
    return svg;
  }

  it("moves and resizes a selected region with pointer drag", () => {
    const document = compositionFixture();
    const mount = window.document.createElement("div");
    const controller = mountCompositionPreview({ mount, input: { svg: interactiveSvg(), document } });
    const svg = giveSvgLayout(mount);
    const region = mount.querySelector('[data-region="subject-1"]') as SVGGElement;
    const initialFrameX = Number((mount.querySelector('[data-composition-editor-frame="true"]') as SVGRectElement).getAttribute("x"));
    region.dispatchEvent(pointer("pointerdown", 150, 150));
    svg.dispatchEvent(pointer("pointermove", 200, 180));
    svg.dispatchEvent(pointer("pointerup", 200, 180, 0));
    expect(controller.getDocument()?.subjects[0]).toMatchObject({ x: expect.closeTo(0.25, 3), y: expect.closeTo(0.245, 3) });
    expect(Number((mount.querySelector('[data-composition-editor-frame="true"]') as SVGRectElement).getAttribute("x"))).toBeGreaterThan(initialFrameX);

    const handle = mount.querySelector('[data-composition-editor-handle="resize"]') as SVGRectElement;
    expect(handle).toBeTruthy();
    handle.dispatchEvent(pointer("pointerdown", 300, 300));
    svg.dispatchEvent(pointer("pointermove", 350, 340));
    svg.dispatchEvent(pointer("pointerup", 350, 340, 0));
    expect(controller.getDocument()?.subjects[0]?.width).toBeGreaterThan(0.3);
    controller.destroy();
  });

  it("edits selected subject content text", () => {
    const document = compositionFixture();
    const mount = window.document.createElement("div");
    const controller = mountCompositionPreview({ mount, input: { svg: interactiveSvg(), document } });
    const label = mount.querySelector('input[aria-label="内容文字"]') as HTMLInputElement;
    expect(label).toBeTruthy();
    label.value = "应急杯";
    label.dispatchEvent(new Event("input", { bubbles: true }));
    expect(controller.getDocument()?.subjects[0]?.label).toBe("应急杯");
    expect(mount.querySelector('[data-region="subject-1"] text')?.textContent).toBe("应急杯");
    expect((mount.querySelector('button[aria-label="选择主体：应急杯"]') as HTMLButtonElement | null)?.textContent).toContain("应急杯");
    expect([...mount.querySelectorAll("button")].find((button) => button.textContent === "保存构图微调")?.hasAttribute("disabled")).toBe(false);
    controller.destroy();
  });

  it("exposes creative guidance and saves the selected generation mode", async () => {
    const document = compositionFixture();
    const intents: unknown[] = [];
    const bridge = { read: async () => ({}), sendIntent: async (intent: unknown) => { intents.push(intent); return { ok: true, message: "saved" }; }, subscribe: () => () => undefined };
    const mount = window.document.createElement("div");
    const controller = mountCompositionPreview({ mount, bridge, input: { svg: interactiveSvg(), document } });
    const guidance = mount.querySelector('select[aria-label="生图构图强度"]') as HTMLSelectElement;
    expect(guidance.value).toBe("interpretive");
    guidance.value = "strict";
    guidance.dispatchEvent(new Event("change", { bubbles: true }));
    expect(controller.getDocument()?.compositionGuidance).toBe("strict");
    const save = [...mount.querySelectorAll("button")].find((button) => button.textContent === "保存构图微调") as HTMLButtonElement;
    save.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(intents[0]).toMatchObject({ type: "revise-composition", document: { compositionGuidance: "strict" } });
    controller.destroy();
  });

  it("draws freehand and rect markups, edits instruction, and includes them on save", async () => {
    const document = compositionFixture();
    const intents: unknown[] = [];
    const bridge = { read: async () => ({}), sendIntent: async (intent: unknown) => { intents.push(intent); return { ok: true, message: "saved" }; }, subscribe: () => () => undefined };
    const mount = window.document.createElement("div");
    const controller = mountCompositionPreview({ mount, bridge, input: { svg: interactiveSvg(), document } });
    const svg = giveSvgLayout(mount);
    const freehand = mount.querySelector('button[aria-label="工具：自由画笔"]') as HTMLButtonElement;
    expect(freehand).toBeTruthy();
    freehand.click();
    svg.dispatchEvent(pointer("pointerdown", 200, 200));
    svg.dispatchEvent(pointer("pointermove", 220, 210));
    svg.dispatchEvent(pointer("pointermove", 250, 230));
    svg.dispatchEvent(pointer("pointerup", 250, 230, 0));
    expect(controller.getDocument()?.markups?.some((item) => item.kind === "freehand")).toBe(true);

    const rect = mount.querySelector('button[aria-label="工具：矩形批注"]') as HTMLButtonElement;
    expect(rect).toBeTruthy();
    rect.click();
    svg.dispatchEvent(pointer("pointerdown", 400, 240));
    svg.dispatchEvent(pointer("pointermove", 500, 300));
    svg.dispatchEvent(pointer("pointerup", 500, 300, 0));
    expect(controller.getDocument()?.markups?.some((item) => item.kind === "rect")).toBe(true);

    const instruction = mount.querySelector('textarea[aria-label="批注说明"]') as HTMLTextAreaElement;
    expect(instruction).toBeTruthy();
    instruction.value = "保留这个区域";
    instruction.dispatchEvent(new Event("input", { bubbles: true }));
    const save = [...mount.querySelectorAll("button")].find((button) => button.textContent === "保存构图微调") as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    save.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(intents[0]).toMatchObject({ type: "revise-composition", document: { markups: expect.arrayContaining([expect.objectContaining({ instruction: "保留这个区域" })]) } });
    controller.destroy();
  });

  it("presents a focused stage with a separate readable director notes area", () => {
    const document = compositionFixture();
    const mount = window.document.createElement("div");
    const controller = mountCompositionPreview({
      mount,
      input: {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600"><defs><clipPath id="stage-clip"><rect x="100" y="80" width="600" height="420" rx="20"/></clipPath></defs><rect x="0" y="0" width="1000" height="600"/><g clip-path="url(#stage-clip)"><g data-region="subject-1"><rect x="120" y="100" width="320" height="220"/><text x="130" y="130">主体</text></g></g><text x="700" y="80">DIRECTOR'S BRIEF</text><text x="700" y="110">内嵌说明不应出现在舞台</text></svg>`,
        document,
        directorNotes: ["镜头保持中景，主体留在左侧。", "右侧留白承载导演说明。"],
      },
    });
    expect(mount.querySelectorAll('input[type="number"], [role="spinbutton"]').length).toBe(0);
    expect(mount.textContent).not.toContain("x / y / w / h");
    expect(mount.querySelector(".vis-composition-director-notes")).toBeTruthy();
    expect(mount.querySelector(".vis-composition-director-notes")?.textContent).toContain("镜头保持中景");
    const focusedSvg = mount.querySelector("svg");
    expect(focusedSvg?.getAttribute("data-composition-stage-focused")).toBe("true");
    expect(focusedSvg?.getAttribute("viewBox")).toBe("100 80 600 420");
    const svg = giveSvgLayout(mount);
    const region = mount.querySelector('[data-region="subject-1"]') as SVGGElement;
    region.dispatchEvent(pointer("pointerdown", 150, 150));
    svg.dispatchEvent(pointer("pointermove", 200, 170));
    svg.dispatchEvent(pointer("pointerup", 200, 170, 0));
    expect(controller.getDocument()?.subjects[0]?.x).toBeGreaterThan(0.2);
    controller.destroy();
  });

  it("renders a separate inspiration brief from the composition document", () => {
    const document = compositionFixture();
    document.meaning = ["让主体与环境的关系一眼可读"];
    document.requiredContent = ["品牌杯"];
    document.compositionGuidance = "interpretive";
    const mount = window.document.createElement("div");
    const controller = mountCompositionPreview({ mount, input: { svg: interactiveSvg(), document } });

    const inspiration = mount.querySelector('[aria-label="灵感说明"]');
    expect(inspiration).toBeTruthy();
    expect(inspiration?.textContent).toContain("创意核心");
    expect(inspiration?.textContent).toContain("让主体与环境的关系一眼可读");
    expect(inspiration?.textContent).toContain("自由发挥");
    expect(inspiration?.textContent).toContain("品牌杯");
    expect(inspiration?.textContent).toContain("SVG 是分镜意图，不是成图模板");
    controller.destroy();
  });

  it("updates the inspiration guidance when composition strength changes", () => {
    const document = compositionFixture();
    document.meaning = ["让主体与环境的关系一眼可读"];
    document.compositionGuidance = "interpretive";
    const mount = window.document.createElement("div");
    const controller = mountCompositionPreview({ mount, input: { svg: interactiveSvg(), document } });
    const guidance = mount.querySelector('select[aria-label="生图构图强度"]') as HTMLSelectElement;
    const inspiration = () => mount.querySelector('[aria-label="灵感说明"]')?.textContent ?? "";
    const interpretive = inspiration();
    guidance.value = "strict";
    guidance.dispatchEvent(new Event("change", { bubbles: true }));
    const strict = inspiration();
    expect(strict).not.toBe(interpretive);
    expect(strict).toContain("主要提升质感");
    controller.destroy();
  });
});
