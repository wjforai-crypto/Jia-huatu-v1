import {
  createAnnotationDocument,
  normalizeAnnotationDocument,
  normalizeBounds,
  normalizePoint,
} from "./annotation-document.js";
import type {
  AnnotationDocument,
  AnnotationKind,
  AnnotationMode,
  AnnotationRecord,
  HostBridge,
  ImageSource,
  PixelBounds,
  Point,
  ReviewCanvasOptions,
  RevisionThumbnail,
  StudioTool,
} from "./types.js";

const TOOL_LABELS: Record<StudioTool, string> = {
  select: "选择",
  rect: "矩形",
  ellipse: "椭圆",
  lasso: "套索",
  brush: "笔刷",
  arrow: "箭头",
  text: "文字",
};

const MODE_LABELS: Record<AnnotationMode, string> = {
  modify: "修改",
  preserve: "保护",
  comment: "评论",
  crop: "裁切",
  outpaint: "扩图",
};

type SessionSnapshot = {
  annotations: AnnotationRecord[];
  globalInstruction: string;
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function now(): string {
  return new Date().toISOString();
}

function normalizeImageSource(source: ImageSource): ImageSource {
  if (!source.src || !/^(?:data:image\/[a-z0-9.+-]+;base64,|https?:\/\/)/i.test(source.src)) {
    throw new Error("只支持图片 data URL 或 http(s) URL。");
  }
  if (!Number.isFinite(source.width) || !Number.isFinite(source.height) || source.width <= 0 || source.height <= 0) {
    throw new Error("图片尺寸必须为正数。");
  }
  return { ...source, width: Math.round(source.width), height: Math.round(source.height) };
}

export class AnnotationSession {
  private image: ImageSource;
  private document: AnnotationDocument;
  private undoStack: SessionSnapshot[] = [];
  private redoStack: SessionSnapshot[] = [];

  constructor(image: ImageSource, initialDocument?: AnnotationDocument) {
    this.image = normalizeImageSource(image);
    this.document = initialDocument
      ? normalizeAnnotationDocument(initialDocument)
      : createAnnotationDocument({ sourceImage: this.image });
    if (this.document.sourceImage.width !== this.image.width || this.document.sourceImage.height !== this.image.height) {
      throw new Error("批注文档与原图尺寸不一致。");
    }
  }

  getImage(): ImageSource {
    return { ...this.image };
  }

  setImage(image: ImageSource, initialDocument?: AnnotationDocument): void {
    this.image = normalizeImageSource(image);
    this.document = initialDocument
      ? normalizeAnnotationDocument(initialDocument)
      : createAnnotationDocument({ sourceImage: this.image });
    this.undoStack = [];
    this.redoStack = [];
  }

  getDocument(): AnnotationDocument {
    return clone(this.document);
  }

  setGlobalInstruction(value: string): void {
    this.commit({ annotations: this.document.annotations, globalInstruction: value.trim() });
  }

  add(record: Omit<AnnotationRecord, "normalizedBounds">): AnnotationRecord {
    const bounds = normalizeBounds(record.bounds, this.image);
    const normalizedPoints = record.points?.map((point) => normalizePoint(point, this.image));
    const annotation: AnnotationRecord = {
      ...clone(record),
      id: record.id || `annotation-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      instruction: record.instruction.trim(),
      bounds: {
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
      },
      normalizedBounds: bounds.normalizedBounds,
      ...(normalizedPoints?.length ? { normalizedPoints } : {}),
      createdAt: record.createdAt ?? now(),
      updatedAt: now(),
    };
    this.commit({ annotations: [...this.document.annotations, annotation], globalInstruction: this.document.globalInstruction });
    return clone(annotation);
  }

  update(id: string, patch: Partial<Omit<AnnotationRecord, "id" | "normalizedBounds">>): void {
    const current = this.document.annotations.find((annotation) => annotation.id === id);
    if (!current) return;
    const next = { ...current, ...clone(patch), updatedAt: now() };
    const bounds = normalizeBounds(next.bounds, this.image);
    const normalizedPoints = next.points?.map((point) => normalizePoint(point, this.image));
    const annotation: AnnotationRecord = {
      ...next,
      bounds: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height },
      normalizedBounds: bounds.normalizedBounds,
      ...(normalizedPoints?.length ? { normalizedPoints } : {}),
    };
    this.commit({
      annotations: this.document.annotations.map((item) => item.id === id ? annotation : item),
      globalInstruction: this.document.globalInstruction,
    });
  }

  remove(id: string): void {
    if (!this.document.annotations.some((annotation) => annotation.id === id)) return;
    this.commit({
      annotations: this.document.annotations.filter((annotation) => annotation.id !== id),
      globalInstruction: this.document.globalInstruction,
    });
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) return false;
    this.redoStack.push(this.snapshot());
    this.document = this.withSnapshot(previous);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.snapshot());
    this.document = this.withSnapshot(next);
    return true;
  }

  canUndo(): boolean { return this.undoStack.length > 0; }
  canRedo(): boolean { return this.redoStack.length > 0; }

  private snapshot(): SessionSnapshot {
    return { annotations: clone(this.document.annotations), globalInstruction: this.document.globalInstruction };
  }

  private withSnapshot(snapshot: SessionSnapshot): AnnotationDocument {
    return normalizeAnnotationDocument({
      ...this.document,
      annotations: snapshot.annotations,
      globalInstruction: snapshot.globalInstruction,
      updatedAt: now(),
    });
  }

  private commit(snapshot: SessionSnapshot): void {
    this.undoStack.push(this.snapshot());
    this.redoStack = [];
    this.document = this.withSnapshot(snapshot);
  }
}

export interface VersionComparisonController {
  readonly element: HTMLElement;
  update(revisions: RevisionThumbnail[]): void;
  destroy(): void;
}

export function mountVersionComparison(
  mount: HTMLElement,
  revisions: RevisionThumbnail[] = [],
  onSelect?: (id: string) => void,
  onRestore?: (id: string) => void,
): VersionComparisonController {
  const root = document.createElement("section");
  root.className = "vis-version-comparison";
  root.style.cssText = "display:flex;flex-direction:column;gap:10px;border-top:1px solid rgba(226,219,205,.12);padding-top:16px";
  const heading = document.createElement("div");
  heading.style.cssText = "display:flex;justify-content:space-between;gap:12px;align-items:baseline";
  const title = document.createElement("h3");
  title.textContent = "历史版本";
  title.style.cssText = "margin:0;color:#e9e4da;font:600 15px/1.4 Georgia,'Noto Serif SC',serif";
  const hint = document.createElement("span");
  hint.textContent = "点击版本查看大图";
  hint.style.cssText = "font-size:11px;color:#8fa0a8";
  heading.append(title, hint);
  const stage = document.createElement("div");
  stage.style.cssText = "position:relative;aspect-ratio:16/9;min-height:140px;overflow:hidden;background:#0b1116;border-radius:12px;border:1px solid rgba(226,219,205,.13);display:flex;align-items:center;justify-content:center";
  const preview = document.createElement("img");
  preview.dataset.versionPreview = "true";
  preview.className = "vis-version-preview";
  preview.alt = "";
  preview.style.cssText = "display:block;width:100%;height:100%;object-fit:contain;background:#0b1116";
  const empty = document.createElement("p");
  empty.textContent = "暂无历史版本";
  empty.style.cssText = "margin:0;color:#8fa0a8;font-size:12px";
  stage.append(preview, empty);
  const strip = document.createElement("div");
  strip.dataset.versionStrip = "true";
  strip.style.cssText = "display:flex;gap:8px;overflow:auto;padding-bottom:3px;align-items:flex-start";
  root.append(heading, stage, strip);
  mount.append(root);

  let selectedId: string | undefined;
  const update = (items: RevisionThumbnail[]): void => {
    const valid = items.slice();
    const selected = valid.find((item) => item.id === selectedId) ?? valid[valid.length - 1];
    selectedId = selected?.id;
    preview.src = selected?.src ?? "";
    preview.alt = selected ? `当前版本大图：${selected.label}` : "";
    preview.setAttribute("aria-label", selected ? `当前版本大图：${selected.label}` : "历史版本大图预览");
    preview.hidden = !selected;
    empty.hidden = Boolean(selected);
    strip.replaceChildren();
    for (const item of valid) {
      const card = document.createElement("article");
      card.dataset.versionCard = item.id;
      card.className = "vis-version-card";
      card.style.cssText = "display:flex;flex:none;flex-direction:column;gap:4px;align-items:stretch;width:78px";
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.versionSelect = item.id;
      button.className = "vis-version-select";
      button.title = item.label;
      button.setAttribute("aria-label", `选择版本：${item.label}`);
      button.setAttribute("aria-pressed", item.id === selected?.id ? "true" : "false");
      button.style.cssText = `width:78px;height:52px;padding:0;border-radius:7px;overflow:hidden;border:1px solid ${item.id === selected?.id ? "#d8a56a" : "rgba(226,219,205,.16)"};background:#0b1116;cursor:pointer`;
      const thumb = document.createElement("img");
      thumb.dataset.versionThumbnail = item.id;
      thumb.src = item.src;
      thumb.alt = item.label;
      thumb.style.cssText = "width:100%;height:100%;object-fit:cover";
      button.append(thumb);
      const selectRevision = (): void => {
        selectedId = item.id;
        onSelect?.(item.id);
        update(items);
      };
      button.addEventListener("click", selectRevision);
      card.append(button);
      const label = document.createElement("span");
      label.dataset.versionLabel = item.id;
      label.textContent = item.label;
      label.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#aebbc0;font-size:11px;line-height:1.3";
      card.append(label);
      card.addEventListener("click", (event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("button")) return;
        selectRevision();
      });
      const restore = document.createElement("button");
      restore.type = "button";
      restore.dataset.versionRestore = item.id;
      restore.className = "vis-version-restore";
      restore.textContent = "恢复";
      restore.setAttribute("aria-label", `恢复版本：${item.label}`);
      restore.style.cssText = "border:1px solid rgba(216,165,106,.38);border-radius:5px;padding:3px 4px;background:#17232a;color:#ddc5a2;font:11px inherit;cursor:pointer";
      restore.addEventListener("click", (event) => {
        event.stopPropagation();
        onRestore?.(item.id);
      });
      card.append(restore);
      strip.append(card);
    }
  };
  update(revisions);
  return { element: root, update, destroy: () => root.remove() };
}

interface FabricRuntime {
  Canvas: new (element: HTMLCanvasElement, options?: Record<string, unknown>) => FabricCanvasLike;
  Rect: new (options: Record<string, unknown>) => FabricObjectLike;
  Ellipse: new (options: Record<string, unknown>) => FabricObjectLike;
  Polygon: new (points: Point[], options: Record<string, unknown>) => FabricObjectLike;
  Path: new (path: string, options: Record<string, unknown>) => FabricObjectLike;
  Textbox: new (text: string, options: Record<string, unknown>) => FabricObjectLike;
  PencilBrush: new (canvas: FabricCanvasLike) => { color: string; width: number };
  FabricImage: { fromURL(url: string, options?: Record<string, unknown>): Promise<FabricObjectLike> };
}

interface FabricObjectLike {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  rx?: number;
  ry?: number;
  scaleX?: number;
  scaleY?: number;
  angle?: number;
  type?: string;
  data?: Record<string, unknown>;
  set(values: Record<string, unknown>): void;
  setCoords?(): void;
  getBoundingRect?(): PixelBounds;
  toObject?(propertiesToInclude?: string[]): Record<string, unknown>;
}

interface FabricCanvasLike {
  isDrawingMode: boolean;
  freeDrawingBrush?: { color: string; width: number };
  backgroundImage?: FabricObjectLike;
  add(object: FabricObjectLike): void;
  remove(object: FabricObjectLike): void;
  clear(): void;
  renderAll(): void;
  setDimensions(dimensions: { width: number; height: number }): void;
  setZoom?(zoom: number): void;
  getScenePoint(event: Event): Point;
  getObjects(): FabricObjectLike[];
  setActiveObject(object: FabricObjectLike): void;
  discardActiveObject(): void;
  getActiveObject(): FabricObjectLike | undefined;
  on(event: string, callback: (event: Record<string, unknown>) => void): void;
  dispose(): void;
}

function buttonStyle(active = false): string {
  return `border:1px solid ${active ? "#d8a56a" : "rgba(226,219,205,.16)"};border-radius:8px;padding:7px 9px;background:${active ? "rgba(183,120,63,.23)" : "#141f25"};color:#dce5e8;cursor:pointer;font:12px 'Microsoft YaHei','Noto Sans SC',sans-serif;white-space:nowrap`;
}

function boundsFromPoints(points: Point[]): PixelBounds {
  if (!points.length) return { left: 0, top: 0, width: 0, height: 0 };
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/**
 * Fabric's `left`/`top` are origin-dependent (ellipses use a centre origin),
 * so prefer its absolute bounding box when available.  The fallback keeps
 * this helper useful with the tiny Fabric doubles used by unit tests.
 */
export function objectBounds(object: FabricObjectLike): PixelBounds {
  const bounding = object.getBoundingRect?.();
  if (bounding && Number.isFinite(bounding.left) && Number.isFinite(bounding.top)
    && Number.isFinite(bounding.width) && Number.isFinite(bounding.height)) {
    return {
      left: bounding.left,
      top: bounding.top,
      width: bounding.width,
      height: bounding.height,
    };
  }
  const scaleX = object.scaleX ?? 1;
  const scaleY = object.scaleY ?? 1;
  if (object.type === "ellipse" && object.rx !== undefined && object.ry !== undefined) {
    const width = object.rx * 2 * scaleX;
    const height = object.ry * 2 * scaleY;
    return {
      left: (object.left ?? 0) - width / 2,
      top: (object.top ?? 0) - height / 2,
      width,
      height,
    };
  }
  return {
    left: object.left ?? 0,
    top: object.top ?? 0,
    width: (object.width ?? 0) * scaleX,
    height: (object.height ?? 0) * scaleY,
  };
}

export interface AnnotationRenderPlan {
  annotationId: string;
  kind: AnnotationKind;
  mode: AnnotationMode;
  bounds: PixelBounds;
  points?: Point[];
  /** A deterministic Fabric path for path-like annotations. */
  path?: string;
  text?: string;
  /** Presentation-only style hints retained from Fabric serialization. */
  fabricObject?: Record<string, unknown>;
}

function finitePoint(point: Point): Point {
  return {
    x: Number.isFinite(point.x) ? point.x : 0,
    y: Number.isFinite(point.y) ? point.y : 0,
  };
}

/** Return the two points that make up an arrow head. */
export function arrowHeadPoints(start: Point, end: Point, headSize?: number): { left: Point; right: Point } {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / length;
  const uy = dy / length;
  const head = Math.min(22, Math.max(1, headSize ?? length * 0.22));
  const spread = head * 0.55;
  const baseX = end.x - ux * head;
  const baseY = end.y - uy * head;
  return {
    left: { x: baseX - uy * spread, y: baseY + ux * spread },
    right: { x: baseX + uy * spread, y: baseY - ux * spread },
  };
}

/** Build a deterministic arrow path using both x and y coordinates. */
export function arrowPathFromPoints(start: Point, end: Point): string {
  const head = arrowHeadPoints(start, end);
  return [
    `M ${start.x} ${start.y} L ${end.x} ${end.y}`,
    `M ${head.left.x} ${head.left.y} L ${end.x} ${end.y} L ${head.right.x} ${head.right.y}`,
  ].join(" ");
}

/** Alias kept explicit for callers that describe this as a geometry helper. */
export const buildArrowPath = arrowPathFromPoints;

function pointsPath(points: Point[], close = false): string {
  if (!points.length) return "";
  const first = points[0];
  if (!first) return "";
  const rest = points.slice(1);
  const path = `M ${first.x} ${first.y}${rest.map((point) => ` L ${point.x} ${point.y}`).join("")}`;
  return close ? `${path} Z` : path;
}

/**
 * Build the presentation objects that must exist for a document.  Keeping
 * this as a pure plan makes undo/redo and initial-document restoration
 * testable without a browser or Fabric runtime.
 */
export function buildAnnotationRenderPlan(document: AnnotationDocument): AnnotationRenderPlan[] {
  const normalized = normalizeAnnotationDocument(document);
  return normalized.annotations.map((record) => {
    const points = record.points?.map(finitePoint);
    const plan: AnnotationRenderPlan = {
      annotationId: record.id,
      kind: record.kind,
      mode: record.mode,
      bounds: { ...record.bounds },
      ...(points?.length ? { points } : {}),
      ...(record.fabricObject ? { fabricObject: clone(record.fabricObject) } : {}),
    };
    if (record.kind === "arrow" && points && points.length >= 2) {
      const start = points[0];
      const end = points[points.length - 1];
      if (start && end) plan.path = arrowPathFromPoints(start, end);
    } else if ((record.kind === "brush" || record.kind === "lasso") && points?.length) {
      plan.path = pointsPath(points, record.kind === "lasso");
    } else if (record.kind === "text") {
      const text = record.fabricObject?.text;
      plan.text = typeof text === "string" && text.trim() ? text : record.instruction || "在此输入说明";
    }
    if (!plan.path && (record.kind === "arrow" || record.kind === "brush" || record.kind === "lasso")) {
      const restoredPath = fabricPathString(record.fabricObject?.path);
      if (restoredPath) plan.path = restoredPath;
    }
    return plan;
  });
}

/** Transform stored path points when Fabric moves or scales an object. */
export function transformAnnotationPoints(points: Point[] | undefined, previous: PixelBounds, next: PixelBounds): Point[] | undefined {
  if (!points?.length) return undefined;
  const sx = previous.width > 0 ? next.width / previous.width : 1;
  const sy = previous.height > 0 ? next.height / previous.height : 1;
  return points.map((point) => ({
    x: next.left + (point.x - previous.left) * sx,
    y: next.top + (point.y - previous.top) * sy,
  }));
}

function kindForTool(tool: StudioTool): AnnotationKind {
  return tool;
}

const FABRIC_STYLE_KEYS = [
  "fill", "stroke", "strokeWidth", "opacity", "visible", "shadow", "strokeDashArray",
  "strokeLineCap", "strokeLineJoin", "fontSize", "fontFamily", "fontWeight", "fontStyle",
  "underline", "textAlign", "lineHeight", "charSpacing", "backgroundColor", "padding",
  "angle", "skewX", "skewY",
] as const;

function fabricStyleOptions(hint: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!hint) return {};
  const result: Record<string, unknown> = {};
  for (const key of FABRIC_STYLE_KEYS) {
    if (key in hint) result[key] = hint[key];
  }
  return result;
}

function fabricPathString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return undefined;
  const commands = value.map((segment) => {
    if (!Array.isArray(segment) || !segment.length) return "";
    return segment.map((part) => String(part)).join(" ");
  }).filter(Boolean);
  return commands.length ? commands.join(" ") : undefined;
}

function fabricObjectForPlan(plan: AnnotationRenderPlan, runtime: FabricRuntime): FabricObjectLike {
  const style = fabricStyleOptions(plan.fabricObject);
  const bounds = plan.bounds;
  if (plan.kind === "rect") {
    return new runtime.Rect({ ...style, left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, originX: "left", originY: "top" });
  }
  if (plan.kind === "ellipse") {
    return new runtime.Ellipse({
      ...style,
      left: bounds.left + bounds.width / 2,
      top: bounds.top + bounds.height / 2,
      rx: bounds.width / 2,
      ry: bounds.height / 2,
      originX: "center",
      originY: "center",
    });
  }
  if (plan.kind === "text") {
    const text = plan.text ?? "在此输入说明";
    return new runtime.Textbox(text, {
      ...style,
      left: bounds.left,
      top: bounds.top,
      width: Math.max(1, bounds.width || Number(plan.fabricObject?.width) || 180),
      ...(bounds.height > 0 ? { height: bounds.height } : {}),
      originX: "left",
      originY: "top",
    });
  }
  const path = plan.path
    ?? fabricPathString(plan.fabricObject?.path)
    ?? pointsPath(plan.points ?? []);
  return new runtime.Path(path || `M ${bounds.left} ${bounds.top}`, {
    ...style,
    fill: style.fill ?? (plan.kind === "lasso" ? "rgba(216,165,106,.08)" : ""),
  });
}

export interface ReviewCanvasController {
  readonly element: HTMLElement;
  readonly session: AnnotationSession;
  getDocument(): AnnotationDocument;
  setTool(tool: StudioTool): void;
  setMode(mode: AnnotationMode): void;
  setImage(source: ImageSource, initialDocument?: AnnotationDocument): Promise<void>;
  updateRevisions(revisions: RevisionThumbnail[]): void;
  undo(): void;
  redo(): void;
  destroy(): void;
}

export function mountReviewCanvas(options: ReviewCanvasOptions): ReviewCanvasController {
  if (!options.image) throw new Error("审图画布需要原图。");
  const session = new AnnotationSession(options.image, options.initialDocument);
  const root = document.createElement("section");
  root.className = "vis-review-canvas";
  root.setAttribute("data-visual-image-studio", "review-canvas");
  root.style.cssText = "display:grid;grid-template-columns:minmax(0,1fr) 258px;grid-template-rows:auto minmax(340px,1fr) auto;gap:12px;background:#10171c;color:#e7eeef;border:1px solid rgba(226,219,205,.14);border-radius:18px;padding:14px;font-family:'Microsoft YaHei','Noto Sans SC',sans-serif;min-height:560px;box-sizing:border-box";
  const toolbar = document.createElement("div");
  toolbar.style.cssText = "grid-column:1/-1;display:flex;align-items:center;gap:6px;flex-wrap:wrap;border-bottom:1px solid rgba(226,219,205,.1);padding-bottom:10px";
  const toolButtons = new Map<StudioTool, HTMLButtonElement>();
  let activeTool: StudioTool = "select";
  let activeMode: AnnotationMode = "modify";
  for (const tool of Object.keys(TOOL_LABELS) as StudioTool[]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = TOOL_LABELS[tool];
    button.setAttribute("aria-label", `工具：${TOOL_LABELS[tool]}`);
    toolButtons.set(tool, button);
    button.addEventListener("click", () => {
      activeTool = tool;
      updateToolbar();
      // Brush/lasso use the custom pointer pipeline below so every path is
      // registered in AnnotationSession.  Fabric's native drawing mode would
      // create an additional untracked `path:created` object.
      if (fabricCanvas) fabricCanvas.isDrawingMode = false;
      updateCanvasInteractionMode();
    });
    toolbar.append(button);
  }
  const separator = document.createElement("span");
  separator.style.cssText = "width:1px;height:22px;background:rgba(226,219,205,.14);margin:0 4px";
  toolbar.append(separator);
  const modeButtons = new Map<AnnotationMode, HTMLButtonElement>();
  for (const mode of Object.keys(MODE_LABELS) as AnnotationMode[]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = MODE_LABELS[mode];
    button.setAttribute("aria-label", `批注语义：${MODE_LABELS[mode]}`);
    modeButtons.set(mode, button);
    button.addEventListener("click", () => {
      activeMode = mode;
      updateToolbar();
    });
    toolbar.append(button);
  }
  const undoButton = document.createElement("button");
  undoButton.type = "button";
  undoButton.textContent = "撤销";
  undoButton.setAttribute("aria-label", "撤销");
  const redoButton = document.createElement("button");
  redoButton.type = "button";
  redoButton.textContent = "重做";
  redoButton.setAttribute("aria-label", "重做");
  toolbar.append(undoButton, redoButton);

  const stage = document.createElement("div");
  stage.style.cssText = "position:relative;min-width:0;min-height:340px;background:#090e12;border-radius:13px;overflow:auto;display:flex;align-items:center;justify-content:center;outline:none";
  stage.tabIndex = 0;
  const baseImage = document.createElement("img");
  baseImage.alt = options.image.label ?? "审图原图";
  baseImage.draggable = false;
  baseImage.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);display:block;pointer-events:none;user-select:none;z-index:0";
  const canvasElement = document.createElement("canvas");
  canvasElement.setAttribute("aria-label", "审图画布");
  canvasElement.style.cssText = "display:block;max-width:none;position:relative;z-index:1;box-shadow:0 12px 32px rgba(0,0,0,.36)";
  stage.append(baseImage, canvasElement);
  const side = document.createElement("aside");
  side.style.cssText = "display:flex;flex-direction:column;gap:9px;min-width:0;background:#151f25;border:1px solid rgba(226,219,205,.1);border-radius:12px;padding:12px;box-sizing:border-box";
  const sideTitle = document.createElement("h3");
  sideTitle.textContent = "选中对象指令";
  sideTitle.style.cssText = "font:600 14px/1.4 Georgia,'Noto Serif SC',serif;margin:0;color:#e9e4da";
  const instruction = document.createElement("textarea");
  instruction.rows = 5;
  instruction.placeholder = "先在画布选择一个批注，再写清楚要修改、保护或说明什么…";
  instruction.setAttribute("aria-label", "选中对象指令");
  instruction.style.cssText = "resize:vertical;min-height:84px;width:100%;box-sizing:border-box;border-radius:9px;border:1px solid rgba(226,219,205,.16);background:#0b1116;color:#e7eeef;padding:9px;font:12px/1.6 inherit";
  const globalLabel = document.createElement("label");
  globalLabel.textContent = "全局指令";
  globalLabel.style.cssText = "font-size:12px;color:#aab9bf";
  const globalInstruction = document.createElement("textarea");
  globalInstruction.rows = 3;
  globalInstruction.placeholder = "保持未标注区域、人物身份和整体风格…";
  globalInstruction.setAttribute("aria-label", "全局修图指令");
  globalInstruction.style.cssText = instruction.style.cssText;
  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.textContent = "删除选中批注";
  deleteButton.style.cssText = buttonStyle();
  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.textContent = "保存批注草稿";
  saveButton.style.cssText = buttonStyle();
  const requestButton = document.createElement("button");
  requestButton.type = "button";
  requestButton.textContent = "提交返修请求";
  requestButton.style.cssText = buttonStyle(true);
  const status = document.createElement("div");
  status.setAttribute("role", "status");
  status.style.cssText = "min-height:32px;color:#8fa0a8;font-size:11px;line-height:1.5";
  side.append(sideTitle, instruction, globalLabel, globalInstruction, deleteButton, saveButton, requestButton, status);

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.setAttribute("aria-label", "导入图片");
  fileInput.style.cssText = "position:absolute;width:1px;height:1px;opacity:0;pointer-events:none";
  const importButton = document.createElement("button");
  importButton.type = "button";
  importButton.textContent = "导入图片";
  importButton.style.cssText = buttonStyle();
  toolbar.append(importButton, fileInput);
  const comparisonMount = document.createElement("div");
  comparisonMount.style.cssText = "grid-column:1/-1";
  root.append(toolbar, stage, side, comparisonMount);
  options.mount.replaceChildren(root);
  let selectedId: string | undefined;
  let fabricCanvas: FabricCanvasLike | undefined;
  let fabricRuntime: FabricRuntime | undefined;
  let transientObject: FabricObjectLike | undefined;

  const fitCanvasToStage = (source: ImageSource): void => {
    if (!fabricCanvas) return;
    const availableWidth = Math.max(320, (stage.clientWidth || 960) - 16);
    const availableHeight = 720;
    const scale = Math.min(1, availableWidth / source.width, availableHeight / source.height);
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    fabricCanvas.setDimensions({ width, height });
    fabricCanvas.setZoom?.(scale);
    baseImage.src = source.src;
    baseImage.style.width = `${width}px`;
    baseImage.style.height = `${height}px`;
  };
  let pointerStart: Point | undefined;
  let pointerPoints: Point[] = [];
  let rebuildingObjects = false;

  /** Keep Fabric's native selection/move gesture separate from annotation drawing. */
  const updateCanvasInteractionMode = (): void => {
    if (!fabricCanvas) return;
    const selectable = activeTool === "select";
    for (const object of fabricCanvas.getObjects()) {
      object.set({ selectable, evented: true });
    }
    fabricCanvas.renderAll();
  };

  const activateSelectTool = (): void => {
    activeTool = "select";
    updateToolbar();
    updateCanvasInteractionMode();
  };

  const comparison = mountVersionComparison(
    comparisonMount,
    options.revisions ?? [],
    (revisionId) => {
      status.textContent = `已选择版本 ${revisionId}，仅在当前图库中预览。`;
    },
    (revisionId) => {
      status.textContent = `正在请求恢复版本 ${revisionId}……`;
      if (options.bridge) {
        void options.bridge.sendIntent({ type: "restore-revision", revisionId }).then((result) => {
          status.textContent = result.ok ? (result.message ?? "恢复请求已提交，等待宿主更新。") : (result.error?.userMessage ?? "宿主未接受恢复请求。");
        });
      }
    },
  );

  const updateToolbar = (): void => {
    for (const [tool, button] of toolButtons) {
      button.style.cssText = buttonStyle(tool === activeTool);
      button.setAttribute("aria-pressed", tool === activeTool ? "true" : "false");
    }
    for (const [mode, button] of modeButtons) {
      button.style.cssText = buttonStyle(mode === activeMode);
      button.setAttribute("aria-pressed", mode === activeMode ? "true" : "false");
    }
    undoButton.disabled = !session.canUndo();
    redoButton.disabled = !session.canRedo();
    undoButton.style.opacity = undoButton.disabled ? ".45" : "1";
    redoButton.style.opacity = redoButton.disabled ? ".45" : "1";
  };

  const selectAnnotation = (id: string | undefined): void => {
    selectedId = id;
    const record = id ? session.getDocument().annotations.find((item) => item.id === id) : undefined;
    instruction.value = record?.instruction ?? "";
    if (fabricCanvas) {
      const object = fabricCanvas.getObjects().find((item) => item.data?.annotationId === id);
      if (object) fabricCanvas.setActiveObject(object);
      else fabricCanvas.discardActiveObject();
      fabricCanvas.renderAll();
    }
  };

  const syncDocument = (): void => {
    options.onDocumentChange?.(session.getDocument());
    updateToolbar();
  };

  /** Reconcile all visible Fabric objects with the document truth. */
  const rebuildFabricObjects = (): void => {
    if (!fabricCanvas || !fabricRuntime) return;
    rebuildingObjects = true;
    try {
      for (const object of [...fabricCanvas.getObjects()]) fabricCanvas.remove(object);
      const plans = buildAnnotationRenderPlan(session.getDocument());
      for (const plan of plans) {
        const object = fabricObjectForPlan(plan, fabricRuntime);
        object.data = { ...(object.data ?? {}), annotationId: plan.annotationId };
        object.set({ data: object.data, selectable: activeTool === "select", evented: true });
        fabricCanvas.add(object);
      }
      const selected = selectedId
        ? fabricCanvas.getObjects().find((object) => object.data?.annotationId === selectedId)
        : undefined;
      if (selected) fabricCanvas.setActiveObject(selected);
      else fabricCanvas.discardActiveObject();
      fabricCanvas.renderAll();
    } finally {
      rebuildingObjects = false;
    }
  };

  const addFabricObject = (object: FabricObjectLike, points?: Point[]): void => {
    if (!fabricCanvas) return;
    const id = `annotation-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const objectBoundsValue = points?.length ? boundsFromPoints(points) : objectBounds(object);
    const record = session.add({
      id,
      kind: kindForTool(activeTool),
      mode: activeMode,
      instruction: instruction.value.trim(),
      bounds: objectBoundsValue,
      ...(points?.length ? { points } : {}),
      fabricObject: object.toObject?.(["data"]) ?? {},
    });
    object.data = { ...(object.data ?? {}), annotationId: record.id };
    object.set({ data: object.data, selectable: activeTool === "select", evented: true });
    fabricCanvas.add(object);
    fabricCanvas.renderAll();
    selectAnnotation(record.id);
    activateSelectTool();
    syncDocument();
  };

  const finishShape = (end: Point): void => {
    if (!fabricRuntime || !fabricCanvas || !pointerStart) return;
    const start = pointerStart;
    const bounds: PixelBounds = {
      left: Math.min(start.x, end.x),
      top: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };
    if (bounds.width < 3 && bounds.height < 3) {
      // A click is not a shape, and the gesture must not leak into a later
      // pointerup when Fabric emits a duplicate/cancelled event.
      pointerStart = undefined;
      return;
    }
    if (transientObject) {
      fabricCanvas.remove(transientObject);
      transientObject = undefined;
    }
    const color = activeMode === "preserve" ? "#73b9c5" : activeMode === "comment" ? "#d8a56a" : "#e27f6f";
    const base = { left: bounds.left, top: bounds.top, fill: "rgba(0,0,0,0.02)", stroke: color, strokeWidth: 3, transparentCorners: false };
    if (activeTool === "rect") addFabricObject(new fabricRuntime.Rect({ ...base, width: bounds.width, height: bounds.height, originX: "left", originY: "top" }));
    if (activeTool === "ellipse") addFabricObject(new fabricRuntime.Ellipse({ ...base, rx: bounds.width / 2, ry: bounds.height / 2, left: bounds.left + bounds.width / 2, top: bounds.top + bounds.height / 2, originX: "center", originY: "center" }));
    if (activeTool === "arrow") {
      const path = arrowPathFromPoints(start, end);
      addFabricObject(new fabricRuntime.Path(path, { fill: "", stroke: color, strokeWidth: 3, selectable: true }), [start, end]);
    }
    pointerStart = undefined;
  };

  const setupFabric = async (): Promise<void> => {
    try {
      const runtime = await import("fabric");
      fabricRuntime = runtime as unknown as FabricRuntime;
      fabricCanvas = new fabricRuntime.Canvas(canvasElement, { preserveObjectStacking: true, selection: true });
      fabricCanvas.isDrawingMode = false;
      fitCanvasToStage(session.getImage());
      rebuildFabricObjects();
      updateCanvasInteractionMode();
      fabricCanvas.renderAll();
      fabricCanvas.on("mouse:down", (event) => {
        const eventTarget = (event as Record<string, unknown>).target as FabricObjectLike | undefined;
        const targetId = eventTarget?.data?.annotationId as string | undefined;
        if (eventTarget && targetId) {
          selectAnnotation(targetId);
          activateSelectTool();
          return;
        }
        const pointer = fabricCanvas?.getScenePoint(event.e as Event);
        if (!pointer || activeTool === "select") return;
        if (activeTool === "text") {
          // Clicking an existing label is a selection/move gesture, not a
          // request to create another placeholder. Fabric continues its
          // native selection handling after this callback returns.
          if (eventTarget) {
            const targetId = eventTarget.data?.annotationId as string | undefined;
            if (targetId) selectAnnotation(targetId);
            return;
          }
          const object = new fabricRuntime!.Textbox(instruction.value.trim() || "在此输入说明", {
            left: pointer.x,
            top: pointer.y,
            width: 180,
            originX: "left",
            originY: "top",
            fill: "#f1eee7",
            fontSize: 22,
            backgroundColor: "rgba(11,17,22,.72)",
          });
          addFabricObject(object);
          // A newly-created label is immediately selected so the next drag
          // moves it instead of creating another text object.
          activateSelectTool();
          return;
        }
        pointerStart = pointer;
        pointerPoints = [pointer];
      });
      fabricCanvas.on("mouse:move", (event) => {
        const pointer = fabricCanvas?.getScenePoint(event.e as Event);
        if (!pointer || !pointerStart || !fabricRuntime || !fabricCanvas || activeTool === "select" || activeTool === "text") return;
        pointerPoints.push(pointer);
        const bounds = { left: Math.min(pointerStart.x, pointer.x), top: Math.min(pointerStart.y, pointer.y), width: Math.abs(pointer.x - pointerStart.x), height: Math.abs(pointer.y - pointerStart.y) };
        if (transientObject) fabricCanvas.remove(transientObject);
        const color = activeMode === "preserve" ? "#73b9c5" : activeMode === "comment" ? "#d8a56a" : "#e27f6f";
        if (activeTool === "brush" || activeTool === "lasso") {
          const points = pointerPoints.length > 1 ? pointerPoints : [pointerStart, pointer];
          const pathData = `M ${points.map((point) => `${point.x} ${point.y}`).join(" L ")}`;
          transientObject = new fabricRuntime.Path(pathData, {
            fill: activeTool === "lasso" ? "rgba(216,165,106,.08)" : "",
            stroke: color,
            strokeWidth: activeTool === "lasso" ? 2 : 4,
            selectable: false,
            evented: false,
          });
        } else if (activeTool === "arrow") {
          transientObject = new fabricRuntime.Path(arrowPathFromPoints(pointerStart, pointer), {
            fill: "",
            stroke: color,
            strokeWidth: 3,
            selectable: false,
            evented: false,
          });
        } else if (activeTool === "ellipse") {
          transientObject = new fabricRuntime.Ellipse({
            left: bounds.left + bounds.width / 2,
            top: bounds.top + bounds.height / 2,
            rx: bounds.width / 2,
            ry: bounds.height / 2,
            originX: "center",
            originY: "center",
            fill: "rgba(0,0,0,.02)",
            stroke: color,
            strokeWidth: 3,
            selectable: false,
            evented: false,
          });
        } else {
          transientObject = new fabricRuntime.Rect({
            ...bounds,
            originX: "left",
            originY: "top",
            fill: "rgba(0,0,0,.02)",
            stroke: color,
            strokeWidth: 3,
            selectable: false,
            evented: false,
          });
        }
        fabricCanvas.add(transientObject);
        fabricCanvas.renderAll();
      });
      fabricCanvas.on("mouse:up", (event) => {
        const pointer = fabricCanvas?.getScenePoint(event.e as Event);
        if (!pointer || !pointerStart || activeTool === "select" || activeTool === "text") return;
        if (activeTool === "brush" || activeTool === "lasso") {
          if (transientObject) {
            fabricCanvas?.remove(transientObject);
            transientObject = undefined;
          }
          const points = pointerPoints.length > 1 ? pointerPoints : [pointerStart, pointer];
          const pathData = `M ${points.map((point) => `${point.x} ${point.y}`).join(" L ")}`;
          const color = activeMode === "preserve" ? "#73b9c5" : activeMode === "comment" ? "#d8a56a" : "#e27f6f";
          addFabricObject(new fabricRuntime!.Path(pathData, { fill: activeTool === "lasso" ? "rgba(216,165,106,.08)" : "", stroke: color, strokeWidth: activeTool === "lasso" ? 2 : 4 }), points);
          pointerStart = undefined;
        } else {
          finishShape(pointer);
        }
        pointerPoints = [];
      });
      const selectedAnnotationId = (event: Record<string, unknown>): string | undefined => {
        const selected = Array.isArray(event.selected) ? event.selected[0] as FabricObjectLike | undefined : undefined;
        return selected?.data?.annotationId as string | undefined;
      };
      fabricCanvas.on("selection:created", (event) => selectAnnotation(selectedAnnotationId(event)));
      fabricCanvas.on("selection:updated", (event) => selectAnnotation(selectedAnnotationId(event)));
      fabricCanvas.on("object:modified", (event) => {
        if (rebuildingObjects) return;
        const object = event.target as FabricObjectLike | undefined;
        const id = object?.data?.annotationId as string | undefined;
        if (!object || !id) return;
        const current = session.getDocument().annotations.find((annotation) => annotation.id === id);
        const bounds = objectBounds(object);
        const transformedPoints = current?.points
          ? transformAnnotationPoints(current.points, current.bounds, bounds)
          : undefined;
        session.update(id, {
          bounds,
          ...(transformedPoints ? { points: transformedPoints } : {}),
          fabricObject: object.toObject?.(["data"]) ?? {},
        });
        syncDocument();
      });
    } catch (error) {
      status.textContent = `画布引擎暂不可用：${error instanceof Error ? error.message : "未知错误"}。可先编辑批注草稿。`;
    }
  };

  const save = async (requestEdit: boolean): Promise<void> => {
    const document = session.getDocument();
    const intent = requestEdit ? { type: "request-image-edit" as const, document } : { type: "save-review" as const, document };
    if (!options.bridge) {
      status.textContent = requestEdit ? "返修批注已准备好，等待宿主接线。" : "批注草稿已在本地 UI 中整理。";
      return;
    }
    const result = await options.bridge.sendIntent(intent);
    status.textContent = result.ok ? (result.message ?? (requestEdit ? "返修请求已提交。" : "批注草稿已保存。")) : (result.error?.userMessage ?? "宿主未接受本次操作。");
  };

  undoButton.addEventListener("click", () => {
    if (session.undo()) rebuildFabricObjects();
    syncDocument();
  });
  redoButton.addEventListener("click", () => {
    if (session.redo()) rebuildFabricObjects();
    syncDocument();
  });
  instruction.addEventListener("input", () => {
    if (selectedId) {
      session.update(selectedId, { instruction: instruction.value });
      syncDocument();
    }
  });
  globalInstruction.addEventListener("input", () => {
    session.setGlobalInstruction(globalInstruction.value);
    syncDocument();
  });
  deleteButton.addEventListener("click", () => {
    if (!selectedId) return;
    const object = fabricCanvas?.getObjects().find((item) => item.data?.annotationId === selectedId);
    if (object && fabricCanvas) fabricCanvas.remove(object);
    session.remove(selectedId);
    selectedId = undefined;
    instruction.value = "";
    syncDocument();
  });
  saveButton.addEventListener("click", () => void save(false));
  requestButton.addEventListener("click", () => void save(true));
  importButton.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      const image = new Image();
      image.addEventListener("load", () => {
        void controller.setImage({ src, width: image.naturalWidth, height: image.naturalHeight, mediaType: file.type, label: file.name });
      });
      image.src = src;
    });
    reader.readAsDataURL(file);
  });
  root.addEventListener("keydown", (event) => {
    const keyboard = event as KeyboardEvent;
    if ((keyboard.metaKey || keyboard.ctrlKey) && keyboard.key.toLowerCase() === "z") {
      keyboard.preventDefault();
      if (keyboard.shiftKey) redoButton.click(); else undoButton.click();
    } else if (keyboard.key === "Delete" && selectedId && document.activeElement !== instruction && document.activeElement !== globalInstruction) {
      keyboard.preventDefault();
      deleteButton.click();
    }
  });
  updateToolbar();
  void setupFabric();

  const controller: ReviewCanvasController = {
    element: root,
    session,
    getDocument: () => session.getDocument(),
    setTool: (tool) => {
      activeTool = tool;
      updateToolbar();
      if (fabricCanvas) fabricCanvas.isDrawingMode = false;
      updateCanvasInteractionMode();
    },
    setMode: (mode) => {
      activeMode = mode;
      updateToolbar();
    },
    setImage: async (source, initialDocument) => {
      session.setImage(source, initialDocument);
      selectedId = undefined;
      instruction.value = "";
      globalInstruction.value = session.getDocument().globalInstruction;
      if (fabricCanvas && fabricRuntime) {
        fabricCanvas.clear();
        fabricCanvas.isDrawingMode = false;
        fitCanvasToStage(source);
        rebuildFabricObjects();
        fabricCanvas.renderAll();
      }
      syncDocument();
    },
    updateRevisions: (revisions) => comparison.update(revisions),
    undo: () => { if (session.undo()) rebuildFabricObjects(); syncDocument(); },
    redo: () => { if (session.redo()) rebuildFabricObjects(); syncDocument(); },
    destroy: () => {
      comparison.destroy();
      fabricCanvas?.dispose();
      root.remove();
    },
  };
  return controller;
}

export class ReviewCanvas {
  readonly controller: ReviewCanvasController;

  constructor(options: ReviewCanvasOptions) {
    this.controller = mountReviewCanvas(options);
  }

  getDocument(): AnnotationDocument { return this.controller.getDocument(); }
  destroy(): void { this.controller.destroy(); }
}
