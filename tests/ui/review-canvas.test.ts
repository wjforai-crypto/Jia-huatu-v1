// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountReviewCanvas, mountVersionComparison } from "../../src/ui/review-canvas.js";
import type { HostBridge, RevisionThumbnail } from "../../src/ui/types.js";

type FakeEvent = { e: Event; target?: FakeObject; selected?: FakeObject[] };

class FakeObject {
  type = "object";
  [key: string]: unknown;

  constructor(options: Record<string, unknown> = {}) {
    Object.assign(this, options);
  }

  set(values: Record<string, unknown>): void {
    Object.assign(this, values);
  }

  setCoords(): void { /* no-op */ }

  getBoundingRect(): { left: number; top: number; width: number; height: number } {
    return {
      left: Number(this.left ?? 0),
      top: Number(this.top ?? 0),
      width: Number(this.width ?? 0) * Number(this.scaleX ?? 1),
      height: Number(this.height ?? 0) * Number(this.scaleY ?? 1),
    };
  }

  toObject(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this)) {
      if (typeof value !== "function") result[key] = value;
    }
    return result;
  }
}

class FakeRect extends FakeObject { type = "rect"; }

class FakeEllipse extends FakeObject {
  type = "ellipse";

  override getBoundingRect(): { left: number; top: number; width: number; height: number } {
    const width = Number(this.rx ?? 0) * 2 * Number(this.scaleX ?? 1);
    const height = Number(this.ry ?? 0) * 2 * Number(this.scaleY ?? 1);
    return { left: Number(this.left ?? 0) - width / 2, top: Number(this.top ?? 0) - height / 2, width, height };
  }
}

class FakePath extends FakeObject { type = "path"; path: string; constructor(path: string, options: Record<string, unknown>) { super(options); this.path = path; } }
class FakeTextbox extends FakeObject { type = "textbox"; text: string; constructor(text: string, options: Record<string, unknown>) { super(options); this.text = text; } }

class FakeCanvas {
  isDrawingMode = false;
  freeDrawingBrush?: { color: string; width: number };
  backgroundImage?: FakeObject;
  readonly objects: FakeObject[] = [];
  readonly handlers = new Map<string, ((event: FakeEvent) => void)[]>();
  activeObject: FakeObject | undefined;
  width = 0;
  height = 0;

  constructor(_element: HTMLCanvasElement, _options?: Record<string, unknown>) {
    lastCanvas = this;
  }

  on(event: string, callback: (event: Record<string, unknown>) => void): void {
    const callbacks = this.handlers.get(event) ?? [];
    callbacks.push(callback as (event: FakeEvent) => void);
    this.handlers.set(event, callbacks);
  }

  emit(event: string, payload: FakeEvent): void {
    for (const callback of this.handlers.get(event) ?? []) callback(payload);
  }

  add(object: FakeObject): void { this.objects.push(object); }
  remove(object: FakeObject): void {
    const index = this.objects.indexOf(object);
    if (index >= 0) this.objects.splice(index, 1);
  }
  clear(): void { this.objects.splice(0); this.activeObject = undefined; }
  renderAll(): void { /* no-op */ }
  setDimensions(dimensions: { width: number; height: number }): void { this.width = dimensions.width; this.height = dimensions.height; }
  setZoom(_zoom: number): void { /* no-op */ }
  getScenePoint(event: Event): { x: number; y: number } {
    const point = event as Event & { scenePoint?: { x: number; y: number }; clientX?: number; clientY?: number };
    return point.scenePoint ?? { x: point.clientX ?? 0, y: point.clientY ?? 0 };
  }
  getObjects(): FakeObject[] { return [...this.objects]; }
  setActiveObject(object: FakeObject): void { this.activeObject = object; }
  discardActiveObject(): void { this.activeObject = undefined; }
  getActiveObject(): FakeObject | undefined { return this.activeObject; }
  dispose(): void { this.clear(); this.handlers.clear(); }
}

let lastCanvas: FakeCanvas | undefined;

vi.mock("fabric", () => ({
  Canvas: FakeCanvas,
  Rect: FakeRect,
  Ellipse: FakeEllipse,
  Path: FakePath,
  Textbox: FakeTextbox,
}));

function pointer(clientX: number, clientY: number): Event {
  const event = new Event("pointer", { bubbles: true }) as Event & { clientX: number; clientY: number; scenePoint: { x: number; y: number } };
  Object.defineProperties(event, {
    clientX: { value: clientX },
    clientY: { value: clientY },
    scenePoint: { value: { x: clientX, y: clientY } },
  });
  return event;
}

const image = { src: "data:image/png;base64,AA==", width: 800, height: 600, revisionId: "review-1" };

async function mountCanvas() {
  const mount = document.createElement("div");
  const controller = mountReviewCanvas({ mount, image });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(lastCanvas).toBeTruthy();
  return { mount, controller, canvas: lastCanvas! };
}

describe("review canvas pointer editing", () => {
  beforeEach(() => { lastCanvas = undefined; });

  it("previews arrow, rectangle, ellipse, and brush using their native shape while dragging", async () => {
    const { controller, mount, canvas } = await mountCanvas();

    controller.setTool("arrow");
    canvas.emit("mouse:down", { e: pointer(10, 20) });
    canvas.emit("mouse:move", { e: pointer(110, 120) });
    expect(canvas.objects.at(-1)?.type).toBe("path");
    expect((canvas.objects.at(-1) as FakePath).path).toContain("M 10 20 L 110 120");
    canvas.emit("mouse:up", { e: pointer(110, 120) });

    controller.setTool("rect");
    canvas.emit("mouse:down", { e: pointer(200, 100) });
    canvas.emit("mouse:move", { e: pointer(300, 220) });
    expect(canvas.objects.at(-1)?.type).toBe("rect");
    canvas.emit("mouse:up", { e: pointer(300, 220) });

    controller.setTool("ellipse");
    canvas.emit("mouse:down", { e: pointer(320, 100) });
    canvas.emit("mouse:move", { e: pointer(420, 220) });
    expect(canvas.objects.at(-1)?.type).toBe("ellipse");
    canvas.emit("mouse:up", { e: pointer(420, 220) });

    controller.setTool("brush");
    canvas.emit("mouse:down", { e: pointer(450, 200) });
    canvas.emit("mouse:move", { e: pointer(520, 260) });
    expect(canvas.objects.at(-1)?.type).toBe("path");
    canvas.emit("mouse:up", { e: pointer(520, 260) });
    expect(controller.getDocument().annotations.map((annotation) => annotation.kind)).toEqual(["arrow", "rect", "ellipse", "brush"]);
    controller.destroy();
  });

  it("auto-selects a finished ellipse and lets a click select an existing ellipse", async () => {
    const { controller, mount, canvas } = await mountCanvas();
    const selectButton = mount.querySelector('button[aria-label="工具：选择"]') as HTMLButtonElement;
    const instruction = mount.querySelector('textarea[aria-label="选中对象指令"]') as HTMLTextAreaElement;

    controller.setTool("ellipse");
    canvas.emit("mouse:down", { e: pointer(40, 40) });
    canvas.emit("mouse:move", { e: pointer(180, 140) });
    canvas.emit("mouse:up", { e: pointer(180, 140) });
    const ellipse = canvas.objects.at(-1)!;
    const firstId = controller.getDocument().annotations[0]?.id;
    expect(ellipse.type).toBe("ellipse");
    expect(canvas.getActiveObject()).toBe(ellipse);
    expect(selectButton.getAttribute("aria-pressed")).toBe("true");
    expect(instruction.value).toBe("");

    controller.setTool("rect");
    canvas.emit("mouse:down", { e: pointer(220, 80) });
    canvas.emit("mouse:move", { e: pointer(320, 180) });
    canvas.emit("mouse:up", { e: pointer(320, 180) });
    expect(controller.getDocument().annotations).toHaveLength(2);
    expect(controller.getDocument().annotations[1]?.id).not.toBe(firstId);

    canvas.emit("mouse:down", { e: pointer(100, 90), target: ellipse });
    expect(canvas.getActiveObject()).toBe(ellipse);
    expect(selectButton.getAttribute("aria-pressed")).toBe("true");
    expect(instruction.value).toBe("");
    controller.destroy();
  });

  it("does not create a second text annotation when dragging an existing label", async () => {
    const { controller, canvas } = await mountCanvas();
    controller.setTool("text");
    canvas.emit("mouse:down", { e: pointer(100, 120) });
    const text = canvas.objects.at(-1)!;
    expect(text.type).toBe("textbox");
    expect(controller.getDocument().annotations).toHaveLength(1);

    canvas.emit("mouse:down", { e: pointer(110, 130), target: text });
    expect(controller.getDocument().annotations).toHaveLength(1);
    controller.destroy();
  });

  it("clears a freehand gesture after pointerup so a repeated pointerup cannot duplicate it", async () => {
    const { controller, canvas } = await mountCanvas();
    controller.setTool("brush");
    canvas.emit("mouse:down", { e: pointer(20, 30) });
    canvas.emit("mouse:move", { e: pointer(60, 90) });
    canvas.emit("mouse:up", { e: pointer(60, 90) });
    canvas.emit("mouse:up", { e: pointer(60, 90) });
    expect(controller.getDocument().annotations).toHaveLength(1);
    controller.destroy();
  });
});

describe("version gallery", () => {
  const revisions: RevisionThumbnail[] = [
    { id: "v1", label: "第一版", src: "data:image/png;base64,AA==" },
    { id: "v2", label: "第二版", src: "data:image/png;base64,Ag==" },
    { id: "v3", label: "第三版", src: "data:image/png;base64,Aw==" },
  ];

  it("renders every revision as a selectable card without the comparison slider", () => {
    const mount = document.createElement("div");
    const controller = mountVersionComparison(mount, revisions);
    const root = controller.element;

    expect(root.querySelectorAll("[data-version-card]")).toHaveLength(revisions.length);
    expect(root.querySelectorAll("button[data-version-select]")).toHaveLength(revisions.length);
    expect(root.querySelectorAll("button[data-version-restore]")).toHaveLength(revisions.length);
    expect(root.querySelector('input[type="range"]')).toBeNull();
    expect(root.textContent).not.toMatch(/前版本|后版本|滑块/);
    expect(root.textContent).toContain("历史版本");
    expect(root.textContent).toContain("点击版本查看大图");
    controller.destroy();
  });

  it("selects the latest revision by default and lets an older card replace the large preview", () => {
    const mount = document.createElement("div");
    const onSelect = vi.fn();
    const controller = mountVersionComparison(mount, revisions, onSelect);
    const root = controller.element;
    const preview = root.querySelector("img[data-version-preview]") as HTMLImageElement;
    const selectButtons = Array.from(root.querySelectorAll("button[data-version-select]")) as HTMLButtonElement[];

    expect(preview.getAttribute("src")).toBe(revisions[2]?.src);
    expect(selectButtons[2]?.getAttribute("aria-pressed")).toBe("true");
    expect(selectButtons[0]?.getAttribute("aria-pressed")).toBe("false");

    (root.querySelector('[data-version-card="v1"]') as HTMLElement).click();

    expect(preview.getAttribute("src")).toBe(revisions[0]?.src);
    expect(root.querySelector('button[data-version-select="v1"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector('button[data-version-select="v3"]')?.getAttribute("aria-pressed")).toBe("false");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("v1");
    controller.destroy();
  });

  it("keeps restore separate from selecting a card and preserves selection across updates", () => {
    const mount = document.createElement("div");
    const onSelect = vi.fn();
    const onRestore = vi.fn();
    const controller = mountVersionComparison(mount, revisions, onSelect, onRestore);
    const root = controller.element;

    (root.querySelector('button[data-version-select][aria-label="选择版本：第二版"]') as HTMLButtonElement).click();
    expect(onRestore).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith("v2");

    const restore = root.querySelector('button[data-version-restore][aria-label="恢复版本：第二版"]') as HTMLButtonElement;
    restore.click();
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith("v2");
    expect(onSelect).toHaveBeenCalledTimes(1);

    controller.update([revisions[0]!, revisions[1]!, { ...revisions[2]!, label: "更新后的第三版" }]);
    expect((root.querySelector("img[data-version-preview]") as HTMLImageElement).getAttribute("src")).toBe(revisions[1]?.src);

    controller.update([revisions[0]!, { ...revisions[2]!, label: "更新后的第三版" }]);
    expect((root.querySelector("img[data-version-preview]") as HTMLImageElement).getAttribute("src")).toBe(revisions[2]?.src);
    expect(root.querySelector('button[data-version-select][aria-pressed="true"]')?.getAttribute("aria-label")).toBe("选择版本：更新后的第三版");
    controller.destroy();
  });

  it("shows a stable empty state when no revisions are supplied", () => {
    const mount = document.createElement("div");
    const controller = mountVersionComparison(mount);
    const root = controller.element;

    expect(root.querySelector("img[data-version-preview]")?.getAttribute("src")).toBe("");
    expect(root.querySelectorAll("[data-version-card]")).toHaveLength(0);
    expect(root.textContent).toContain("暂无历史版本");
    controller.destroy();
  });

  it("keeps gallery selection local while restore remains the only bridge-changing action", async () => {
    const mount = document.createElement("div");
    const sendIntent = vi.fn(async () => ({ ok: true, message: "ok" }));
    const bridge: HostBridge = {
      read: async () => ({}),
      sendIntent,
      subscribe: () => () => { /* no-op */ },
    };
    const controller = mountReviewCanvas({ mount, image, revisions, bridge });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const select = mount.querySelector('button[data-version-select="v1"]') as HTMLButtonElement;
    select.click();
    await Promise.resolve();
    expect((mount.querySelector("img[data-version-preview]") as HTMLImageElement).getAttribute("src")).toBe(revisions[0]?.src);
    expect(sendIntent).not.toHaveBeenCalled();

    const restore = mount.querySelector('button[data-version-restore="v1"]') as HTMLButtonElement;
    restore.click();
    await Promise.resolve();
    expect(sendIntent).toHaveBeenCalledTimes(1);
    expect(sendIntent).toHaveBeenCalledWith({ type: "restore-revision", revisionId: "v1" });
    controller.destroy();
  });
});
