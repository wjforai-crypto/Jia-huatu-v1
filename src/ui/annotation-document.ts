import type {
  AnnotationDocument,
  AnnotationRecord,
  ImageSource,
  NormalizedBounds,
  PixelBounds,
  Point,
} from "./types.js";

const MAX_COORDINATE = 1;
const PRECISION = 10_000;

const round = (value: number) => Math.round(value * PRECISION) / PRECISION;
const finite = (value: number, fallback = 0) => Number.isFinite(value) ? value : fallback;
const clamp01 = (value: number) => Math.min(MAX_COORDINATE, Math.max(0, finite(value)));

export function normalizeBounds(bounds: PixelBounds, image: Pick<ImageSource, "width" | "height">): PixelBounds & { normalizedBounds: NormalizedBounds } {
  if (image.width <= 0 || image.height <= 0) throw new Error("原图尺寸必须为正数。");
  const left = Math.min(image.width, Math.max(0, finite(bounds.left)));
  const top = Math.min(image.height, Math.max(0, finite(bounds.top)));
  const width = Math.min(image.width - left, Math.max(0, finite(bounds.width)));
  const height = Math.min(image.height - top, Math.max(0, finite(bounds.height)));
  return {
    left,
    top,
    width,
    height,
    normalizedBounds: {
      x: round(left / image.width),
      y: round(top / image.height),
      width: round(width / image.width),
      height: round(height / image.height),
    },
  };
}

export function normalizePoint(point: Point, image: Pick<ImageSource, "width" | "height">): Point {
  if (image.width <= 0 || image.height <= 0) throw new Error("原图尺寸必须为正数。");
  return {
    x: round(clamp01(finite(point.x) / image.width)),
    y: round(clamp01(finite(point.y) / image.height)),
  };
}

export function denormalizeBounds(bounds: NormalizedBounds, image: Pick<ImageSource, "width" | "height">): PixelBounds {
  if (image.width <= 0 || image.height <= 0) throw new Error("原图尺寸必须为正数。");
  return {
    left: round(clamp01(bounds.x) * image.width),
    top: round(clamp01(bounds.y) * image.height),
    width: round(clamp01(bounds.width) * image.width),
    height: round(clamp01(bounds.height) * image.height),
  };
}

export function denormalizePoint(point: Point, image: Pick<ImageSource, "width" | "height">): Point {
  if (image.width <= 0 || image.height <= 0) throw new Error("原图尺寸必须为正数。");
  return {
    x: round(clamp01(point.x) * image.width),
    y: round(clamp01(point.y) * image.height),
  };
}

function canonicalPoint(point: Point): Point {
  return { x: round(clamp01(point.x)), y: round(clamp01(point.y)) };
}

function canonicalRecord(record: AnnotationRecord, image: Pick<ImageSource, "width" | "height">): AnnotationRecord {
  const normalized = normalizeBounds(record.bounds, image);
  const points = record.points?.map((point) => ({ x: finite(point.x), y: finite(point.y) }));
  const normalizedPoints = points?.map((point) => normalizePoint(point, image));
  const result: AnnotationRecord = {
    id: record.id.trim(),
    kind: record.kind,
    mode: record.mode,
    instruction: record.instruction.trim(),
    bounds: {
      left: round(normalized.left),
      top: round(normalized.top),
      width: round(normalized.width),
      height: round(normalized.height),
    },
    normalizedBounds: normalized.normalizedBounds,
  };
  if (points?.length) result.points = points.map((point) => ({ x: round(point.x), y: round(point.y) }));
  if (normalizedPoints?.length) result.normalizedPoints = normalizedPoints.map(canonicalPoint);
  if (record.fabricObject) result.fabricObject = record.fabricObject;
  if (record.createdAt) result.createdAt = record.createdAt;
  if (record.updatedAt) result.updatedAt = record.updatedAt;
  return result;
}

export interface CreateAnnotationDocumentInput {
  sourceImage: ImageSource & { revisionId?: string };
  annotations?: AnnotationRecord[];
  globalInstruction?: string;
  now?: string;
}

/** Create a review document without embedding source image bytes. */
export function createAnnotationDocument(input: CreateAnnotationDocumentInput): AnnotationDocument {
  const now = input.now ?? new Date().toISOString();
  const revisionId = input.sourceImage.revisionId?.trim() || "unregistered-source";
  const sourceImage: AnnotationDocument["sourceImage"] = {
    revisionId,
    width: input.sourceImage.width,
    height: input.sourceImage.height,
  };
  if (input.sourceImage.sha256) sourceImage.sha256 = input.sourceImage.sha256;
  if (input.sourceImage.mediaType) sourceImage.mediaType = input.sourceImage.mediaType;
  return {
    schemaVersion: "1.0",
    sourceImage,
    annotations: (input.annotations ?? []).map((record) => canonicalRecord(record, input.sourceImage)),
    globalInstruction: input.globalInstruction?.trim() ?? "",
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Normalize a document loaded from the host.  This is intentionally strict
 * about dimensions and schema, while allowing an empty annotation list.
 */
export function normalizeAnnotationDocument(document: AnnotationDocument): AnnotationDocument {
  if (document.schemaVersion !== "1.0") throw new Error(`不支持的批注文档版本：${document.schemaVersion}`);
  const source = document.sourceImage;
  if (!source || source.width <= 0 || source.height <= 0) throw new Error("批注文档缺少有效原图尺寸。");
  return {
    schemaVersion: "1.0",
    sourceImage: {
      revisionId: String(source.revisionId || "unregistered-source"),
      width: source.width,
      height: source.height,
      ...(source.sha256 ? { sha256: source.sha256 } : {}),
      ...(source.mediaType ? { mediaType: source.mediaType } : {}),
    },
    annotations: document.annotations.map((record) => canonicalRecord(record, source)),
    globalInstruction: document.globalInstruction.trim(),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

/** Stable JSON used by save-review intents and pure tests. */
export function serializeAnnotationDocument(document: AnnotationDocument): string {
  const normalized = normalizeAnnotationDocument(document);
  const sorted = {
    schemaVersion: normalized.schemaVersion,
    sourceImage: normalized.sourceImage,
    annotations: [...normalized.annotations].sort((a, b) => a.id.localeCompare(b.id)),
    globalInstruction: normalized.globalInstruction,
    createdAt: normalized.createdAt,
    updatedAt: normalized.updatedAt,
  } satisfies AnnotationDocument;
  return JSON.stringify(sorted);
}

export function deserializeAnnotationDocument(value: string | unknown): AnnotationDocument {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object") throw new Error("批注文档不是有效对象。");
  const candidate = parsed as Partial<AnnotationDocument>;
  if (candidate.schemaVersion !== "1.0" || !candidate.sourceImage || !Array.isArray(candidate.annotations)) {
    throw new Error("批注文档结构无效。");
  }
  return normalizeAnnotationDocument({
    schemaVersion: "1.0",
    sourceImage: candidate.sourceImage,
    annotations: candidate.annotations,
    globalInstruction: typeof candidate.globalInstruction === "string" ? candidate.globalInstruction : "",
    createdAt: typeof candidate.createdAt === "string" ? candidate.createdAt : new Date(0).toISOString(),
    updatedAt: typeof candidate.updatedAt === "string" ? candidate.updatedAt : new Date(0).toISOString(),
  });
}

export function documentHasModifications(document: AnnotationDocument): boolean {
  return document.annotations.some((annotation) => annotation.mode === "modify" || annotation.mode === "crop" || annotation.mode === "outpaint");
}
