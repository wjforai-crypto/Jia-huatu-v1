import { createHash } from "node:crypto";

/** The version of the data contract consumed by the deterministic renderer. */
export const COMPOSITION_SCHEMA_VERSION = 1 as const;
/** A renderer change is an intentional, reviewable output change. */
export const COMPOSITION_RENDERER_VERSION = "svg-composition-v1" as const;

export type AspectRatio = "1:1" | "3:4" | "4:5" | "16:9" | "9:16";
export type LayerKind = "background" | "midground" | "foreground";
export type SubjectEmphasis = "primary" | "secondary" | "supporting";
export type CompositionGuidance = "interpretive" | "balanced" | "strict";

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CompositionCanvas {
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  safeArea: NormalizedRect;
}

export interface CompositionSubject extends NormalizedRect {
  id: string;
  label: string;
  role: string;
  pose: string;
  emphasis: SubjectEmphasis;
  normalizedBounds?: NormalizedRect;
}

export interface CompositionLayer {
  id: string;
  kind: LayerKind;
  label: string;
  description: string;
  depth: number;
}

export interface CompositionTextZone extends NormalizedRect {
  id: string;
  label: string;
  alignment: "left" | "center" | "right";
  normalizedBounds?: NormalizedRect;
}

export interface CompositionPoint {
  x: number;
  y: number;
}

export type CompositionMarkupKind = "rect" | "freehand" | "arrow";

/** Editor-only review markup. Coordinates are normalized to the composition stage. */
export interface CompositionMarkup {
  id: string;
  kind: CompositionMarkupKind;
  points: CompositionPoint[];
  instruction: string;
}

/** Versioned, JSON-safe source of truth for a composition preview. */
export interface CompositionDocument {
  schema: "visual-image-studio.composition";
  schemaVersion: typeof COMPOSITION_SCHEMA_VERSION;
  version?: "1.0";
  rendererVersion: typeof COMPOSITION_RENDERER_VERSION;
  title: string;
  prompt: string;
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  canvas: CompositionCanvas;
  camera: string;
  visualCenter: string;
  lighting: string;
  palette: string[];
  style: string[];
  meaning: string[];
  /** Controls how literally the image model should follow preview geometry. */
  compositionGuidance?: CompositionGuidance;
  negativeConstraints: string[];
  subjects: CompositionSubject[];
  layers: CompositionLayer[];
  textZones: CompositionTextZone[];
  /** Review marks stay separate from the rendered image but travel with the revision. */
  markups?: CompositionMarkup[];
  notes: string[];
  requiredContent: string[];
  forbiddenContent: string[];
}

export interface CompositionSpecInput {
  prompt: string;
  title?: string;
  aspectRatio?: AspectRatio;
  camera?: string;
  visualCenter?: string;
  lighting?: string;
  palette?: string[];
  style?: string[];
  meaning?: string[];
  compositionGuidance?: CompositionGuidance;
  negativeConstraints?: string[];
  subjects?: Array<Partial<CompositionSubject> & { label?: string }>;
  layers?: Array<Partial<CompositionLayer> & { kind: LayerKind }>;
  textZones?: Array<Partial<CompositionTextZone> & { label?: string }>;
  markups?: Array<Partial<CompositionMarkup> & { kind: CompositionMarkupKind }>;
  notes?: string[];
  requiredContent?: string[];
  forbiddenContent?: string[];
  /** Additional brief fields are intentionally tolerated and can be carried by callers. */
  [key: string]: unknown;
}

export type CompositionDocumentInput = CompositionSpecInput | CompositionDocument;

export interface CompositionValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface CompositionValidationResult {
  valid: boolean;
  errors: CompositionValidationIssue[];
  warnings: CompositionValidationIssue[];
}

export class CompositionValidationError extends Error {
  readonly result: CompositionValidationResult;

  constructor(result: CompositionValidationResult) {
    super(result.errors.map((issue) => `${issue.path}: ${issue.message}`).join("; ") || "Invalid composition document.");
    this.name = "CompositionValidationError";
    this.result = result;
  }
}

export interface RenderedComposition {
  svg: string;
  rendererVersion: typeof COMPOSITION_RENDERER_VERSION;
  sha256: string;
  width: number;
  height: number;
}

export interface GenerationEffect {
  type: "GenerationEffect";
  kind?: "GenerateImage";
  schemaVersion: 1;
  effectId: string;
  compositionHash: string;
  rendererVersion: typeof COMPOSITION_RENDERER_VERSION;
  prompt: string;
  composition: CompositionDocument;
  preview: {
    rendererVersion: typeof COMPOSITION_RENDERER_VERSION;
    sha256: string;
    svg?: string;
    artifactId?: string;
  };
  projectId?: string;
  compositionRevisionId?: string;
}

const DIMENSIONS: Record<AspectRatio, readonly [number, number]> = {
  "1:1": [1080, 1080],
  "3:4": [900, 1200],
  "4:5": [960, 1200],
  "16:9": [1600, 900],
  "9:16": [900, 1600],
};

const DEFAULT_LAYERS: ReadonlyArray<{ kind: LayerKind; label: string; description: string; depth: number }> = [
  { kind: "background", label: "Background", description: "Environment and atmosphere", depth: 0.18 },
  { kind: "midground", label: "Narrative subject", description: "People, objects, and the principal action", depth: 0.52 },
  { kind: "foreground", label: "Visual lead", description: "Occlusion, framing, or leading lines", depth: 0.84 },
];

const clamp = (value: number, min = 0, max = 1): number => {
  const numeric = Number.isFinite(value) ? value : min;
  return Math.min(max, Math.max(min, numeric));
};

const trim = (value: unknown, fallback = ""): string => typeof value === "string" ? value.trim() || fallback : fallback;
const list = (values: unknown, fallback: string[] = [], max = 8): string[] => {
  if (!Array.isArray(values)) return fallback.slice(0, max);
  const cleaned = values.filter((value): value is string => typeof value === "string")
    .map((value) => value.trim()).filter(Boolean).slice(0, max);
  return cleaned.length ? cleaned : fallback.slice(0, max);
};

function rectFrom(value: Partial<NormalizedRect> | undefined): NormalizedRect {
  const source = value as (Partial<NormalizedRect> & { normalizedBounds?: NormalizedRect }) | undefined;
  const x = clamp(Number(source?.x ?? source?.normalizedBounds?.x ?? 0));
  const y = clamp(Number(source?.y ?? source?.normalizedBounds?.y ?? 0));
  return {
    x,
    y,
    width: clamp(Number(source?.width ?? source?.normalizedBounds?.width ?? 0.2), 0.04, 1 - x),
    height: clamp(Number(source?.height ?? source?.normalizedBounds?.height ?? 0.2), 0.04, 1 - y),
  };
}

const slug = (value: string, fallback: string): string => {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return normalized || fallback;
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonicalize(item)]));
  }
  return value;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function dimensionsForAspectRatio(aspectRatio: AspectRatio): readonly [number, number] {
  return DIMENSIONS[aspectRatio];
}

/** Convert a partial brief into a canonical, versioned CompositionDocument. */
export function createCompositionDocument(input: CompositionDocumentInput): CompositionDocument {
  const aspectRatio = input.aspectRatio ?? "3:4";
  const dimensions = DIMENSIONS[aspectRatio];
  const [width, height] = dimensions;
  const subjects = (input.subjects ?? []).slice(0, 10).map((subject, index) => {
    const rect = rectFrom(subject);
    const label = trim(subject.label, `Subject ${index + 1}`);
    return {
      ...rect,
      id: trim(subject.id, slug(label, `subject-${index + 1}`)),
      label,
      role: trim(subject.role, "Narrative subject"),
      pose: trim(subject.pose, "Pose to be confirmed"),
      emphasis: subject.emphasis === "secondary" || subject.emphasis === "supporting" ? subject.emphasis : "primary",
    } satisfies CompositionSubject;
  });
  const sourceLayers = input.layers?.length ? input.layers : DEFAULT_LAYERS;
  const layers = sourceLayers.slice(0, 6).map((layer, index) => {
    const label = trim(layer.label, `${layer.kind} layer`);
    return {
      id: trim((layer as Partial<CompositionLayer>).id, `${layer.kind}-${index + 1}`),
      kind: layer.kind,
      label,
      description: trim(layer.description, "Visual depth layer"),
      depth: clamp(Number(layer.depth ?? (index + 1) / 4)),
    } satisfies CompositionLayer;
  });
  const textZones = (input.textZones ?? []).slice(0, 8).map((zone, index) => {
    const label = trim(zone.label, `Text zone ${index + 1}`);
    return {
      ...rectFrom(zone),
      id: trim(zone.id, slug(label, `text-zone-${index + 1}`)),
      label,
      alignment: zone.alignment === "center" || zone.alignment === "right" ? zone.alignment : "left",
    } satisfies CompositionTextZone;
  });
  const markups = (input.markups ?? []).slice(0, 48).map((markup, index) => ({
    id: trim(markup.id, `markup-${index + 1}`),
    kind: markup.kind === "rect" || markup.kind === "arrow" ? markup.kind : "freehand",
    points: (Array.isArray(markup.points) ? markup.points : []).slice(0, 512).map((point) => ({
      x: clamp(Number(point?.x ?? 0)),
      y: clamp(Number(point?.y ?? 0)),
    })),
    instruction: trim(markup.instruction),
  } satisfies CompositionMarkup));
  return {
    schema: "visual-image-studio.composition",
    schemaVersion: COMPOSITION_SCHEMA_VERSION,
    version: "1.0",
    rendererVersion: COMPOSITION_RENDERER_VERSION,
    title: trim(input.title, "Composition preview"),
    prompt: trim(input.prompt),
    aspectRatio,
    width,
    height,
    canvas: {
      aspectRatio,
      width,
      height,
      safeArea: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
    },
    camera: trim(input.camera, "Balanced medium shot"),
    visualCenter: trim(input.visualCenter, subjects[0]?.label ?? "Central visual area"),
    lighting: trim(input.lighting, "Soft directional light with a readable silhouette"),
    palette: list(input.palette, ["#D8A56A", "#26384A", "#ECE6DC"]),
    style: list(input.style, ["editorial", "cinematic", "natural light"]),
    meaning: list(input.meaning, ["Make the relationship between subject and environment legible"]),
    compositionGuidance: input.compositionGuidance === "strict" || input.compositionGuidance === "balanced"
      ? input.compositionGuidance
      : "interpretive",
    negativeConstraints: list(input.negativeConstraints, ["Do not introduce unrelated visual subjects"]),
    subjects,
    layers,
    textZones,
    markups,
    notes: list(input.notes, [], 12),
    requiredContent: list(input.requiredContent, [], 12),
    forbiddenContent: list(input.forbiddenContent, [], 12),
  };
}

export const normalizeCompositionDocument = createCompositionDocument;

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function validateRect(value: unknown, path: string, errors: CompositionValidationIssue[]): void {
  if (!value || typeof value !== "object") {
    errors.push({ path, code: "RECT_REQUIRED", message: "A normalized rectangle is required." });
    return;
  }
  const rect = value as Partial<NormalizedRect>;
  for (const key of ["x", "y", "width", "height"] as const) {
    if (!isFiniteNumber(rect[key])) errors.push({ path: `${path}.${key}`, code: "NUMBER_REQUIRED", message: "A finite number is required." });
  }
  if (isFiniteNumber(rect.x) && (rect.x < 0 || rect.x > 1)) errors.push({ path: `${path}.x`, code: "OUT_OF_RANGE", message: "x must be between 0 and 1." });
  if (isFiniteNumber(rect.y) && (rect.y < 0 || rect.y > 1)) errors.push({ path: `${path}.y`, code: "OUT_OF_RANGE", message: "y must be between 0 and 1." });
  if (isFiniteNumber(rect.width) && isFiniteNumber(rect.x) && (rect.width <= 0 || rect.x + rect.width > 1)) errors.push({ path: `${path}.width`, code: "OUT_OF_RANGE", message: "width must be positive and remain inside the canvas." });
  if (isFiniteNumber(rect.height) && isFiniteNumber(rect.y) && (rect.height <= 0 || rect.y + rect.height > 1)) errors.push({ path: `${path}.height`, code: "OUT_OF_RANGE", message: "height must be positive and remain inside the canvas." });
}

export function validateCompositionDocument(value: unknown): CompositionValidationResult {
  const errors: CompositionValidationIssue[] = [];
  const warnings: CompositionValidationIssue[] = [];
  if (!value || typeof value !== "object") return { valid: false, errors: [{ path: "$", code: "OBJECT_REQUIRED", message: "A CompositionDocument object is required." }], warnings };
  const document = value as Partial<CompositionDocument>;
  if (document.schema !== "visual-image-studio.composition") errors.push({ path: "schema", code: "SCHEMA_UNSUPPORTED", message: "Unsupported composition schema." });
  if (document.schemaVersion !== COMPOSITION_SCHEMA_VERSION) errors.push({ path: "schemaVersion", code: "SCHEMA_VERSION_UNSUPPORTED", message: `Expected schema version ${COMPOSITION_SCHEMA_VERSION}.` });
  if (document.rendererVersion !== COMPOSITION_RENDERER_VERSION) errors.push({ path: "rendererVersion", code: "RENDERER_VERSION_UNSUPPORTED", message: `Expected renderer version ${COMPOSITION_RENDERER_VERSION}.` });
  if (!trim(document.prompt)) errors.push({ path: "prompt", code: "PROMPT_REQUIRED", message: "A non-empty prompt is required." });
  if (document.compositionGuidance !== undefined && !["interpretive", "balanced", "strict"].includes(document.compositionGuidance)) {
    errors.push({ path: "compositionGuidance", code: "GUIDANCE_INVALID", message: "Composition guidance must be interpretive, balanced, or strict." });
  }
  if (!(document.aspectRatio && document.aspectRatio in DIMENSIONS)) errors.push({ path: "aspectRatio", code: "ASPECT_RATIO_INVALID", message: "Unsupported aspect ratio." });
  const [expectedWidth, expectedHeight] = document.aspectRatio && document.aspectRatio in DIMENSIONS ? DIMENSIONS[document.aspectRatio as AspectRatio] : [0, 0];
  if (document.width !== expectedWidth || document.height !== expectedHeight) errors.push({ path: "canvas", code: "DIMENSIONS_MISMATCH", message: "Canvas dimensions do not match its aspect ratio." });
  if (!document.canvas || document.canvas.width !== expectedWidth || document.canvas.height !== expectedHeight || document.canvas.aspectRatio !== document.aspectRatio) errors.push({ path: "canvas", code: "CANVAS_INVALID", message: "Canvas metadata must match the document dimensions." });
  if (document.canvas) validateRect(document.canvas.safeArea, "canvas.safeArea", errors);
  for (const [collection, max] of [[document.subjects, 10], [document.layers, 6], [document.textZones, 8]] as const) {
    if (!Array.isArray(collection)) errors.push({ path: "collections", code: "ARRAY_REQUIRED", message: "Composition collections must be arrays." });
    else if (collection.length > max) warnings.push({ path: "collections", code: "COLLECTION_TRUNCATED", message: `Only the first ${max} entries are rendered.` });
  }
  const ids = new Set<string>();
  document.subjects?.forEach((subject, index) => {
    const path = `subjects[${index}]`;
    if (!subject || typeof subject !== "object") errors.push({ path, code: "SUBJECT_INVALID", message: "Subject must be an object." });
    else {
      if (!trim(subject.id)) errors.push({ path: `${path}.id`, code: "ID_REQUIRED", message: "Subject id is required." });
      else if (ids.has(subject.id)) errors.push({ path: `${path}.id`, code: "ID_DUPLICATE", message: "Subject ids must be unique." });
      else ids.add(subject.id);
      validateRect(subject, path, errors);
      if (!trim(subject.label)) errors.push({ path: `${path}.label`, code: "LABEL_REQUIRED", message: "Subject label is required." });
    }
  });
  document.textZones?.forEach((zone, index) => validateRect(zone, `textZones[${index}]`, errors));
  if (document.markups !== undefined && !Array.isArray(document.markups)) {
    errors.push({ path: "markups", code: "ARRAY_REQUIRED", message: "Composition markups must be an array." });
  }
  document.markups?.forEach((markup, index) => {
    const path = `markups[${index}]`;
    if (!markup || typeof markup !== "object") {
      errors.push({ path, code: "MARKUP_INVALID", message: "Markup must be an object." });
      return;
    }
    if (!trim(markup.id)) errors.push({ path: `${path}.id`, code: "ID_REQUIRED", message: "Markup id is required." });
    if (!(["rect", "freehand", "arrow"] as const).includes(markup.kind)) errors.push({ path: `${path}.kind`, code: "MARKUP_KIND_INVALID", message: "Unknown composition markup kind." });
    if (!Array.isArray(markup.points) || markup.points.length < 2) {
      errors.push({ path: `${path}.points`, code: "MARKUP_POINTS_REQUIRED", message: "Markup requires at least two normalized points." });
    } else {
      markup.points.forEach((point, pointIndex) => {
        if (!isFiniteNumber(point?.x) || point.x < 0 || point.x > 1 || !isFiniteNumber(point?.y) || point.y < 0 || point.y > 1) {
          errors.push({ path: `${path}.points[${pointIndex}]`, code: "OUT_OF_RANGE", message: "Markup points must be normalized between 0 and 1." });
        }
      });
    }
  });
  document.layers?.forEach((layer, index) => {
    if (!layer || !["background", "midground", "foreground"].includes(layer.kind)) errors.push({ path: `layers[${index}].kind`, code: "LAYER_KIND_INVALID", message: "Unknown layer kind." });
    if (layer && (!isFiniteNumber(layer.depth) || layer.depth < 0 || layer.depth > 1)) errors.push({ path: `layers[${index}].depth`, code: "DEPTH_INVALID", message: "Layer depth must be between 0 and 1." });
  });
  return { valid: errors.length === 0, errors, warnings };
}

export function assertValidCompositionDocument(document: unknown): asserts document is CompositionDocument {
  const result = validateCompositionDocument(document);
  if (!result.valid) throw new CompositionValidationError(result);
}

export const assertCompositionDocument = assertValidCompositionDocument;

const escapeXml = (value: string): string => value.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
}[character] ?? character));

const textLimit = (value: string, length: number): string => value.length > length ? `${value.slice(0, Math.max(1, length - 1))}…` : value;
const n = (value: number): string => value.toFixed(1);

interface RenderRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function measuredTextWidth(value: string, fontSize: number): number {
  return [...value].reduce((width, character) => {
    const wide = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/u.test(character);
    return width + fontSize * (wide ? 1 : 0.62);
  }, 0);
}

function wrapText(value: string, maxWidth: number, fontSize: number): string[] {
  const lines: string[] = [];
  let line = "";
  let lineWidth = 0;
  for (const character of [...value]) {
    const characterWidth = measuredTextWidth(character, fontSize);
    line += character;
    lineWidth += characterWidth;
    if (lineWidth > maxWidth && line.length > 1) {
      const breakAt = line.lastIndexOf(" ");
      if (breakAt > 0) {
        lines.push(line.slice(0, breakAt + 1));
        line = line.slice(breakAt + 1);
        lineWidth = measuredTextWidth(line, fontSize);
      } else {
        lines.push(line.slice(0, -1));
        line = character;
        lineWidth = characterWidth;
      }
    }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

function intersects(first: RenderRect, second: RenderRect): boolean {
  return Math.min(first.x + first.width, second.x + second.width) > Math.max(first.x, second.x)
    && Math.min(first.y + first.height, second.y + second.height) > Math.max(first.y, second.y);
}

function clampLabelRect(rect: RenderRect, stageX: number, stageY: number, stageWidth: number, stageHeight: number): RenderRect {
  return {
    ...rect,
    x: Math.min(stageX + stageWidth - rect.width - 4, Math.max(stageX + 4, rect.x)),
    y: Math.min(stageY + stageHeight - rect.height - 4, Math.max(stageY + 4, rect.y)),
  };
}

function placeLabelRect(
  preferred: RenderRect,
  stageX: number,
  stageY: number,
  stageWidth: number,
  stageHeight: number,
  placed: RenderRect[],
): RenderRect {
  const candidates = [
    preferred,
    { ...preferred, y: preferred.y - preferred.height - 8 },
    { ...preferred, y: preferred.y + preferred.height + 8 },
    { ...preferred, x: preferred.x + preferred.width + 8 },
    { ...preferred, x: preferred.x - preferred.width - 8 },
    { ...preferred, x: preferred.x + preferred.width + 8, y: preferred.y - preferred.height - 8 },
    { ...preferred, x: preferred.x - preferred.width - 8, y: preferred.y + preferred.height + 8 },
  ].map((candidate) => clampLabelRect(candidate, stageX, stageY, stageWidth, stageHeight));
  const available = candidates.find((candidate) => !placed.some((other) => intersects(candidate, other)));
  if (available) return available;
  const step = preferred.height + 8;
  for (let row = 0; row * step <= stageHeight; row += 1) {
    for (let column = 0; column * step <= stageWidth; column += 1) {
      const candidate = clampLabelRect({
        ...preferred,
        x: stageX + 4 + column * step,
        y: stageY + 4 + row * step,
      }, stageX, stageY, stageWidth, stageHeight);
      if (!placed.some((other) => intersects(candidate, other))) return candidate;
    }
  }
  return candidates[0]!;
}

/** Render only declarative SVG. No input is ever interpreted as markup or script. */
export function renderCompositionSvg(document: CompositionDocument): string {
  assertValidCompositionDocument(document);
  const { width, height } = document;
  const margin = Math.max(28, Math.round(width * 0.035));
  const panelWidth = Math.min(Math.round(width * 0.29), 330);
  const stageX = margin;
  const stageY = margin + 78;
  const stageWidth = width - panelWidth - margin * 3;
  const stageHeight = height - stageY - margin;
  const primary = document.palette[0] ?? "#D8A56A";
  const ink = document.palette[1] ?? "#26384A";
  const paper = document.palette[2] ?? "#ECE6DC";
  const placedSubjectLabels: RenderRect[] = [];
  const subjectMarkup = document.subjects.map((subject, index) => {
    const x = stageX + subject.x * stageWidth;
    const y = stageY + subject.y * stageHeight;
    const w = subject.width * stageWidth;
    const h = subject.height * stageHeight;
    const stroke = subject.emphasis === "primary" ? primary : "#8DA0A8";
    const label = textLimit(subject.label, 14);
    const labelWidth = Math.min(
      Math.max(40, Math.min(w - 20, stageWidth - 8)),
      Math.max(80, measuredTextWidth(label, 16) + 24),
    );
    const labelRect = placeLabelRect(
      { x: x + 10, y: y + h - 42, width: labelWidth, height: 32 },
      stageX,
      stageY,
      stageWidth,
      stageHeight,
      placedSubjectLabels,
    );
    placedSubjectLabels.push(labelRect);
    const bracketSize = Math.min(28, Math.max(12, Math.min(w, h) * 0.12));
    const centerPointSize = Math.min(8, Math.max(4, Math.min(w, h) * 0.02));
    const centerX = x + w * 0.5;
    const centerY = y + h * 0.5;
    return `<g data-region="subject-${index + 1}"><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(Math.min(26, w * 0.08))}" fill="none" stroke="${escapeXml(stroke)}" stroke-opacity="0.32" stroke-width="2"/><path data-marker="subject-bracket" d="M ${n(x)} ${n(y + bracketSize)} V ${n(y)} H ${n(x + bracketSize)} M ${n(x + w - bracketSize)} ${n(y)} H ${n(x + w)} V ${n(y + bracketSize)} M ${n(x)} ${n(y + h - bracketSize)} V ${n(y + h)} H ${n(x + bracketSize)} M ${n(x + w - bracketSize)} ${n(y + h)} H ${n(x + w)} V ${n(y + h - bracketSize)}" fill="none" stroke="${escapeXml(stroke)}" stroke-opacity="0.48" stroke-width="2"/><rect data-marker="subject-center" x="${n(centerX - centerPointSize * 0.5)}" y="${n(centerY - centerPointSize * 0.5)}" width="${n(centerPointSize)}" height="${n(centerPointSize)}" rx="${n(centerPointSize * 0.5)}" fill="${escapeXml(stroke)}" fill-opacity="0.5"/><rect x="${n(labelRect.x)}" y="${n(labelRect.y)}" width="${n(labelRect.width)}" height="${n(labelRect.height)}" rx="16" fill="#101820" fill-opacity="0.78"/><text x="${n(labelRect.x + 12)}" y="${n(labelRect.y + 22)}" fill="#fff" font-size="16" font-family="sans-serif">${escapeXml(label)}</text></g>`;
  }).join("");
  const textZoneMarkup = document.textZones.map((zone, index) => {
    const x = stageX + zone.x * stageWidth;
    const y = stageY + zone.y * stageHeight;
    const w = zone.width * stageWidth;
    const h = zone.height * stageHeight;
    return `<g data-region="text-zone-${index + 1}"><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="12" fill="#fff" fill-opacity="0.06" stroke="#fff" stroke-opacity="0.65" stroke-width="2" stroke-dasharray="10 8"/><text x="${n(x + 12)}" y="${n(y + 26)}" fill="#fff" font-size="15" font-family="sans-serif">${escapeXml(textLimit(zone.label, 40))}</text></g>`;
  }).join("");
  const layerMarkup = document.layers.map((layer, index) => {
    const y = stageY + stageHeight * (0.08 + layer.depth * 0.78);
    return `<path data-layer="${escapeXml(layer.id)}" d="M ${n(stageX)} ${n(y)} C ${n(stageX + stageWidth * 0.28)} ${n(y - 48)}, ${n(stageX + stageWidth * 0.68)} ${n(y + 42)}, ${n(stageX + stageWidth)} ${n(y - 8)} L ${n(stageX + stageWidth)} ${n(stageY + stageHeight)} L ${n(stageX)} ${n(stageY + stageHeight)} Z" fill="${escapeXml(index === 1 ? primary : paper)}" opacity="${(0.24 + index * 0.08).toFixed(2)}"/>`;
  }).join("");
  const panelX = stageX + stageWidth + margin;
  const panelTextWidth = Math.max(120, panelWidth - 12);
  const panelLineHeight = 22;
  const panelMarkup: string[] = [];
  let panelY = stageY + 10;
  const addPanelLines = (value: string, fontSize: number, fill: string, weight?: string): void => {
    const lines = wrapText(value, panelTextWidth, fontSize);
    for (const line of lines) {
      panelMarkup.push(`<text x="${n(panelX)}" y="${n(panelY)}" fill="${fill}" font-size="${fontSize}"${weight ? ` font-weight="${weight}"` : ""} font-family="sans-serif">${escapeXml(line)}</text>`);
      panelY += panelLineHeight;
    }
  };
  const addPanelSection = (heading: string, value: string): void => {
    addPanelLines(heading, 18, "#F4F0E8", "700");
    panelY += 4;
    addPanelLines(value, 16, "#B9C7CD");
    panelY += 12;
  };
  addPanelLines("DIRECTOR'S BRIEF", 13, escapeXml(primary), "700");
  panelY += 18;
  addPanelSection("Camera", document.camera);
  addPanelSection("Visual center", document.visualCenter);
  addPanelSection("Lighting", document.lighting);
  addPanelLines("Meaning", 18, "#F4F0E8", "700");
  panelY += 4;
  document.meaning.slice(0, 3).forEach((item, index) => {
    addPanelLines(`${index + 1}. ${item}`, 17, "#D8E1E5");
    panelY += 4;
  });
  panelY += 10;
  addPanelLines("Style", 18, "#F4F0E8", "700");
  panelY += 8;
  const styleTop = panelY - panelLineHeight;
  const styles = document.style.slice(0, 4);
  styles.forEach((item, index) => {
    const x = panelX + (index % 2) * (panelWidth * 0.5);
    const y = styleTop + Math.floor(index / 2) * 38;
    panelMarkup.push(`<g transform="translate(${n(x)},${n(y)})"><rect width="${n(panelWidth * 0.44)}" height="30" rx="15" fill="#fff" fill-opacity="0.08"/><text x="12" y="21" fill="#EDF3F5" font-size="15" font-family="sans-serif">${escapeXml(item)}</text></g>`);
  });
  panelY = styleTop + Math.ceil(styles.length / 2) * 38 + 14;
  panelMarkup.push(`<line x1="${n(panelX)}" x2="${n(panelX + panelWidth)}" y1="${n(panelY)}" y2="${n(panelY)}" stroke="#fff" stroke-opacity="0.12"/>`);
  panelY += 36;
  addPanelLines("Brief", 18, "#F4F0E8", "700");
  panelY += 8;
  addPanelLines(document.prompt, 15, "#9FAFB6");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" data-renderer-version="${COMPOSITION_RENDERER_VERSION}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(document.title)}"><defs><linearGradient id="stage-bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${escapeXml(ink)}"/><stop offset="1" stop-color="#111A21"/></linearGradient><clipPath id="stage-clip"><rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" rx="20"/></clipPath></defs><rect width="${width}" height="${height}" fill="#0B1116"/><text x="${margin}" y="${margin + 20}" fill="#F4F0E8" font-size="32" font-weight="700" font-family="sans-serif">${escapeXml(document.title)}</text><text x="${width - margin}" y="${margin + 16}" text-anchor="end" fill="#8FA0A8" font-size="16" letter-spacing="2" font-family="sans-serif">COMPOSITION · ${escapeXml(document.aspectRatio)}</text><g clip-path="url(#stage-clip)"><rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" fill="url(#stage-bg)"/>${layerMarkup}<path d="M ${n(stageX + stageWidth / 2)} ${stageY} V ${n(stageY + stageHeight)} M ${stageX} ${n(stageY + stageHeight / 2)} H ${stageX + stageWidth}" stroke="#fff" stroke-opacity="0.08"/>${subjectMarkup}${textZoneMarkup}</g><rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" rx="20" fill="none" stroke="#E9E3D8" stroke-opacity="0.32" stroke-width="2"/><g>${panelMarkup.join("")}</g></svg>`;
  return svg;
}

export const renderCompositionDocumentSvg = renderCompositionSvg;

export function renderComposition(document: CompositionDocument): RenderedComposition {
  const svg = renderCompositionSvg(document);
  return { svg, rendererVersion: COMPOSITION_RENDERER_VERSION, sha256: sha256(svg), width: document.width, height: document.height };
}

export const renderCompositionPreview = renderComposition;

export interface GenerationEffectOptions {
  projectId?: string;
  compositionRevisionId?: string;
  previewArtifactId?: string;
  includePreviewSvg?: boolean;
  briefPrompt?: string;
}

function horizontalRegion(x: number): "left" | "center" | "right" {
  return x < 1 / 3 ? "left" : x > 2 / 3 ? "right" : "center";
}

function verticalRegion(y: number): "upper" | "middle" | "lower" {
  return y < 1 / 3 ? "upper" : y > 2 / 3 ? "lower" : "middle";
}

function qualitativeRegion(rect: NormalizedRect): string {
  return `${verticalRegion(rect.y + rect.height / 2)}-${horizontalRegion(rect.x + rect.width / 2)}`;
}

function qualitativeScale(rect: NormalizedRect): "small" | "medium" | "large" {
  const area = rect.width * rect.height;
  return area < 0.08 ? "small" : area > 0.24 ? "large" : "medium";
}

function guidanceInstruction(mode: CompositionGuidance): string {
  if (mode === "strict") {
    return "Strict composition fidelity: follow the approved subject and text-zone geometry closely. Exact normalized coordinates are supplied below because placement is a hard requirement.";
  }
  if (mode === "balanced") {
    return "Balanced composition guidance: preserve the approved visual hierarchy, approximate regions, reading direction, and negative space, while refining spacing, silhouette, perspective, and environmental detail for a polished final image.";
  }
  return "Composition guidance: Use the approved SVG as an interpretive storyboard, not an image to trace. Preserve narrative meaning, subject relationships, reading direction, text-safe areas, and hard constraints. You may improve silhouettes, spacing, scale, perspective, and visual rhythm, as well as staging and environment details, when that makes the final image more beautiful or expressive.";
}

export function buildGenerationPrompt(document: CompositionDocument, briefPrompt?: string): string {
  assertValidCompositionDocument(document);
  const guidance = document.compositionGuidance ?? "interpretive";
  const strict = guidance === "strict";
  const subjects = document.subjects.map((subject, index) => strict
    ? `${index + 1}. ${subject.label} (${subject.role}, ${subject.emphasis}), normalized position (${subject.x.toFixed(3)},${subject.y.toFixed(3)}) and size ${subject.width.toFixed(3)}x${subject.height.toFixed(3)}; pose: ${subject.pose}`
    : `${index + 1}. ${subject.label} (${subject.role}, ${subject.emphasis}); approved region: ${qualitativeRegion(subject)}; visual scale: ${qualitativeScale(subject)}; pose/action: ${subject.pose}. Preserve its narrative role, but do not trace the preview box.`).join("\n");
  const layers = document.layers.map((layer) => `${layer.kind}: ${layer.label} — ${layer.description} (depth ${layer.depth.toFixed(2)})`).join("\n");
  const zones = document.textZones.map((zone) => strict
    ? `${zone.label} at (${zone.x.toFixed(3)},${zone.y.toFixed(3)}) size ${zone.width.toFixed(3)}x${zone.height.toFixed(3)}`
    : `${zone.label} in the ${qualitativeRegion(zone)} area (${qualitativeScale(zone)} text-safe space, ${zone.alignment} aligned)`).join("; ");
  const markupInstructions = (document.markups ?? [])
    .filter((markup) => markup.instruction.trim())
    .map((markup, index) => {
      const xs = markup.points.map((point) => point.x);
      const ys = markup.points.map((point) => point.y);
      const bounds = {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(0.001, Math.max(...xs) - Math.min(...xs)),
        height: Math.max(0.001, Math.max(...ys) - Math.min(...ys)),
      };
      const location = strict
        ? markup.points.map((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}`).join(" -> ")
        : qualitativeRegion(bounds);
      return `${index + 1}. ${markup.instruction} (${markup.kind}, ${location})`;
    })
    .join("\n");
  return [
    briefPrompt?.trim() || document.prompt,
    `Canvas: ${document.aspectRatio} (${document.width}x${document.height}).`,
    guidanceInstruction(guidance),
    `Camera: ${document.camera}. Visual center: ${document.visualCenter}. Lighting: ${document.lighting}.`,
    `Subjects:\n${subjects || "Use the brief to establish a clear principal subject."}`,
    `Layers:\n${layers}`,
    `Palette: ${document.palette.join(", ")}. Style: ${document.style.join(", ")}.`,
    `Meaning: ${document.meaning.join("; ")}.`,
    zones ? `Reserve these text/negative-space zones (${zones}); do not render random lettering, labels, or watermarks.` : "Do not add random lettering, labels, or watermarks.",
    markupInstructions ? `Composition review instructions:\n${markupInstructions}` : "No additional composition review markups.",
    `Required content: ${document.requiredContent.join("; ") || "none"}. Forbidden content: ${document.forbiddenContent.join("; ") || "none"}.`,
    `Negative constraints: ${document.negativeConstraints.join("; ")}.`,
    "Return one finished natural image. Do not include composition boxes, guides, annotations, or UI chrome.",
  ].join("\n\n");
}

export function compileGenerationEffect(document: CompositionDocument, options: GenerationEffectOptions = {}): GenerationEffect {
  assertValidCompositionDocument(document);
  const preview = renderComposition(document);
  const compositionHash = sha256(stableStringify(document));
  const prompt = buildGenerationPrompt(document, options.briefPrompt);
  const effectId = `generation-${sha256(`${compositionHash}\n${prompt}`).slice(0, 24)}`;
  return {
    type: "GenerationEffect",
    kind: "GenerateImage",
    schemaVersion: 1,
    effectId,
    compositionHash,
    rendererVersion: COMPOSITION_RENDERER_VERSION,
    prompt,
    composition: document,
    preview: {
      rendererVersion: COMPOSITION_RENDERER_VERSION,
      sha256: preview.sha256,
      ...(options.includePreviewSvg ? { svg: preview.svg } : {}),
      ...(options.previewArtifactId ? { artifactId: options.previewArtifactId } : {}),
    },
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.compositionRevisionId ? { compositionRevisionId: options.compositionRevisionId } : {}),
  };
}

export const compileGenerationPrompt = buildGenerationPrompt;
