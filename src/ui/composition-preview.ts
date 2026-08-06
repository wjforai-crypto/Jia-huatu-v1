import type { CompositionPreviewInput, CompositionPreviewOptions } from "./types.js";
import type { CompositionDocument, CompositionMarkup, CompositionMarkupKind, NormalizedRect } from "../composition/index.js";

const DEFAULT_TITLE = "构图预演";
const MIN_GEOMETRY_SIZE = 0.04;
const NUDGE_STEP = 0.01;
const MARKUP_POINT_EPSILON = 0.002;

type MarkupPoint = { x: number; y: number };
type EditableCompositionDocument = CompositionDocument & { markups?: CompositionMarkup[] };
type MarkupTool = "select" | CompositionMarkupKind;

export type CompositionGeometryKind = "subject" | "text-zone";

export interface CompositionGeometryTarget {
  kind: CompositionGeometryKind;
  id: string;
}

export interface CompositionGeometryPatch extends NormalizedRect {}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Keep normalized geometry positive and inside the composition canvas. */
function canonicalGeometry(value: Partial<NormalizedRect>): NormalizedRect {
  const width = clamp(finite(value.width, MIN_GEOMETRY_SIZE), MIN_GEOMETRY_SIZE, 1);
  const height = clamp(finite(value.height, MIN_GEOMETRY_SIZE), MIN_GEOMETRY_SIZE, 1);
  return {
    x: round(clamp(finite(value.x, 0), 0, 1 - width)),
    y: round(clamp(finite(value.y, 0), 0, 1 - height)),
    width: round(width),
    height: round(height),
  };
}

function geometryCollection(document: CompositionDocument, target: CompositionGeometryTarget): Array<NormalizedRect & { id: string; label: string }> {
  return target.kind === "subject" ? document.subjects : document.textZones;
}

/** Return the editable geometry targets in stable document order. */
export function listCompositionGeometry(document: CompositionDocument): Array<CompositionGeometryTarget & { label: string }> {
  return [
    ...document.subjects.map((subject) => ({ kind: "subject" as const, id: subject.id, label: subject.label })),
    ...document.textZones.map((zone) => ({ kind: "text-zone" as const, id: zone.id, label: zone.label })),
  ];
}

/**
 * Apply one normalized rectangle edit immutably.  This helper is deliberately
 * UI-local: the host remains responsible for validating and persisting the
 * resulting complete CompositionDocument.
 */
export function applyCompositionGeometry(
  document: CompositionDocument,
  target: CompositionGeometryTarget,
  patch: Partial<NormalizedRect>,
): CompositionDocument {
  const next = clone(document);
  const collection = geometryCollection(next, target);
  const item = collection.find((candidate) => candidate.id === target.id);
  if (!item) throw new Error(`构图元素不存在：${target.kind}/${target.id}`);
  Object.assign(item, canonicalGeometry({ ...item, ...patch }));
  return next;
}

/** Move one subject/text zone by a normalized keyboard step. */
export function nudgeCompositionGeometry(
  document: CompositionDocument,
  target: CompositionGeometryTarget,
  delta: { x?: number; y?: number } = {},
): CompositionDocument {
  const collection = geometryCollection(document, target);
  const item = collection.find((candidate) => candidate.id === target.id);
  if (!item) throw new Error(`构图元素不存在：${target.kind}/${target.id}`);
  return applyCompositionGeometry(document, target, {
    x: item.x + finite(delta.x, 0),
    y: item.y + finite(delta.y, 0),
  });
}

/** Apply a text-label edit immutably while preserving the full composition document. */
export function applyCompositionLabel(
  document: CompositionDocument,
  target: CompositionGeometryTarget,
  label: string,
): CompositionDocument {
  const next = clone(document);
  const collection = geometryCollection(next, target) as Array<{ id: string; label: string }>;
  const item = collection.find((candidate) => candidate.id === target.id);
  if (!item) throw new Error(`构图元素不存在：${target.kind}/${target.id}`);
  item.label = label;
  return next;
}

function markupCollection(document: CompositionDocument): CompositionMarkup[] {
  const source = (document as EditableCompositionDocument).markups;
  return Array.isArray(source) ? source : [];
}

function withMarkups(document: CompositionDocument, markups: CompositionMarkup[]): CompositionDocument {
  const next = clone(document) as EditableCompositionDocument;
  next.markups = markups;
  return next;
}

function normalizePoint(point: Partial<MarkupPoint>): MarkupPoint {
  return { x: round(clamp(finite(point.x, 0))), y: round(clamp(finite(point.y, 0))) };
}

function newMarkupId(): string {
  const randomUuid = typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : undefined;
  return randomUuid ? `markup-${randomUuid}` : `markup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

interface SvgStageTransform {
  originX: number;
  originY: number;
  width: number;
  height: number;
  viewBoxWidth: number;
  viewBoxHeight: number;
}

function parseNumberAttribute(element: Element | null | undefined, name: string): number | undefined {
  const value = Number(element?.getAttribute(name));
  return Number.isFinite(value) ? value : undefined;
}

interface SvgViewBox {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

function svgViewBox(svg: SVGSVGElement): SvgViewBox {
  const viewBox = svg.getAttribute("viewBox")?.trim().split(/[ ,]+/u).map(Number) ?? [];
  const minX = Number.isFinite(viewBox[0]) ? viewBox[0]! : 0;
  const minY = Number.isFinite(viewBox[1]) ? viewBox[1]! : 0;
  const width = Number.isFinite(viewBox[2]) && viewBox[2]! > 0 ? viewBox[2]! : finite(Number(svg.getAttribute("width")), 1);
  const height = Number.isFinite(viewBox[3]) && viewBox[3]! > 0 ? viewBox[3]! : finite(Number(svg.getAttribute("height")), 1);
  return { minX, minY, width, height };
}

interface StageCrop {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

function compositionStageCrop(svg: SVGSVGElement): StageCrop | undefined {
  const stageRect = svg.querySelector("clipPath#stage-clip > rect, [data-composition-stage-rect]");
  const minX = parseNumberAttribute(stageRect, "x");
  const minY = parseNumberAttribute(stageRect, "y");
  const width = parseNumberAttribute(stageRect, "width");
  const height = parseNumberAttribute(stageRect, "height");
  if (minX === undefined || minY === undefined || width === undefined || height === undefined || width <= 0 || height <= 0) return undefined;
  return { minX, minY, width, height };
}

/** Focus the interactive SVG on the actual composition stage, excluding the embedded brief panel. */
function focusCompositionStage(svg: SVGSVGElement): void {
  const crop = compositionStageCrop(svg);
  if (!crop) return;
  svg.setAttribute("data-composition-stage-focused", "true");
  svg.setAttribute("viewBox", `${crop.minX} ${crop.minY} ${crop.width} ${crop.height}`);
  svg.setAttribute("width", String(crop.width));
  svg.setAttribute("height", String(crop.height));
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
}

function svgStageTransform(svg: SVGSVGElement, document: CompositionDocument): SvgStageTransform {
  const viewBox = svgViewBox(svg);
  const allTargets = listCompositionGeometry(document);
  for (const target of allTargets) {
    const index = (target.kind === "subject" ? document.subjects : document.textZones).findIndex((item) => item.id === target.id);
    const region = svg.querySelector(`[data-region="${target.kind === "subject" ? "subject" : "text-zone"}-${index + 1}"]`);
    const rect = region ? Array.from(region.querySelectorAll("rect")).find((candidate) => !candidate.hasAttribute("data-composition-editor-handle")) : null;
    const x = parseNumberAttribute(rect, "x");
    const y = parseNumberAttribute(rect, "y");
    const width = parseNumberAttribute(rect, "width");
    const height = parseNumberAttribute(rect, "height");
    const geometry = geometryCollection(document, target).find((item) => item.id === target.id);
    if (geometry && width && height && width > 0 && height > 0 && x !== undefined && y !== undefined) {
      return {
        originX: x - geometry.x * (width / geometry.width),
        originY: y - geometry.y * (height / geometry.height),
        width: width / geometry.width,
        height: height / geometry.height,
        viewBoxWidth: viewBox.width,
        viewBoxHeight: viewBox.height,
      };
    }
  }
  return { originX: viewBox.minX, originY: viewBox.minY, width: viewBox.width, height: viewBox.height, viewBoxWidth: viewBox.width, viewBoxHeight: viewBox.height };
}

function svgPointFromPointer(svg: SVGSVGElement, event: PointerEvent | MouseEvent, document: CompositionDocument): MarkupPoint {
  const bounds = svg.getBoundingClientRect();
  const viewBox = svgViewBox(svg);
  const localX = viewBox.minX + (bounds.width > 0 ? ((event.clientX - bounds.left) / bounds.width) * viewBox.width : event.clientX);
  const localY = viewBox.minY + (bounds.height > 0 ? ((event.clientY - bounds.top) / bounds.height) * viewBox.height : event.clientY);
  const transform = svgStageTransform(svg, document);
  return normalizePoint({ x: (localX - transform.originX) / transform.width, y: (localY - transform.originY) / transform.height });
}

function svgPointToViewBox(svg: SVGSVGElement, document: CompositionDocument, point: MarkupPoint): MarkupPoint {
  const transform = svgStageTransform(svg, document);
  return { x: transform.originX + point.x * transform.width, y: transform.originY + point.y * transform.height };
}

/**
 * Strip executable and remote SVG surface area before inserting an artifact in
 * the DOM.  The fixed renderer currently emits a foreignObject for notes; it
 * is intentionally removed here because arbitrary HTML in a model-provided
 * SVG is not part of the preview contract.
 */
export function sanitizeCompositionSvg(svg: string): string {
  const source = svg.trim();
  if (!source || !/^<svg(?:\s|>)/i.test(source)) return "";

  if (typeof DOMParser !== "undefined" && typeof XMLSerializer !== "undefined") {
    try {
      const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
      const root = parsed.documentElement;
      if (!root || root.localName.toLowerCase() !== "svg") return "";
      for (const element of Array.from(root.querySelectorAll("script,foreignObject,iframe,object,embed,style,link"))) {
        element.remove();
      }
      // querySelectorAll does not include the root itself.  Include it here
      // so event handlers on the incoming <svg> element cannot survive the
      // sanitizer's DOMParser branch.
      for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
        for (const attribute of Array.from(element.attributes)) {
          const name = attribute.name.toLowerCase();
          const value = attribute.value.trim().toLowerCase();
          if (name.startsWith("on") || name === "style" || name === "href" || name === "xlink:href") {
            element.removeAttribute(attribute.name);
          } else if (value.includes("javascript:") || value.includes("data:text/html") || value.includes("vbscript:")) {
            element.removeAttribute(attribute.name);
          }
        }
      }
      return new XMLSerializer().serializeToString(root);
    } catch {
      // Fall through to the conservative regex sanitizer for headless tests.
    }
  }

  return source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<\/?(?:script|foreignObject|iframe|object|embed|style|link)\b[^>]*>/gi, "")
    .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(?:href|xlink:href)\s*=\s*(?:"[^"]*(?:javascript:|data:text\/html)[^"]*"|'[^']*(?:javascript:|data:text\/html)[^']*'|[^\s>]+)/gi, "")
    .replace(/\b(?:javascript|vbscript):/gi, "");
}

export interface CompositionPreviewController {
  readonly element: HTMLElement;
  update(input: CompositionPreviewInput): void;
  getDocument(): CompositionDocument | undefined;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function addStyle(root: HTMLElement): void {
  root.setAttribute("data-visual-image-studio", "composition-preview");
  root.style.cssText = [
    "display:grid",
    "grid-template-columns:minmax(0,2.2fr) minmax(280px,.85fr)",
    "gap:20px",
    "background:#11181f",
    "color:#f1eee7",
    "border:1px solid rgba(226,219,205,.14)",
    "border-radius:18px",
    "padding:18px",
    "font-family:'Microsoft YaHei','Noto Sans SC',sans-serif",
    "box-shadow:0 16px 48px rgba(0,0,0,.32)",
  ].join(";");
}

export function mountCompositionPreview(options: CompositionPreviewOptions): CompositionPreviewController {
  const root = el("section", "vis-composition-preview");
  addStyle(root);
  const leftColumn = el("div", "vis-composition-left-column");
  leftColumn.style.cssText = "display:flex;flex-direction:column;gap:12px;min-width:0;min-height:0";
  const stage = el("div", "vis-composition-stage");
  stage.style.cssText = "min-height:500px;display:flex;align-items:stretch;justify-content:center;background:#0a0f13;border-radius:14px;overflow:hidden;padding:10px";
  const svgHost = el("div", "vis-composition-svg");
  svgHost.style.cssText = "width:100%;height:100%;display:flex;justify-content:center;align-items:center;min-height:0";
  stage.append(svgHost);
  const directorNotesSection = el("section", "vis-composition-director-notes");
  directorNotesSection.setAttribute("aria-label", "导演说明与构图信息");
  directorNotesSection.style.cssText = "display:flex;flex-direction:column;gap:7px;padding:13px 15px;background:#11181f;border:1px solid rgba(226,219,205,.14);border-radius:12px;min-height:96px";
  const directorNotesHeading = el("h3");
  directorNotesHeading.textContent = "导演说明 / 构图信息";
  directorNotesHeading.style.cssText = "margin:0;color:#d9e3e6;font-size:14px";
  const directorNotesList = el("ul");
  directorNotesList.style.cssText = "margin:0;padding-left:19px;color:#aab9bf;font-size:13px;line-height:1.65";
  directorNotesSection.append(directorNotesHeading, directorNotesList);
  const inspirationSection = el("section", "vis-composition-inspiration");
  inspirationSection.setAttribute("aria-label", "灵感说明");
  inspirationSection.style.cssText = "display:flex;flex-direction:column;gap:10px;padding:14px 15px;background:linear-gradient(135deg,rgba(115,185,197,.08),rgba(216,165,106,.055));border:1px solid rgba(115,185,197,.22);border-radius:12px";
  const inspirationHeading = el("h3");
  inspirationHeading.textContent = "灵感说明";
  inspirationHeading.style.cssText = "margin:0;color:#e3ecee;font-size:14px";
  const inspirationGroups = el("div");
  inspirationGroups.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px";
  const inspirationFootnote = el("p");
  inspirationFootnote.style.cssText = "margin:0;color:#aab9bf;font-size:12px;line-height:1.55";
  inspirationSection.append(inspirationHeading, inspirationGroups, inspirationFootnote);
  leftColumn.append(stage, directorNotesSection, inspirationSection);
  const side = el("aside", "vis-composition-side");
  side.style.cssText = "display:flex;flex-direction:column;gap:14px;min-width:0;padding:4px 2px";
  const eyebrow = el("div");
  eyebrow.style.cssText = "font-size:11px;letter-spacing:.14em;color:#d8a56a;text-transform:uppercase";
  const title = el("h2");
  title.style.cssText = "margin:0;font:600 21px/1.3 Georgia,'Noto Serif SC',serif";
  const trust = el("div");
  trust.style.cssText = "padding:9px 11px;border:1px solid rgba(216,165,106,.28);border-radius:10px;background:rgba(216,165,106,.07);color:#ddc5a2;font-size:12px;line-height:1.5";
  const guidanceSection = el("label", "vis-composition-guidance");
  guidanceSection.style.cssText = "display:grid;gap:6px;padding:10px 11px;border:1px solid rgba(115,185,197,.2);border-radius:10px;background:rgba(115,185,197,.055);color:#cbd9dd;font-size:12px";
  const guidanceTitle = el("span");
  guidanceTitle.textContent = "生图构图强度";
  guidanceTitle.style.cssText = "font-weight:700;color:#e3ecee";
  const guidanceSelect = el("select");
  guidanceSelect.setAttribute("aria-label", "生图构图强度");
  guidanceSelect.style.cssText = "width:100%;box-sizing:border-box;border:1px solid rgba(226,219,205,.18);border-radius:7px;padding:7px 8px;background:#0b1116;color:#eef2f2;font:12px inherit";
  for (const [value, label] of [["interpretive", "灵感优先（推荐）"], ["balanced", "构图平衡"], ["strict", "严格照位"]] as const) {
    const option = el("option");
    option.value = value;
    option.textContent = label;
    guidanceSelect.append(option);
  }
  const guidanceHint = el("span");
  guidanceHint.textContent = "SVG 默认只约束含义、主次、动线与留白，不要求生图模型照着方框描。";
  guidanceHint.style.cssText = "color:#8fa4aa;font-size:11px;line-height:1.5";
  guidanceSection.append(guidanceTitle, guidanceSelect, guidanceHint);
  const geometrySection = el("section", "vis-composition-geometry");
  geometrySection.style.cssText = "display:flex;flex-direction:column;gap:8px;border-top:1px solid rgba(226,219,205,.12);padding-top:12px";
  const geometryHeading = el("h3");
  geometryHeading.textContent = "构图微调";
  geometryHeading.style.cssText = "margin:0;color:#d9e3e6;font-size:14px";
  const geometryHint = el("div");
  geometryHint.style.cssText = "color:#93a6ad;font-size:11px;line-height:1.5";
  geometryHint.textContent = "拖动画面中的构图框或右下角手柄；也可选中后用方向键微移。";
  const geometryList = el("div");
  geometryList.style.cssText = "display:flex;flex-direction:column;gap:5px;max-height:154px;overflow:auto";
  const labelEditor = el("label");
  labelEditor.textContent = "内容文字";
  labelEditor.style.cssText = "display:grid;gap:5px;color:#aab9bf;font-size:11px";
  const labelInput = el("input");
  labelInput.type = "text";
  labelInput.setAttribute("aria-label", "内容文字");
  labelInput.placeholder = "选中主体或文字区后修改内容";
  labelInput.style.cssText = "width:100%;box-sizing:border-box;border:1px solid rgba(226,219,205,.16);border-radius:6px;padding:6px 7px;background:#0b1116;color:#eef2f2;font:12px inherit";
  labelEditor.append(labelInput);
  const saveGeometryButton = el("button");
  saveGeometryButton.type = "button";
  saveGeometryButton.textContent = "保存构图微调";
  saveGeometryButton.style.cssText = "border:1px solid rgba(216,165,106,.55);border-radius:8px;padding:8px 10px;background:#3a2b21;color:#f4e7d4;cursor:pointer;font:600 12px inherit";
  geometrySection.append(geometryHeading, geometryHint, geometryList, labelEditor, saveGeometryButton);

  const markupSection = el("section", "vis-composition-markups");
  markupSection.style.cssText = "display:flex;flex-direction:column;gap:8px;border-top:1px solid rgba(226,219,205,.12);padding-top:12px";
  const markupHeading = el("h3");
  markupHeading.textContent = "构图批注";
  markupHeading.style.cssText = "margin:0;color:#d9e3e6;font-size:14px";
  const markupHint = el("div");
  markupHint.textContent = "选择后可拖动框；用工具在画面上圈选、画线或标记箭头。";
  markupHint.style.cssText = "color:#93a6ad;font-size:11px;line-height:1.5";
  const markupTools = el("div");
  markupTools.style.cssText = "display:flex;gap:5px;flex-wrap:wrap";
  const markupToolButtons: Record<MarkupTool, HTMLButtonElement> = {
    select: el("button"),
    rect: el("button"),
    freehand: el("button"),
    arrow: el("button"),
  };
  const markupToolLabels: Record<MarkupTool, string> = { select: "选择", rect: "矩形批注", freehand: "自由画笔", arrow: "箭头" };
  for (const tool of ["select", "rect", "freehand", "arrow"] as const) {
    const button = markupToolButtons[tool];
    button.type = "button";
    button.textContent = markupToolLabels[tool];
    button.setAttribute("aria-label", `工具：${markupToolLabels[tool]}`);
    button.setAttribute("aria-pressed", tool === "select" ? "true" : "false");
    button.style.cssText = "border:1px solid rgba(226,219,205,.18);border-radius:7px;padding:6px 8px;background:#141f25;color:#dce5e8;cursor:pointer;font:11px inherit";
    markupTools.append(button);
  }
  const markupList = el("div");
  markupList.style.cssText = "display:flex;flex-direction:column;gap:5px;max-height:130px;overflow:auto";
  const markupInstruction = el("textarea");
  markupInstruction.rows = 2;
  markupInstruction.setAttribute("aria-label", "批注说明");
  markupInstruction.placeholder = "选中批注后写下要修改或保护的内容";
  markupInstruction.style.cssText = "resize:vertical;width:100%;box-sizing:border-box;background:#0b1116;color:#eef2f2;border:1px solid rgba(226,219,205,.18);border-radius:8px;padding:7px;font:12px/1.45 inherit";
  const deleteMarkupButton = el("button");
  deleteMarkupButton.type = "button";
  deleteMarkupButton.textContent = "删除选中的批注";
  deleteMarkupButton.setAttribute("aria-label", "删除选中的批注");
  deleteMarkupButton.style.cssText = "align-self:flex-start;border:1px solid rgba(198,103,88,.55);border-radius:7px;padding:6px 8px;background:#2a1a1c;color:#f2d8d5;cursor:pointer;font:11px inherit";
  markupSection.append(markupHeading, markupHint, markupTools, markupList, markupInstruction, deleteMarkupButton);
  const revise = el("textarea");
  revise.rows = 3;
  revise.placeholder = "需要调整的构图、镜头或留白…";
  revise.setAttribute("aria-label", "构图修改说明");
  revise.style.cssText = "resize:vertical;width:100%;box-sizing:border-box;background:#0b1116;color:#eef2f2;border:1px solid rgba(226,219,205,.18);border-radius:10px;padding:10px;font:13px/1.55 inherit";
  const actions = el("div");
  actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
  const reviseButton = el("button");
  reviseButton.type = "button";
  reviseButton.textContent = "带说明修改";
  const approveButton = el("button");
  approveButton.type = "button";
  approveButton.textContent = "确认构图，进入生图";
  for (const button of [reviseButton, approveButton]) {
    button.style.cssText = "border:1px solid rgba(226,219,205,.24);border-radius:9px;padding:9px 12px;background:#1c2a31;color:#eef2f2;cursor:pointer;font:600 12px inherit";
  }
  approveButton.style.background = "#b9783f";
  approveButton.style.borderColor = "#d8a56a";
  const status = el("div");
  status.setAttribute("role", "status");
  status.style.cssText = "min-height:18px;color:#93a6ad;font-size:12px";
  actions.append(reviseButton, approveButton);
  side.append(eyebrow, title, trust, guidanceSection, geometrySection, markupSection, revise, actions, status);
  root.append(leftColumn, side);
  options.mount.replaceChildren(root);

  let draftDocument: CompositionDocument | undefined;
  let renderBaseDocument: CompositionDocument | undefined;
  let selectedTarget: CompositionGeometryTarget | undefined;
  let selectedMarkupId: string | undefined;
  let activeMarkupTool: MarkupTool = "select";
  let dirty = false;
  let lastInputDocumentJson = "";
  let markupCounter = 0;
  type GeometryDragState = {
    mode: "move" | "resize";
    target: CompositionGeometryTarget;
    startClientX: number;
    startClientY: number;
    initial: NormalizedRect;
  };
  let geometryDrag: GeometryDragState | undefined;
  type MarkupDrawState = { points: MarkupPoint[] };
  let markupDraw: MarkupDrawState | undefined;
  let renderedSvg: SVGSVGElement | undefined;

  const cleanTextList = (values: unknown): string[] => Array.isArray(values)
    ? values.filter((value): value is string => typeof value === "string").map((value) => value.trim()).filter(Boolean)
    : [];

  const shortPrompt = (value: unknown): string => {
    const prompt = typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
    if (!prompt) return "先从主体、关系与留白建立清晰画面。";
    return prompt.length > 88 ? `${prompt.slice(0, 88)}…` : prompt;
  };

  /** Render the small, document-backed brief below the stage. */
  const renderInspiration = (document: CompositionDocument | undefined): void => {
    inspirationGroups.replaceChildren();
    const addGroup = (label: string, items: string[]): void => {
      const group = el("section");
      group.style.cssText = "display:flex;flex-direction:column;gap:5px;padding:9px 10px;background:rgba(11,17,22,.45);border:1px solid rgba(226,219,205,.1);border-radius:9px;min-width:0";
      const heading = el("h4");
      heading.textContent = label;
      heading.style.cssText = "margin:0;color:#d8e6e8;font-size:12px";
      const list = el("ul");
      list.style.cssText = "margin:0;padding-left:17px;color:#b8c6ca;font-size:12px;line-height:1.55";
      for (const itemText of items.slice(0, 3)) {
        const item = el("li");
        item.textContent = itemText;
        list.append(item);
      }
      group.append(heading, list);
      inspirationGroups.append(group);
    };

    if (!document) {
      addGroup("创意核心", ["等待构图数据；可先确认主体、关系与留白。"]);
      addGroup("可自由发挥", ["暂无构图强度设定，先保持画面清晰。"]);
      addGroup("必须保留", ["主体关系与文字安全区。"]);
      inspirationFootnote.textContent = "SVG 是分镜意图，不是成图模板。";
      return;
    }

    const meaning = cleanTextList(document.meaning);
    addGroup("创意核心", meaning.length ? meaning.slice(0, 3) : [shortPrompt(document.prompt)]);

    const guidance = document.compositionGuidance ?? "interpretive";
    const freedom = guidance === "strict"
      ? ["主要提升质感，可通过材质、光影与画面细节增强。", "主体位置、比例与文字安全区尽量不改。"]
      : guidance === "balanced"
        ? ["可做克制的造型、节奏与环境优化。", "主体关系、视角与留白保持稳定。"]
        : ["造型、节奏、视角与环境可按画面气质优化。", "保留主体关系、动线与留白，不必照方框描摹。"];
    addGroup("可自由发挥", freedom);

    const required = cleanTextList(document.requiredContent);
    const primarySubjects = Array.isArray(document.subjects)
      ? document.subjects.filter((subject) => subject?.emphasis === "primary").map((subject) => subject.label?.trim()).filter(Boolean)
      : [];
    const textAnchors = Array.isArray(document.textZones)
      ? document.textZones.map((zone) => zone?.label?.trim()).filter(Boolean)
      : [];
    const anchors = [...new Set([...primarySubjects, ...textAnchors])];
    const preserve = required.length ? required.slice(0, 3) : (anchors.length ? anchors.slice(0, 3) : ["主体关系与文字安全区。"]);
    addGroup("必须保留", preserve);
    inspirationFootnote.textContent = "SVG 是分镜意图，不是成图模板。";
  };

  const syncSaveButton = (): void => {
    saveGeometryButton.disabled = !dirty;
    saveGeometryButton.style.opacity = saveGeometryButton.disabled ? ".5" : "1";
  };

  const targetKey = (target: CompositionGeometryTarget): string => `${target.kind}:${target.id}`;
  const documentJson = (document: CompositionDocument): string => JSON.stringify(document);

  const selectedGeometry = (): (NormalizedRect & { id: string; label: string }) | undefined => {
    if (!draftDocument || !selectedTarget) return undefined;
    return geometryCollection(draftDocument, selectedTarget).find((item) => item.id === selectedTarget?.id);
  };

  const selectedMarkup = (): CompositionMarkup | undefined => {
    if (!draftDocument || !selectedMarkupId) return undefined;
    return markupCollection(draftDocument).find((markup) => markup.id === selectedMarkupId);
  };

  const svgElementForRegion = (region: Element): SVGSVGElement | undefined => {
    let current: Element | null = region;
    while (current) {
      if (current.tagName.toLowerCase() === "svg") return current as SVGSVGElement;
      current = current.parentElement;
    }
    return undefined;
  };

  const regionForTarget = (svg: SVGSVGElement, target: CompositionGeometryTarget): Element | undefined => {
    if (!draftDocument) return undefined;
    const collection = target.kind === "subject" ? draftDocument.subjects : draftDocument.textZones;
    const index = collection.findIndex((item) => item.id === target.id);
    return index >= 0 ? svg.querySelector(`[data-region="${target.kind === "subject" ? "subject" : "text-zone"}-${index + 1}"]`) ?? undefined : undefined;
  };

  const geometrySvgRect = (svg: SVGSVGElement, target: CompositionGeometryTarget): NormalizedRect => {
    const geometry = draftDocument ? geometryCollection(draftDocument, target).find((item) => item.id === target.id) : undefined;
    if (!geometry || !draftDocument) return { x: 0, y: 0, width: 0, height: 0 };
    const stage = svgStageTransform(svg, renderBaseDocument ?? draftDocument);
    return { x: stage.originX + geometry.x * stage.width, y: stage.originY + geometry.y * stage.height, width: geometry.width * stage.width, height: geometry.height * stage.height };
  };

  const updateRenderedLabel = (target: CompositionGeometryTarget, label: string): void => {
    if (!renderedSvg) return;
    const text = regionForTarget(renderedSvg, target)?.querySelector("text");
    if (text) text.textContent = label;
  };

  const markDocumentDirty = (next: CompositionDocument, render = true): void => {
    draftDocument = next;
    dirty = true;
    options.onDocumentChange?.(clone(next));
    if (render) renderGeometryEditor();
  };

  const createSvgNode = <K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] =>
    document.createElementNS("http://www.w3.org/2000/svg", tag);

  const setSvgAttributes = (element: Element, attributes: Record<string, string | number>): void => {
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  };

  const capturePointer = (element: Element, event: PointerEvent): void => {
    const candidate = element as Element & { setPointerCapture?: (pointerId: number) => void };
    if (typeof candidate.setPointerCapture !== "function" || !Number.isFinite(event.pointerId)) return;
    try { candidate.setPointerCapture(event.pointerId); } catch { /* synthetic events may not expose a live pointer */ }
  };

  const renderMarkupGraphic = (svg: SVGSVGElement, markup: CompositionMarkup, selected: boolean): SVGGElement => {
    const group = createSvgNode("g");
    group.setAttribute("data-markup-id", markup.id);
    group.setAttribute("role", "button");
    group.setAttribute("tabindex", "0");
    group.setAttribute("aria-label", `选择批注：${markup.instruction || markup.kind}`);
    group.setAttribute("pointer-events", activeMarkupTool === "select" ? "all" : "none");
    const color = selected ? "#f3c27b" : "#e28b7b";
    const points = markup.points.map((point) => svgPointToViewBox(svg, renderBaseDocument ?? draftDocument!, normalizePoint(point)));
    if (markup.kind === "rect" && points.length >= 2) {
      const first = points[0]!;
      const second = points[points.length - 1]!;
      const rect = createSvgNode("rect");
      setSvgAttributes(rect, { x: Math.min(first.x, second.x), y: Math.min(first.y, second.y), width: Math.abs(second.x - first.x), height: Math.abs(second.y - first.y), fill: "#f3c27b", "fill-opacity": selected ? 0.11 : 0.05, stroke: color, "stroke-width": selected ? 3 : 2, "stroke-dasharray": "8 6" });
      group.append(rect);
    } else if (markup.kind === "arrow" && points.length >= 2) {
      const first = points[0]!;
      const second = points[points.length - 1]!;
      const line = createSvgNode("line");
      setSvgAttributes(line, { x1: first.x, y1: first.y, x2: second.x, y2: second.y, stroke: color, "stroke-width": selected ? 4 : 3, "stroke-linecap": "round" });
      const angle = Math.atan2(second.y - first.y, second.x - first.x);
      const size = Math.max(8, Math.min(24, Math.hypot(second.x - first.x, second.y - first.y) * 0.08));
      const head = createSvgNode("path");
      const left = { x: second.x - size * Math.cos(angle - Math.PI / 6), y: second.y - size * Math.sin(angle - Math.PI / 6) };
      const right = { x: second.x - size * Math.cos(angle + Math.PI / 6), y: second.y - size * Math.sin(angle + Math.PI / 6) };
      setSvgAttributes(head, { d: `M ${second.x} ${second.y} L ${left.x} ${left.y} L ${right.x} ${right.y} Z`, fill: color });
      group.append(line, head);
    } else if (markup.kind === "freehand" && points.length >= 2) {
      const path = createSvgNode("path");
      const d = points.map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`).join(" ");
      setSvgAttributes(path, { d, fill: "none", stroke: color, "stroke-width": selected ? 4 : 3, "stroke-linecap": "round", "stroke-linejoin": "round" });
      group.append(path);
    }
    group.addEventListener("pointerdown", (event) => {
      if (activeMarkupTool !== "select") return;
      event.preventDefault();
      event.stopPropagation();
      selectedMarkupId = markup.id;
      selectedTarget = undefined;
      renderGeometryEditor();
    });
    group.addEventListener("click", (event) => {
      if (activeMarkupTool !== "select") return;
      event.preventDefault();
      event.stopPropagation();
      selectedMarkupId = markup.id;
      selectedTarget = undefined;
      renderGeometryEditor();
    });
    group.addEventListener("keydown", (event) => {
      const keyboard = event as KeyboardEvent;
      if (keyboard.key !== "Enter" && keyboard.key !== " ") return;
      keyboard.preventDefault();
      selectedMarkupId = markup.id;
      selectedTarget = undefined;
      renderGeometryEditor();
    });
    return group;
  };

  const renderEditorOverlay = (): void => {
    if (!renderedSvg || !draftDocument) return;
    renderedSvg.querySelector('[data-composition-editor-overlay="true"]')?.remove();
    const overlay = createSvgNode("g");
    overlay.setAttribute("data-composition-editor-overlay", "true");
    overlay.setAttribute("aria-label", "构图编辑层");
    overlay.setAttribute("pointer-events", "none");
    const targets = listCompositionGeometry(draftDocument);
    if (selectedTarget) {
      const rect = geometrySvgRect(renderedSvg, selectedTarget);
      const frame = createSvgNode("rect");
      setSvgAttributes(frame, { x: rect.x, y: rect.y, width: rect.width, height: rect.height, fill: "#f3c27b", "fill-opacity": 0.05, stroke: "#f3c27b", "stroke-width": 3, "stroke-dasharray": "10 6", "pointer-events": "all" });
      frame.setAttribute("data-composition-editor-frame", "true");
      frame.setAttribute("data-target-kind", selectedTarget.kind);
      frame.setAttribute("data-target-id", selectedTarget.id);
      frame.setAttribute("role", "button");
      frame.setAttribute("tabindex", "0");
      frame.setAttribute("aria-label", `拖动${selectedTarget.kind === "subject" ? "主体" : "文字区"}：${selectedGeometry()?.label ?? ""}`);
      frame.addEventListener("pointerdown", (event) => {
        if (activeMarkupTool !== "select") return;
        event.preventDefault();
        event.stopPropagation();
        const geometry = selectedGeometry();
        if (!geometry) return;
        capturePointer(renderedSvg ?? frame, event as PointerEvent);
        geometryDrag = { mode: "move", target: selectedTarget!, startClientX: event.clientX, startClientY: event.clientY, initial: { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height } };
      });
      const handleSize = Math.max(10, Math.min(18, Math.min(rect.width, rect.height) * 0.08));
      const handle = createSvgNode("rect");
      setSvgAttributes(handle, { x: rect.x + rect.width - handleSize / 2, y: rect.y + rect.height - handleSize / 2, width: handleSize, height: handleSize, rx: 2, fill: "#f3c27b", stroke: "#101820", "stroke-width": 2, "pointer-events": "all" });
      handle.setAttribute("data-composition-editor-handle", "resize");
      handle.setAttribute("data-target-kind", selectedTarget.kind);
      handle.setAttribute("data-target-id", selectedTarget.id);
      handle.setAttribute("role", "button");
      handle.setAttribute("tabindex", "0");
      handle.setAttribute("aria-label", `调整${selectedTarget.kind === "subject" ? "主体" : "文字区"}大小`);
      handle.addEventListener("pointerdown", (event) => {
        if (activeMarkupTool !== "select") return;
        event.preventDefault();
        event.stopPropagation();
        const geometry = selectedGeometry();
        if (!geometry) return;
        capturePointer(renderedSvg ?? handle, event as PointerEvent);
        geometryDrag = { mode: "resize", target: selectedTarget!, startClientX: event.clientX, startClientY: event.clientY, initial: { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height } };
      });
      overlay.append(frame, handle);
    }
    for (const markup of markupCollection(draftDocument)) overlay.append(renderMarkupGraphic(renderedSvg, markup, markup.id === selectedMarkupId));
    if (markupDraw && activeMarkupTool !== "select") {
      const preview: CompositionMarkup = { id: "drawing", kind: activeMarkupTool as CompositionMarkupKind, points: markupDraw.points, instruction: "" };
      const graphic = renderMarkupGraphic(renderedSvg, preview, true);
      graphic.setAttribute("data-composition-editor-drawing", "true");
      graphic.setAttribute("pointer-events", "none");
      overlay.append(graphic);
    }
    renderedSvg.append(overlay);
  };

  const renderMarkupList = (): void => {
    markupList.replaceChildren();
    const markups = draftDocument ? markupCollection(draftDocument) : [];
    markupSection.hidden = !draftDocument;
    markupInstruction.disabled = !selectedMarkup();
    markupInstruction.value = selectedMarkup()?.instruction ?? "";
    deleteMarkupButton.disabled = !selectedMarkup();
    deleteMarkupButton.style.opacity = deleteMarkupButton.disabled ? ".5" : "1";
    for (const markup of markups) {
      const button = el("button");
      button.type = "button";
      button.textContent = `${markup.kind === "freehand" ? "自由画笔" : markup.kind === "rect" ? "矩形批注" : "箭头"} · ${markup.instruction || "未填写说明"}`;
      button.setAttribute("aria-label", `选择批注：${markup.instruction || markup.kind}`);
      button.setAttribute("aria-pressed", markup.id === selectedMarkupId ? "true" : "false");
      button.style.cssText = `text-align:left;border:1px solid ${markup.id === selectedMarkupId ? "#d8a56a" : "rgba(226,219,205,.14)"};border-radius:7px;padding:6px 8px;background:${markup.id === selectedMarkupId ? "rgba(183,120,63,.22)" : "#141f25"};color:#dce5e8;cursor:pointer;font:11px inherit`;
      button.addEventListener("click", () => {
        selectedMarkupId = markup.id;
        selectedTarget = undefined;
        activeMarkupTool = "select";
        renderGeometryEditor();
        button.focus();
      });
      markupList.append(button);
    }
  };

  const updateMarkupToolButtons = (): void => {
    for (const tool of ["select", "rect", "freehand", "arrow"] as const) {
      const button = markupToolButtons[tool];
      button.setAttribute("aria-pressed", activeMarkupTool === tool ? "true" : "false");
      button.style.background = activeMarkupTool === tool ? "rgba(183,120,63,.3)" : "#141f25";
      button.style.borderColor = activeMarkupTool === tool ? "#d8a56a" : "rgba(226,219,205,.18)";
    }
  };

  const normalizedClientDelta = (svg: SVGSVGElement, deltaX: number, deltaY: number): MarkupPoint => {
    const bounds = svg.getBoundingClientRect();
    const viewBox = svgViewBox(svg);
    const stage = draftDocument ? svgStageTransform(svg, renderBaseDocument ?? draftDocument) : { width: viewBox.width, height: viewBox.height };
    return { x: bounds.width > 0 ? deltaX / bounds.width * viewBox.width / stage.width : deltaX / stage.width, y: bounds.height > 0 ? deltaY / bounds.height * viewBox.height / stage.height : deltaY / stage.height };
  };

  const handleSvgPointerMove = (event: PointerEvent): void => {
    if (geometryDrag && renderedSvg && draftDocument) {
      const delta = normalizedClientDelta(renderedSvg, event.clientX - geometryDrag.startClientX, event.clientY - geometryDrag.startClientY);
      const patch = geometryDrag.mode === "move"
        ? { x: geometryDrag.initial.x + delta.x, y: geometryDrag.initial.y + delta.y }
        : { width: geometryDrag.initial.width + delta.x, height: geometryDrag.initial.height + delta.y };
      draftDocument = applyCompositionGeometry(draftDocument, geometryDrag.target, patch);
      dirty = true;
      options.onDocumentChange?.(clone(draftDocument));
      renderGeometryEditor();
      event.preventDefault();
      return;
    }
    if (markupDraw && renderedSvg && draftDocument && activeMarkupTool !== "select") {
      const point = svgPointFromPointer(renderedSvg, event, renderBaseDocument ?? draftDocument);
      const previous = markupDraw.points[markupDraw.points.length - 1];
      if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) >= MARKUP_POINT_EPSILON) markupDraw.points.push(point);
      renderEditorOverlay();
      event.preventDefault();
    }
  };

  const handleSvgPointerUp = (): void => {
    geometryDrag = undefined;
    if (!markupDraw || !draftDocument || activeMarkupTool === "select") return;
    const points = markupDraw.points.slice();
    const kind = activeMarkupTool as CompositionMarkupKind;
    markupDraw = undefined;
    if (points.length < 2) {
      renderEditorOverlay();
      return;
    }
    const markup: CompositionMarkup = { id: `markup-${++markupCounter}-${newMarkupId().slice(-8)}`, kind, points, instruction: "" };
    draftDocument = withMarkups(draftDocument, [...markupCollection(draftDocument), markup]);
    selectedMarkupId = markup.id;
    selectedTarget = undefined;
    dirty = true;
    activeMarkupTool = "select";
    options.onDocumentChange?.(clone(draftDocument));
    renderGeometryEditor();
  };

  const bindSvgInteractions = (svg: SVGSVGElement): void => {
    renderedSvg = svg;
    svg.addEventListener("pointerdown", (event) => {
      if (activeMarkupTool === "select") return;
      if (!draftDocument) return;
      markupDraw = { points: [svgPointFromPointer(svg, event, renderBaseDocument ?? draftDocument)] };
      capturePointer(svg, event);
      event.preventDefault();
      event.stopPropagation();
      renderEditorOverlay();
    });
    svg.addEventListener("pointermove", handleSvgPointerMove as EventListener);
    svg.addEventListener("pointerup", handleSvgPointerUp as EventListener);
    svg.addEventListener("pointercancel", handleSvgPointerUp as EventListener);
  };

  for (const tool of ["select", "rect", "freehand", "arrow"] as const) {
    markupToolButtons[tool].addEventListener("click", () => {
      activeMarkupTool = tool;
      if (tool !== "select") selectedMarkupId = undefined;
      updateMarkupToolButtons();
      renderMarkupList();
      renderEditorOverlay();
    });
  }
  markupInstruction.addEventListener("input", () => {
    const selected = selectedMarkup();
    if (!selected || !draftDocument) return;
    const next = markupCollection(draftDocument).map((markup) => markup.id === selected.id ? { ...markup, instruction: markupInstruction.value } : markup);
    draftDocument = withMarkups(draftDocument, next);
    dirty = true;
    syncSaveButton();
    options.onDocumentChange?.(clone(draftDocument));
    renderMarkupList();
    renderEditorOverlay();
  });
  guidanceSelect.addEventListener("change", () => {
    if (!draftDocument) return;
    draftDocument = clone(draftDocument);
    draftDocument.compositionGuidance = guidanceSelect.value === "strict"
      ? "strict"
      : guidanceSelect.value === "balanced"
        ? "balanced"
        : "interpretive";
    dirty = true;
    syncSaveButton();
    options.onDocumentChange?.(clone(draftDocument));
    renderInspiration(draftDocument);
    status.textContent = "已调整生图构图强度；保存构图微调后生效。";
  });
  deleteMarkupButton.addEventListener("click", () => {
    if (!selectedMarkup() || !draftDocument) return;
    draftDocument = withMarkups(draftDocument, markupCollection(draftDocument).filter((markup) => markup.id !== selectedMarkupId));
    selectedMarkupId = undefined;
    dirty = true;
    options.onDocumentChange?.(clone(draftDocument));
    renderGeometryEditor();
  });

  const renderGeometryEditor = (): void => {
    geometryList.replaceChildren();
    renderInspiration(draftDocument);
    if (!draftDocument) {
      geometrySection.hidden = true;
      guidanceSection.hidden = true;
      saveGeometryButton.hidden = true;
      markupSection.hidden = true;
      labelInput.value = "";
      labelInput.disabled = true;
      return;
    }
    guidanceSection.hidden = false;
    guidanceSelect.value = draftDocument.compositionGuidance ?? "interpretive";
    geometrySection.hidden = false;
    saveGeometryButton.hidden = false;
    const rendered = svgHost.querySelector("svg");
    if (rendered) {
      const svg = rendered as SVGSVGElement;
      if (renderedSvg !== svg) bindSvgInteractions(svg);
      for (const region of Array.from(rendered.querySelectorAll("[data-region]"))) {
        const regionName = region.getAttribute("data-region") ?? "";
        const subjectMatch = /^subject-(\d+)$/.exec(regionName);
        const textZoneMatch = /^text-zone-(\d+)$/.exec(regionName);
        const index = Number(subjectMatch?.[1] ?? textZoneMatch?.[1]) - 1;
        const kind: CompositionGeometryKind | undefined = subjectMatch ? "subject" : textZoneMatch ? "text-zone" : undefined;
        const item = kind === "subject" ? draftDocument.subjects[index] : kind === "text-zone" ? draftDocument.textZones[index] : undefined;
        if (!kind || !item) continue;
        const target = { kind, id: item.id } satisfies CompositionGeometryTarget;
        region.setAttribute("tabindex", "0");
        region.setAttribute("role", "button");
        region.setAttribute("aria-label", `选择${kind === "subject" ? "主体" : "文字区"}：${item.label}`);
        if (selectedTarget && targetKey(selectedTarget) === targetKey(target)) region.setAttribute("opacity", "0.2");
        else region.removeAttribute("opacity");
        if (region.getAttribute("data-composition-editor-bound") !== "true") {
          region.addEventListener("pointerdown", (event) => {
            if (activeMarkupTool !== "select") return;
            const pointer = event as PointerEvent;
            pointer.preventDefault();
            pointer.stopPropagation();
            selectedTarget = target;
            selectedMarkupId = undefined;
            const geometry = selectedGeometry();
            capturePointer(renderedSvg ?? region, pointer);
            if (geometry) geometryDrag = { mode: "move", target, startClientX: pointer.clientX, startClientY: pointer.clientY, initial: { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height } };
            renderGeometryEditor();
          });
          region.addEventListener("click", () => {
            selectedTarget = target;
            selectedMarkupId = undefined;
            renderGeometryEditor();
          });
          region.addEventListener("keydown", (event: Event) => {
            const keyboard = event as KeyboardEvent;
            if (keyboard.key === "Enter" || keyboard.key === " ") {
              keyboard.preventDefault();
              selectedTarget = target;
              selectedMarkupId = undefined;
              renderGeometryEditor();
            }
          });
          region.setAttribute("data-composition-editor-bound", "true");
        }
      }
    }
    const targets = listCompositionGeometry(draftDocument);
    if (!targets.some((target) => selectedTarget && targetKey(target) === targetKey(selectedTarget))) {
      selectedTarget = targets[0] ? { kind: targets[0].kind, id: targets[0].id } : undefined;
    }
    for (const target of targets) {
      const button = el("button");
      button.type = "button";
      button.textContent = `${target.kind === "subject" ? "主体" : "文字区"} · ${target.label}`;
      button.setAttribute("aria-label", `选择${target.kind === "subject" ? "主体" : "文字区"}：${target.label}`);
      button.setAttribute("aria-pressed", selectedTarget && targetKey(selectedTarget) === targetKey(target) ? "true" : "false");
      button.style.cssText = `text-align:left;border:1px solid ${selectedTarget && targetKey(selectedTarget) === targetKey(target) ? "#d8a56a" : "rgba(226,219,205,.14)"};border-radius:7px;padding:6px 8px;background:${selectedTarget && targetKey(selectedTarget) === targetKey(target) ? "rgba(183,120,63,.22)" : "#141f25"};color:#dce5e8;cursor:pointer;font:11px inherit`;
      button.addEventListener("click", () => {
        selectedTarget = { kind: target.kind, id: target.id };
        selectedMarkupId = undefined;
        renderGeometryEditor();
        button.focus();
      });
      button.addEventListener("keydown", (event) => {
        const keyboard = event as KeyboardEvent;
        const direction = keyboard.key === "ArrowLeft" ? { x: -NUDGE_STEP }
          : keyboard.key === "ArrowRight" ? { x: NUDGE_STEP }
            : keyboard.key === "ArrowUp" ? { y: -NUDGE_STEP }
              : keyboard.key === "ArrowDown" ? { y: NUDGE_STEP }
                : undefined;
        if (!direction || !draftDocument) return;
        keyboard.preventDefault();
        const factor = keyboard.shiftKey ? 5 : 1;
        draftDocument = nudgeCompositionGeometry(draftDocument, { kind: target.kind, id: target.id }, {
          x: direction.x !== undefined ? direction.x * factor : 0,
          y: direction.y !== undefined ? direction.y * factor : 0,
        });
        dirty = true;
        options.onDocumentChange?.(clone(draftDocument));
        renderGeometryEditor();
        const selected = [...geometryList.querySelectorAll("button")].find((item) => item.textContent === button.textContent) as HTMLButtonElement | undefined;
        selected?.focus();
      });
      geometryList.append(button);
    }
    const geometry = selectedGeometry();
    labelInput.disabled = !geometry;
    labelInput.value = geometry ? geometry.label : "";
    labelInput.oninput = () => {
      if (!draftDocument || !selectedTarget || !selectedGeometry()) return;
      draftDocument = applyCompositionLabel(draftDocument, selectedTarget, labelInput.value);
      dirty = true;
      syncSaveButton();
      updateRenderedLabel(selectedTarget, labelInput.value);
      const selectedButton = geometryList.querySelector('button[aria-pressed="true"]');
      if (selectedButton) {
        selectedButton.textContent = `${selectedTarget.kind === "subject" ? "主体" : "文字区"} · ${labelInput.value}`;
        selectedButton.setAttribute("aria-label", `选择${selectedTarget.kind === "subject" ? "主体" : "文字区"}：${labelInput.value}`);
      }
      options.onDocumentChange?.(clone(draftDocument));
      renderMarkupList();
      renderEditorOverlay();
    };
    syncSaveButton();
    renderMarkupList();
    updateMarkupToolButtons();
    renderEditorOverlay();
  };

  const update = (input: CompositionPreviewInput): void => {
    if (input.document) {
      const incoming = clone(input.document);
      const incomingJson = documentJson(incoming);
      // Keep local unsaved edits while the host is echoing the same base
      // snapshot; replace them when a new revision arrives.
      if (!draftDocument || !dirty || incomingJson !== lastInputDocumentJson) {
        draftDocument = incoming;
        renderBaseDocument = clone(incoming);
        dirty = false;
        selectedTarget = undefined;
        selectedMarkupId = undefined;
      }
      lastInputDocumentJson = incomingJson;
    } else {
      draftDocument = undefined;
      renderBaseDocument = undefined;
      selectedTarget = undefined;
      selectedMarkupId = undefined;
      dirty = false;
      lastInputDocumentJson = "";
    }
    const clean = sanitizeCompositionSvg(input.svg);
    renderedSvg = undefined;
    svgHost.replaceChildren();
    if (clean) {
      // The string has gone through the sanitizer above.  It is still marked
      // as an artifact in the UI so users do not mistake it for a generated
      // image.
      svgHost.innerHTML = clean;
      const rendered = svgHost.querySelector("svg");
      if (rendered) {
        focusCompositionStage(rendered as SVGSVGElement);
        rendered.setAttribute("aria-label", input.title?.trim() || DEFAULT_TITLE);
        rendered.style.maxWidth = "100%";
        rendered.style.height = "auto";
        rendered.style.display = "block";
      }
    } else {
      const empty = el("div");
      empty.textContent = "暂时没有可显示的构图 Artifact。";
      empty.style.cssText = "padding:46px 20px;color:#8c9aa0;text-align:center";
      svgHost.append(empty);
    }
    title.textContent = input.title?.trim() || DEFAULT_TITLE;
    eyebrow.textContent = input.aspectRatio ? `构图预演 · ${input.aspectRatio}` : "构图预演";
    trust.textContent = input.artifactTrust === "trusted"
      ? `可信 Artifact${input.rendererVersion ? ` · Renderer ${input.rendererVersion}` : ""}。此处仅供构图确认，不是正式图片。`
      : `已净化 SVG Artifact${input.rendererVersion ? ` · Renderer ${input.rendererVersion}` : ""}。脚本、外部链接和嵌入 HTML 已禁用。`;
    directorNotesList.replaceChildren();
    const directorNotes = input.directorNotes?.filter(Boolean) ?? [];
    if (!directorNotes.length) {
      const item = el("li");
      item.textContent = "暂无额外说明，请结合舞台检查主体、镜头、光线与留白。";
      directorNotesList.append(item);
    } else {
      for (const note of directorNotes) {
        const item = el("li");
        item.textContent = note;
        directorNotesList.append(item);
      }
    }
    renderGeometryEditor();
  };

  reviseButton.addEventListener("click", () => {
    const instruction = revise.value.trim();
    if (!instruction) {
      status.textContent = "请先写下希望调整的构图细节。";
      revise.focus();
      return;
    }
    status.textContent = "已提交构图修改请求，等待宿主处理。";
    options.onRevise?.(instruction);
    if (options.bridge) void options.bridge.sendIntent({ type: "revise-composition", instruction });
  });
  saveGeometryButton.addEventListener("click", () => {
    if (!draftDocument || !dirty) return;
    const document = clone(draftDocument);
    const instruction = revise.value.trim();
    status.textContent = "已提交构图微调，等待宿主创建新的构图版本。";
    options.onDocumentChange?.(clone(document));
    if (!options.bridge) return;
    void options.bridge.sendIntent({
      type: "revise-composition",
      document,
      ...(instruction ? { instruction } : {}),
    }).then((result) => {
      if (result.ok) {
        dirty = false;
        status.textContent = result.message ?? "构图微调已提交，等待宿主更新版本。";
        renderGeometryEditor();
      } else {
        status.textContent = result.error?.userMessage ?? "宿主未接受本次构图微调。";
      }
    }).catch((error: unknown) => {
      status.textContent = `构图微调提交失败：${error instanceof Error ? error.message : String(error)}`;
    });
  });
  approveButton.addEventListener("click", () => {
    status.textContent = "已确认构图，等待宿主创建生图 Effect。";
    options.onApprove?.();
    if (options.bridge) void options.bridge.sendIntent({ type: "approve-composition" });
  });
  update(options.input);

  return {
    element: root,
    update,
    getDocument: () => (draftDocument ? clone(draftDocument) : undefined),
    destroy: () => root.remove(),
  };
}

export class CompositionPreviewPanel {
  readonly controller: CompositionPreviewController;

  constructor(options: CompositionPreviewOptions) {
    this.controller = mountCompositionPreview(options);
  }

  update(input: CompositionPreviewInput): void {
    this.controller.update(input);
  }

  getDocument(): CompositionDocument | undefined {
    return this.controller.getDocument();
  }

  destroy(): void {
    this.controller.destroy();
  }
}
