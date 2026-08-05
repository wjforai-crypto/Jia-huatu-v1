import { createHash } from "node:crypto";

/** The version of the data contract consumed by the deterministic renderer. */
export const COMPOSITION_SCHEMA_VERSION = 1 as const;
/** A renderer change is an intentional, reviewable output change. */
export const COMPOSITION_RENDERER_VERSION = "svg-composition-v1" as const;

export type AspectRatio = "1:1" | "3:4" | "4:5" | "16:9" | "9:16";
export type LayerKind = "background" | "midground" | "foreground";
export type SubjectEmphasis = "primary" | "secondary" | "supporting";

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
  negativeConstraints: string[];
  subjects: CompositionSubject[];
  layers: CompositionLayer[];
  textZones: CompositionTextZone[];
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
  negativeConstraints?: string[];
  subjects?: Array<Partial<CompositionSubject> & { label?: string }>;
  layers?: Array<Partial<CompositionLayer> & { kind: LayerKind }>;
  textZones?: Array<Partial<CompositionTextZone> & { label?: string }>;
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
    negativeConstraints: list(input.negativeConstraints, ["Do not introduce unrelated visual subjects"]),
    subjects,
    layers,
    textZones,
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
  const subjectMarkup = document.subjects.map((subject, index) => {
    const x = stageX + subject.x * stageWidth;
    const y = stageY + subject.y * stageHeight;
    const w = subject.width * stageWidth;
    const h = subject.height * stageHeight;
    const stroke = subject.emphasis === "primary" ? primary : "#8DA0A8";
    return `<g data-region="subject-${index + 1}"><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(Math.min(26, w * 0.08))}" fill="${escapeXml(stroke)}" fill-opacity="0.10" stroke="${escapeXml(stroke)}" stroke-width="3"/><circle cx="${n(x + w * 0.5)}" cy="${n(y + h * 0.22)}" r="${n(Math.max(10, Math.min(w, h) * 0.1))}" fill="${escapeXml(stroke)}" fill-opacity="0.28"/><path d="M ${n(x + w * 0.5)} ${n(y + h * 0.32)} L ${n(x + w * 0.5)} ${n(y + h * 0.72)}" stroke="${escapeXml(stroke)}" stroke-width="${n(Math.max(5, w * 0.035))}" stroke-linecap="round" opacity="0.38"/><rect x="${n(x + 10)}" y="${n(y + h - 42)}" width="${n(Math.max(80, w - 20))}" height="32" rx="16" fill="#101820" fill-opacity="0.78"/><text x="${n(x + 22)}" y="${n(y + h - 20)}" fill="#fff" font-size="16" font-family="sans-serif">${escapeXml(textLimit(subject.label, 14))}</text></g>`;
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
  const meaning = document.meaning.slice(0, 3).map((item, index) => `<text x="${n(panelX)}" y="${n(stageY + 276 + index * 34)}" fill="#D8E1E5" font-size="17" font-family="sans-serif">${index + 1}. ${escapeXml(textLimit(item, 18))}</text>`).join("");
  const styles = document.style.slice(0, 4).map((item, index) => `<g transform="translate(${n(panelX + (index % 2) * (panelWidth * 0.5))},${n(stageY + 448 + Math.floor(index / 2) * 42)})"><rect width="${n(panelWidth * 0.44)}" height="30" rx="15" fill="#fff" fill-opacity="0.08"/><text x="12" y="21" fill="#EDF3F5" font-size="15" font-family="sans-serif">${escapeXml(textLimit(item, 8))}</text></g>`).join("");
  const promptLines = textLimit(document.prompt, 180).match(/.{1,42}/gu) ?? [""];
  const promptMarkup = promptLines.slice(0, 5).map((line, index) => `<text x="${n(panelX)}" y="${n(stageY + 624 + index * 23)}" fill="#9FAFB6" font-size="15" font-family="sans-serif">${escapeXml(line)}</text>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" data-renderer-version="${COMPOSITION_RENDERER_VERSION}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(document.title)}"><defs><linearGradient id="stage-bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${escapeXml(ink)}"/><stop offset="1" stop-color="#111A21"/></linearGradient><clipPath id="stage-clip"><rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" rx="20"/></clipPath></defs><rect width="${width}" height="${height}" fill="#0B1116"/><text x="${margin}" y="${margin + 20}" fill="#F4F0E8" font-size="32" font-weight="700" font-family="sans-serif">${escapeXml(document.title)}</text><text x="${width - margin}" y="${margin + 16}" text-anchor="end" fill="#8FA0A8" font-size="16" letter-spacing="2" font-family="sans-serif">COMPOSITION · ${escapeXml(document.aspectRatio)}</text><g clip-path="url(#stage-clip)"><rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" fill="url(#stage-bg)"/>${layerMarkup}<path d="M ${n(stageX + stageWidth / 2)} ${stageY} V ${n(stageY + stageHeight)} M ${stageX} ${n(stageY + stageHeight / 2)} H ${n(stageX + stageWidth)}" stroke="#fff" stroke-opacity="0.08"/>${subjectMarkup}${textZoneMarkup}</g><rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" rx="20" fill="none" stroke="#E9E3D8" stroke-opacity="0.32" stroke-width="2"/><g><text x="${n(panelX)}" y="${n(stageY + 10)}" fill="${escapeXml(primary)}" font-size="13" font-weight="700" letter-spacing="2" font-family="sans-serif">DIRECTOR&apos;S BRIEF</text><text x="${n(panelX)}" y="${n(stageY + 54)}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="sans-serif">Camera</text><text x="${n(panelX)}" y="${n(stageY + 84)}" fill="#B9C7CD" font-size="16" font-family="sans-serif">${escapeXml(textLimit(document.camera, 20))}</text><text x="${n(panelX)}" y="${n(stageY + 126)}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="sans-serif">Visual center</text><text x="${n(panelX)}" y="${n(stageY + 156)}" fill="#B9C7CD" font-size="16" font-family="sans-serif">${escapeXml(textLimit(document.visualCenter, 20))}</text><text x="${n(panelX)}" y="${n(stageY + 198)}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="sans-serif">Lighting</text><text x="${n(panelX)}" y="${n(stageY + 228)}" fill="#B9C7CD" font-size="16" font-family="sans-serif">${escapeXml(textLimit(document.lighting, 20))}</text><text x="${n(panelX)}" y="${n(stageY + 260)}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="sans-serif">Meaning</text>${meaning}<text x="${n(panelX)}" y="${n(stageY + 414)}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="sans-serif">Style</text>${styles}<line x1="${n(panelX)}" x2="${n(panelX + panelWidth)}" y1="${n(stageY + 558)}" y2="${n(stageY + 558)}" stroke="#fff" stroke-opacity="0.12"/><text x="${n(panelX)}" y="${n(stageY + 594)}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="sans-serif">Brief</text>${promptMarkup}</g></svg>`;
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

export function buildGenerationPrompt(document: CompositionDocument, briefPrompt?: string): string {
  assertValidCompositionDocument(document);
  const subjects = document.subjects.map((subject, index) => `${index + 1}. ${subject.label} (${subject.role}), normalized position (${subject.x.toFixed(3)},${subject.y.toFixed(3)}) and size ${subject.width.toFixed(3)}x${subject.height.toFixed(3)}; pose: ${subject.pose}`).join("\n");
  const layers = document.layers.map((layer) => `${layer.kind}: ${layer.label} — ${layer.description} (depth ${layer.depth.toFixed(2)})`).join("\n");
  const zones = document.textZones.map((zone) => `${zone.label} at (${zone.x.toFixed(3)},${zone.y.toFixed(3)}) size ${zone.width.toFixed(3)}x${zone.height.toFixed(3)}`).join("; ");
  return [
    briefPrompt?.trim() || document.prompt,
    `Canvas: ${document.aspectRatio} (${document.width}x${document.height}).`,
    `Camera: ${document.camera}. Visual center: ${document.visualCenter}. Lighting: ${document.lighting}.`,
    `Subjects:\n${subjects || "Use the brief to establish a clear principal subject."}`,
    `Layers:\n${layers}`,
    `Palette: ${document.palette.join(", ")}. Style: ${document.style.join(", ")}.`,
    `Meaning: ${document.meaning.join("; ")}.`,
    zones ? `Reserve these text/negative-space zones (${zones}); do not render random lettering, labels, or watermarks.` : "Do not add random lettering, labels, or watermarks.",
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
