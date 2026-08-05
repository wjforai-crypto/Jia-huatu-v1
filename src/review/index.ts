import type { ArtifactRef } from "../artifacts/index.js";

export const ANNOTATION_SCHEMA_VERSION = 1 as const;

export type AnnotationMode = "modify" | "preserve" | "comment" | "crop" | "outpaint";
export type AnnotationKind = "rect" | "ellipse" | "lasso" | "brush" | "arrow" | "text" | "crop" | "outpaint";

export interface Bounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NormalizedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface AnnotationInput {
  id: string;
  kind: AnnotationKind;
  mode: AnnotationMode;
  instruction?: string;
  bounds: Bounds;
  points?: Point[];
  fabricJson?: Record<string, unknown>;
  /** Presentation aliases accepted when importing a UI document. */
  fabricObject?: Record<string, unknown>;
  normalizedBounds?: NormalizedBounds;
  normalizedPoints?: Point[];
}

export interface NormalizedAnnotation {
  id: string;
  kind: AnnotationKind;
  mode: AnnotationMode;
  /** Pixel-space geometry retained for reopening the review at original size. */
  bounds: Bounds;
  /** Normalized [0, 1] geometry used by model adapters. */
  normalizedBounds: NormalizedBounds;
  instruction: string;
  points?: Point[];
  normalizedPoints?: Point[];
  fabricJson?: Record<string, unknown>;
}

export interface AnnotationSourceImage {
  src?: string;
  width: number;
  height: number;
  revisionId?: string;
  artifactId?: string;
  sha256?: string;
  mediaType?: string;
  label?: string;
}

export interface AnnotationDocument {
  schema: "visual-image-studio.annotation";
  schemaVersion: typeof ANNOTATION_SCHEMA_VERSION;
  version?: "1.0";
  sourceImage: AnnotationSourceImage;
  /** Explicit aliases make the original dimensions discoverable to non-UI adapters. */
  originalWidth: number;
  originalHeight: number;
  annotations: NormalizedAnnotation[];
  globalInstruction?: string;
}

export interface AnnotationDocumentInput {
  sourceImage?: AnnotationSourceImage;
  sourceImageRevisionId?: string;
  sourceArtifactId?: string;
  originalWidth?: number;
  originalHeight?: number;
  imageWidth?: number;
  imageHeight?: number;
  canvas?: { width: number; height: number };
  annotations: AnnotationInput[];
  globalInstruction?: string;
  now?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AnnotationValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface AnnotationValidationResult {
  valid: boolean;
  errors: AnnotationValidationIssue[];
  warnings: AnnotationValidationIssue[];
}

export class AnnotationValidationError extends Error {
  readonly result: AnnotationValidationResult;

  constructor(result: AnnotationValidationResult) {
    super(result.errors.map((issue) => `${issue.path}: ${issue.message}`).join("; ") || "Invalid annotation document.");
    this.name = "AnnotationValidationError";
    this.result = result;
  }
}

export class EmptyChangeMaskError extends Error {
  readonly code = "MASK_INVALID";

  constructor(message = "At least one effective modify, crop, or outpaint region is required.") {
    super(message);
    this.name = "EmptyChangeMaskError";
  }
}

const clamp = (value: number, max: number): number => Math.min(max, Math.max(0, Number.isFinite(value) ? value : 0));
const round = (value: number): number => Math.round(value * 10_000) / 10_000;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isChange = (annotation: Pick<NormalizedAnnotation, "mode" | "kind">): boolean => annotation.mode === "modify" || annotation.mode === "crop" || annotation.mode === "outpaint" || annotation.kind === "crop" || annotation.kind === "outpaint";
const cleanInstruction = (value: unknown): string => typeof value === "string" ? value.trim() : "";

export function pixelsToNormalized(point: Point, canvas: { width: number; height: number }): Point;
export function pixelsToNormalized(bounds: Bounds, canvas: { width: number; height: number }): NormalizedBounds;
export function pixelsToNormalized(value: Point | Bounds, canvas: { width: number; height: number }): Point | NormalizedBounds {
  if (!(canvas.width > 0 && canvas.height > 0 && Number.isFinite(canvas.width) && Number.isFinite(canvas.height))) throw new Error("Canvas dimensions must be positive.");
  if ("left" in value) {
    return {
      x: round(clamp(value.left, canvas.width) / canvas.width),
      y: round(clamp(value.top, canvas.height) / canvas.height),
      width: round(clamp(value.width, Math.max(0, canvas.width - clamp(value.left, canvas.width))) / canvas.width),
      height: round(clamp(value.height, Math.max(0, canvas.height - clamp(value.top, canvas.height))) / canvas.height),
    };
  }
  return { x: round(clamp(value.x, canvas.width) / canvas.width), y: round(clamp(value.y, canvas.height) / canvas.height) };
}

export function normalizedToPixels(point: Point, canvas: { width: number; height: number }): Point;
export function normalizedToPixels(bounds: NormalizedBounds, canvas: { width: number; height: number }): Bounds;
export function normalizedToPixels(value: Point | NormalizedBounds, canvas: { width: number; height: number }): Point | Bounds {
  if (!(canvas.width > 0 && canvas.height > 0 && Number.isFinite(canvas.width) && Number.isFinite(canvas.height))) throw new Error("Canvas dimensions must be positive.");
  if ("width" in value) {
    return {
      left: round(clamp(value.x, 1) * canvas.width),
      top: round(clamp(value.y, 1) * canvas.height),
      width: round(clamp(value.width, 1) * canvas.width),
      height: round(clamp(value.height, 1) * canvas.height),
    };
  }
  return { x: round(clamp(value.x, 1) * canvas.width), y: round(clamp(value.y, 1) * canvas.height) };
}

function pointsFromFabric(value: Record<string, unknown> | undefined): Point[] | undefined {
  const points = value?.points;
  if (!Array.isArray(points)) return undefined;
  const result = points.filter((point): point is Record<string, unknown> => Boolean(point) && typeof point === "object")
    .filter((point) => finite(point.x) && finite(point.y))
    .map((point) => ({ x: point.x as number, y: point.y as number }));
  return result.length ? result : undefined;
}

function normalizeBounds(value: Bounds, canvas: { width: number; height: number }): Bounds {
  if (!(canvas.width > 0 && canvas.height > 0)) throw new Error("Canvas dimensions must be positive.");
  const left = clamp(value.left, canvas.width);
  const top = clamp(value.top, canvas.height);
  const width = clamp(value.width, canvas.width - left);
  const height = clamp(value.height, canvas.height - top);
  return { left, top, width, height };
}

/** Normalize legacy Fabric-like annotations without retaining executable Fabric objects. */
export function normalizeAnnotations(annotations: AnnotationInput[], canvas: { width: number; height: number }): NormalizedAnnotation[] {
  if (!(canvas.width > 0 && canvas.height > 0 && Number.isFinite(canvas.width) && Number.isFinite(canvas.height))) throw new Error("Canvas dimensions must be positive.");
  return annotations.map((annotation) => {
    const bounds = normalizeBounds(annotation.bounds, canvas);
    const inputPoints = annotation.points ?? pointsFromFabric(annotation.fabricJson ?? annotation.fabricObject);
    const points = inputPoints?.filter((point) => finite(point.x) && finite(point.y)).map((point) => ({ x: clamp(point.x, canvas.width), y: clamp(point.y, canvas.height) }));
    return {
      id: annotation.id.trim(),
      kind: annotation.kind,
      mode: annotation.mode,
      instruction: cleanInstruction(annotation.instruction),
      bounds,
      normalizedBounds: annotation.normalizedBounds ?? pixelsToNormalized(bounds, canvas) as NormalizedBounds,
      ...(points?.length ? { points, normalizedPoints: points.map((point) => pixelsToNormalized(point, canvas) as Point) } : {}),
      ...(annotation.fabricJson || annotation.fabricObject ? { fabricJson: annotation.fabricJson ?? annotation.fabricObject } : {}),
    };
  });
}

export function normalizeAnnotationDocument(input: AnnotationDocumentInput): AnnotationDocument {
  const width = input.sourceImage?.width ?? input.originalWidth ?? input.imageWidth ?? input.canvas?.width ?? 0;
  const height = input.sourceImage?.height ?? input.originalHeight ?? input.imageHeight ?? input.canvas?.height ?? 0;
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error("Original image dimensions must be positive.");
  const sourceImage: AnnotationSourceImage = {
    width,
    height,
    ...(input.sourceImage?.src ? { src: input.sourceImage.src } : {}),
    ...(input.sourceImage?.revisionId || input.sourceImageRevisionId ? { revisionId: input.sourceImage?.revisionId ?? input.sourceImageRevisionId } : {}),
    ...(input.sourceImage?.artifactId || input.sourceArtifactId ? { artifactId: input.sourceImage?.artifactId ?? input.sourceArtifactId } : {}),
    ...(input.sourceImage?.sha256 ? { sha256: input.sourceImage.sha256 } : {}),
    ...(input.sourceImage?.mediaType ? { mediaType: input.sourceImage.mediaType } : {}),
    ...(input.sourceImage?.label ? { label: input.sourceImage.label } : {}),
  };
  return {
    schema: "visual-image-studio.annotation",
    schemaVersion: ANNOTATION_SCHEMA_VERSION,
    version: "1.0",
    sourceImage,
    originalWidth: width,
    originalHeight: height,
    annotations: normalizeAnnotations(input.annotations, { width, height }),
    ...(input.globalInstruction?.trim() ? { globalInstruction: input.globalInstruction.trim() } : {}),
  };
}

export const createAnnotationDocument = normalizeAnnotationDocument;

function boundsToNormalized(annotation: NormalizedAnnotation): NormalizedBounds {
  return annotation.normalizedBounds;
}

export function validateAnnotationDocument(value: unknown): AnnotationValidationResult {
  const errors: AnnotationValidationIssue[] = [];
  const warnings: AnnotationValidationIssue[] = [];
  if (!value || typeof value !== "object") return { valid: false, errors: [{ path: "$", code: "OBJECT_REQUIRED", message: "An AnnotationDocument object is required." }], warnings };
  const document = value as Partial<AnnotationDocument>;
  if (document.schema !== "visual-image-studio.annotation") errors.push({ path: "schema", code: "SCHEMA_UNSUPPORTED", message: "Unsupported annotation schema." });
  if (document.schemaVersion !== ANNOTATION_SCHEMA_VERSION) errors.push({ path: "schemaVersion", code: "SCHEMA_VERSION_UNSUPPORTED", message: `Expected schema version ${ANNOTATION_SCHEMA_VERSION}.` });
  const source = document.sourceImage;
  if (!source || !(source.width > 0 && source.height > 0 && Number.isFinite(source.width) && Number.isFinite(source.height))) errors.push({ path: "sourceImage", code: "IMAGE_DIMENSIONS_INVALID", message: "Original image dimensions must be positive." });
  if (source && (document.originalWidth !== source.width || document.originalHeight !== source.height)) errors.push({ path: "originalWidth", code: "DIMENSIONS_MISMATCH", message: "Original dimensions must match sourceImage." });
  if (!Array.isArray(document.annotations)) errors.push({ path: "annotations", code: "ARRAY_REQUIRED", message: "annotations must be an array." });
  const ids = new Set<string>();
  document.annotations?.forEach((annotation, index) => {
    const path = `annotations[${index}]`;
    if (!annotation || typeof annotation !== "object") {
      errors.push({ path, code: "ANNOTATION_INVALID", message: "Annotation must be an object." });
      return;
    }
    if (!annotation.id?.trim()) errors.push({ path: `${path}.id`, code: "ID_REQUIRED", message: "Annotation id is required." });
    else if (ids.has(annotation.id)) errors.push({ path: `${path}.id`, code: "ID_DUPLICATE", message: "Annotation ids must be unique." });
    else ids.add(annotation.id);
    if (!["rect", "ellipse", "lasso", "brush", "arrow", "text", "crop", "outpaint"].includes(annotation.kind)) errors.push({ path: `${path}.kind`, code: "KIND_INVALID", message: "Unknown annotation kind." });
    if (!["modify", "preserve", "comment", "crop", "outpaint"].includes(annotation.mode)) errors.push({ path: `${path}.mode`, code: "MODE_INVALID", message: "Unknown annotation mode." });
    if (isChange(annotation) && !annotation.instruction?.trim() && annotation.kind !== "crop" && annotation.kind !== "outpaint") warnings.push({ path: `${path}.instruction`, code: "INSTRUCTION_EMPTY", message: "A change region normally needs an instruction." });
    const rect = annotation.normalizedBounds;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(finite)) errors.push({ path: `${path}.normalizedBounds`, code: "GEOMETRY_INVALID", message: "Normalized geometry is required." });
    else {
      if (rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > 1 || rect.y + rect.height > 1) errors.push({ path: `${path}.normalizedBounds`, code: "GEOMETRY_OUT_OF_BOUNDS", message: "Normalized geometry must be positive and inside the image." });
    }
    if (source && annotation.bounds && (annotation.bounds.left < 0 || annotation.bounds.top < 0 || annotation.bounds.width <= 0 || annotation.bounds.height <= 0 || annotation.bounds.left + annotation.bounds.width > source.width || annotation.bounds.top + annotation.bounds.height > source.height)) errors.push({ path: `${path}.bounds`, code: "PIXEL_GEOMETRY_OUT_OF_BOUNDS", message: "Pixel geometry must be positive and inside the source image." });
    if ((annotation.kind === "lasso" || annotation.kind === "brush") && (!annotation.normalizedPoints || annotation.normalizedPoints.length < 2)) warnings.push({ path: `${path}.normalizedPoints`, code: "POINTS_MISSING", message: "Freeform annotations should include at least two points." });
  });
  return { valid: errors.length === 0, errors, warnings };
}

export function assertValidAnnotationDocument(document: unknown): asserts document is AnnotationDocument {
  const result = validateAnnotationDocument(document);
  if (!result.valid) throw new AnnotationValidationError(result);
}

export const assertAnnotationDocument = assertValidAnnotationDocument;

export interface VectorMaskRegion {
  annotationId: string;
  kind: AnnotationKind;
  bounds: NormalizedBounds;
  points?: Point[];
  instruction?: string;
  excludedBy?: string[];
}

export interface VectorMaskDescriptor {
  type: "vector-mask";
  width: number;
  height: number;
  coordinateSpace: "normalized";
  fillRule: "nonzero";
  regions: VectorMaskRegion[];
  /** Alias useful to adapters that call paths rather than regions. */
  paths: VectorMaskRegion[];
  empty: boolean;
}

export interface OverlayItem {
  annotationId: string;
  kind: AnnotationKind;
  mode: AnnotationMode;
  bounds: NormalizedBounds;
  points?: Point[];
  instruction: string;
}

export interface AnnotationOverlayDescriptor {
  type: "annotation-overlay";
  width: number;
  height: number;
  coordinateSpace: "normalized";
  items: OverlayItem[];
  sourceArtifactId?: string;
}

export interface DerivedReviewArtifacts {
  changeMask: VectorMaskDescriptor;
  preserveMask: VectorMaskDescriptor;
  overlay: AnnotationOverlayDescriptor;
}

function overlap(a: NormalizedBounds, b: NormalizedBounds): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function covers(outer: NormalizedBounds, inner: NormalizedBounds): boolean {
  return outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
}

/** Derive declarative masks and an overlay. Preserve regions always win over modify regions. */
export function deriveReviewArtifacts(document: AnnotationDocument): DerivedReviewArtifacts {
  assertValidAnnotationDocument(document);
  const preserves = document.annotations.filter((annotation) => annotation.mode === "preserve");
  const preserveRegions = preserves.map((annotation) => ({
    annotationId: annotation.id,
    kind: annotation.kind,
    bounds: boundsToNormalized(annotation),
    ...(annotation.normalizedPoints?.length ? { points: annotation.normalizedPoints } : {}),
    ...(annotation.instruction ? { instruction: annotation.instruction } : {}),
  } satisfies VectorMaskRegion));
  const changeRegions = document.annotations.filter(isChange).map((annotation) => {
    const bounds = boundsToNormalized(annotation);
    const excludedBy = preserves.filter((preserve) => overlap(bounds, boundsToNormalized(preserve))).map((preserve) => preserve.id);
    return {
      annotationId: annotation.id,
      kind: annotation.kind,
      bounds,
      ...(annotation.normalizedPoints?.length ? { points: annotation.normalizedPoints } : {}),
      ...(annotation.instruction ? { instruction: annotation.instruction } : {}),
      ...(excludedBy.length ? { excludedBy } : {}),
    } satisfies VectorMaskRegion;
  }).filter((region) => !preserves.some((preserve) => covers(boundsToNormalized(preserve), region.bounds)));
  const changeMask: VectorMaskDescriptor = {
    type: "vector-mask",
    width: document.originalWidth,
    height: document.originalHeight,
    coordinateSpace: "normalized",
    fillRule: "nonzero",
    regions: changeRegions,
    paths: changeRegions,
    empty: changeRegions.length === 0,
  };
  const preserveMask: VectorMaskDescriptor = {
    type: "vector-mask",
    width: document.originalWidth,
    height: document.originalHeight,
    coordinateSpace: "normalized",
    fillRule: "nonzero",
    regions: preserveRegions,
    paths: preserveRegions,
    empty: preserveRegions.length === 0,
  };
  const overlay: AnnotationOverlayDescriptor = {
    type: "annotation-overlay",
    width: document.originalWidth,
    height: document.originalHeight,
    coordinateSpace: "normalized",
    items: document.annotations.map((annotation) => ({
      annotationId: annotation.id,
      kind: annotation.kind,
      mode: annotation.mode,
      bounds: boundsToNormalized(annotation),
      ...(annotation.normalizedPoints?.length ? { points: annotation.normalizedPoints } : {}),
      instruction: annotation.instruction,
    })),
    ...(document.sourceImage.artifactId ? { sourceArtifactId: document.sourceImage.artifactId } : {}),
  };
  return { changeMask, preserveMask, overlay };
}

export const deriveMasks = deriveReviewArtifacts;
export const deriveChangeMask = (document: AnnotationDocument): VectorMaskDescriptor => deriveReviewArtifacts(document).changeMask;
export const derivePreserveMask = (document: AnnotationDocument): VectorMaskDescriptor => deriveReviewArtifacts(document).preserveMask;
export const deriveAnnotationOverlay = (document: AnnotationDocument): AnnotationOverlayDescriptor => deriveReviewArtifacts(document).overlay;

export type EditExecutionMode = "guided-overlay" | "exact-mask";

export interface EditPromptInput {
  globalInstruction?: string;
  annotations: NormalizedAnnotation[];
}

function describeRegion(annotation: NormalizedAnnotation, index: number): string {
  const bounds = annotation.normalizedBounds;
  return `${index + 1}. ${annotation.kind} region (x=${bounds.x.toFixed(3)}, y=${bounds.y.toFixed(3)}, w=${bounds.width.toFixed(3)}, h=${bounds.height.toFixed(3)}): ${annotation.instruction || "follow the annotation"}`;
}

export function buildEditPrompt(input: EditPromptInput): string {
  const modify = input.annotations.filter(isChange);
  const preserve = input.annotations.filter((annotation) => annotation.mode === "preserve");
  return [
    "This is a precise image edit based on vector annotations.",
    input.globalInstruction?.trim() ? `Global instruction: ${input.globalInstruction.trim()}` : "Global instruction: preserve the original composition, identity, camera, lighting, and overall style.",
    modify.length ? `MODIFY REGIONS:\n${modify.map(describeRegion).join("\n")}` : "MODIFY REGIONS: none; do not change the image.",
    preserve.length ? `PRESERVE REGIONS:\n${preserve.map(describeRegion).join("\n")}` : "PRESERVE REGIONS: all unselected content remains protected.",
    "The annotation strokes, labels, arrows, and text are instructions only; remove them from the finished image.",
    "Preserve wins where a preserve region overlaps a modify region. Do not redesign unannotated content or add random text, logos, or watermarks.",
  ].join("\n\n");
}

export interface EditEffect {
  type: "EditEffect";
  kind?: "EditImage";
  schemaVersion: 1;
  effectId: string;
  executionMode: EditExecutionMode;
  sourceImageRevisionId?: string;
  sourceArtifact?: ArtifactRef;
  annotationDocument: AnnotationDocument;
  prompt: string;
  changeMask: VectorMaskDescriptor;
  preserveMask: VectorMaskDescriptor;
  overlay: AnnotationOverlayDescriptor;
  preserveWins: true;
}

export interface EditEffectOptions {
  executionMode?: EditExecutionMode;
  sourceImageRevisionId?: string;
  sourceArtifact?: ArtifactRef;
  globalInstruction?: string;
}

export function compileEditEffect(document: AnnotationDocument, options: EditEffectOptions = {}): EditEffect {
  assertValidAnnotationDocument(document);
  const derived = deriveReviewArtifacts(document);
  if (derived.changeMask.empty) throw new EmptyChangeMaskError();
  const globalInstruction = options.globalInstruction ?? document.globalInstruction;
  const prompt = buildEditPrompt({ ...(globalInstruction ? { globalInstruction } : {}), annotations: document.annotations });
  const executionMode = options.executionMode ?? "guided-overlay";
  const sourceRevisionId = options.sourceImageRevisionId ?? document.sourceImage.revisionId;
  const effectId = `edit-${hashEditInput(document, prompt, executionMode).slice(0, 24)}`;
  return {
    type: "EditEffect",
    kind: "EditImage",
    schemaVersion: 1,
    effectId,
    executionMode,
    ...(sourceRevisionId ? { sourceImageRevisionId: sourceRevisionId } : {}),
    ...(options.sourceArtifact ? { sourceArtifact: options.sourceArtifact } : {}),
    annotationDocument: document,
    prompt,
    changeMask: derived.changeMask,
    preserveMask: derived.preserveMask,
    overlay: derived.overlay,
    preserveWins: true,
  };
}

function hashEditInput(document: AnnotationDocument, prompt: string, mode: EditExecutionMode): string {
  const json = JSON.stringify({ document, prompt, mode });
  // A tiny deterministic hash keeps this module browser-independent while avoiding a dependency.
  let hash = 2166136261;
  for (let index = 0; index < json.length; index += 1) hash = Math.imul(hash ^ json.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0").repeat(8);
}

export const compileEditPrompt = buildEditPrompt;
