import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  CompositionValidationError,
  createCompositionDocument,
  renderCompositionPreview,
  validateCompositionDocument,
  type CompositionDocument,
} from "../../composition/index.js";
import {
  AnnotationValidationError,
  compileEditEffect,
  createAnnotationDocument,
  deriveReviewArtifacts,
  validateAnnotationDocument,
  type AnnotationDocument,
} from "../../review/index.js";
import type { ArtifactRef } from "../../artifacts/index.js";
import { ArtifactStore } from "../../artifacts/index.js";
import type { ProjectSnapshot, StudioEffect, StudioIntent, StudioReadModel } from "../../studio-kernel/index.js";
import { ApplicationContext, type ApplicationContextValue } from "../application.js";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { errorResult, resultFor } from "./errors.js";

export const UI_RESOURCE_URI = "ui://visual-image-studio/v1.html";
export const DEFAULT_UI_IMAGE_DATA_LIMIT = 16 * 1024 * 1024;

const recordSchema = z.record(z.string(), z.unknown());

const openInputSchema = {
  mode: z.enum(["create", "resume"]),
  brief: recordSchema.optional(),
  commandId: z.string().optional(),
  projectId: z.string().optional(),
  atRevisionId: z.string().optional(),
};

const advanceInputSchema = {
  projectId: z.string(),
  expectedProjectVersion: z.number().int(),
  commandId: z.string(),
  intent: recordSchema,
};

const readInputSchema = {
  projectId: z.string(),
  atRevisionId: z.string().optional(),
};

const artifactInputSchema = {
  projectId: z.string(),
  expectedProjectVersion: z.number().int(),
  commandId: z.string(),
  effectId: z.string().optional(),
  filePath: z.string().optional(),
  localPath: z.string().optional(),
  path: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
};

const studioOpenInputSchema = {
  projectId: z.string(),
  atRevisionId: z.string().optional(),
};

export interface VisualToolRegistrationOptions {
  uiResourceUri?: string;
  uiImageDataLimit?: number;
}

export interface VisualToolHandlers {
  visualProjectOpen(args: Record<string, unknown>): Promise<CallToolResult>;
  visualProjectAdvance(args: Record<string, unknown>): Promise<CallToolResult>;
  visualProjectRead(args: Record<string, unknown>): Promise<CallToolResult>;
  visualArtifactRecord(args: Record<string, unknown>): Promise<CallToolResult>;
  visualStudioOpen(args: Record<string, unknown>): Promise<CallToolResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function intentType(value: Record<string, unknown>): string {
  return stringValue(value.type) ?? stringValue(value.kind) ?? stringValue(value.intent) ?? "";
}

const COMPOSITION_DOCUMENT_KEYS = [
  "schema", "schemaVersion", "version", "rendererVersion", "title", "prompt", "aspectRatio", "width", "height",
  "canvas", "camera", "visualCenter", "lighting", "palette", "style", "meaning", "compositionGuidance", "negativeConstraints", "subjects",
  "layers", "textZones", "markups", "notes", "requiredContent", "forbiddenContent",
] as const;

function compactCompositionInput(value: unknown): Record<string, unknown> | undefined {
  const source = isRecord(value) ? value : undefined;
  if (!source) return undefined;
  const document = isRecord(source.document) ? source.document : source;
  const compact: Record<string, unknown> = {};
  for (const key of COMPOSITION_DOCUMENT_KEYS) {
    if (document[key] !== undefined) compact[key] = clone(document[key]);
  }
  return compact;
}

/** Normalize UI-only intents before they cross into StudioKernel. */
function normalizeUiIntent(intent: Record<string, unknown>): Record<string, unknown> {
  switch (intentType(intent)) {
    case "approve-composition":
      return { type: "ApproveComposition" };
    case "revise-composition": {
      const composition = compactCompositionInput(intent.composition ?? intent.document);
      const instruction = stringValue(intent.instruction);
      return {
        type: "ReviseComposition",
        ...(instruction ? { summary: instruction } : {}),
        ...(composition && Object.keys(composition).length ? { composition } : {}),
      };
    }
    case "save-review":
      return {
        type: "SaveReview",
        ...(intent.document !== undefined ? { annotationDocument: intent.document } : {}),
      };
    case "request-image-edit":
      return {
        type: "RequestImageEdit",
        ...(intent.document !== undefined ? { annotationDocument: intent.document } : {}),
      };
    case "restore-revision":
      return { type: "RestoreRevision", revisionId: intent.revisionId };
    case "select-revision":
      throw new Error("select-revision is read-only; use visual_project_read with atRevisionId.");
    default:
      return intent;
  }
}

function summaryForEnvelope(operation: string, envelope: { projectId: string; projectVersion: number; phase: string; next: string }): string {
  return `${operation}: ${envelope.phase}; next ${envelope.next}; project version ${envelope.projectVersion}.`;
}

function compositionInputFromIntent(intent: Record<string, unknown>): Record<string, unknown> {
  const output = intent.composition
    ?? intent.compositionDocument
    ?? intent.output
    ?? intent.result
    ?? (isRecord(intent.effect) ? intent.effect.output : undefined);
  if (!isRecord(output)) throw new Error("CompleteEffect requires a structured composition document.");
  return output;
}

interface PreparedComposition {
  intent: Record<string, unknown>;
  document: CompositionDocument;
  preview: ReturnType<typeof renderCompositionPreview>;
  previewArtifact: ArtifactRef;
}

async function prepareComposition(context: ApplicationContextValue, intent: Record<string, unknown>): Promise<PreparedComposition> {
  const input = compositionInputFromIntent(intent);
  let document: CompositionDocument;
  try {
    document = createCompositionDocument(input as never);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "The composition document could not be normalized.";
    throw new CompositionValidationError({
      valid: false,
      errors: [{ path: "$", code: "COMPOSITION_INVALID", message }],
      warnings: [],
    });
  }
  const validation = validateCompositionDocument(document);
  if (!validation.valid) throw new CompositionValidationError(validation);
  const preview = renderCompositionPreview(document);
  const previewArtifact = await context.artifactStore.put(preview.svg, {
    mediaType: "image/svg+xml",
    width: preview.width,
    height: preview.height,
  });
  return {
    // Keep the domain document canonical while retaining the content-addressed
    // preview reference in the immutable revision payload owned by the kernel.
    intent: { ...intent, composition: { ...document, previewArtifact: previewArtifact } },
    document,
    preview,
    previewArtifact,
  };
}

function currentImageArtifact(readModel: StudioReadModel): ArtifactRef | undefined {
  const imageId = readModel.current.imageRevisionId;
  const revision = readModel.revisions.find((candidate) => candidate.id === imageId && candidate.type === "image");
  const artifact = revision?.payload.artifact;
  return isRecord(artifact) && typeof artifact.id === "string" && typeof artifact.localPath === "string"
    ? artifact as unknown as ArtifactRef
    : undefined;
}

function annotationInputFromRaw(raw: unknown, readModel: StudioReadModel): Record<string, unknown> {
  const imageArtifact = currentImageArtifact(readModel);
  const imageRevisionId = readModel.current.imageRevisionId;
  const width = imageArtifact?.width;
  const height = imageArtifact?.height;
  if (Array.isArray(raw)) {
    if (!width || !height) throw new Error("Annotation dimensions are required when no source image metadata is supplied.");
    return {
      sourceImage: {
        width,
        height,
        ...(imageRevisionId ? { revisionId: imageRevisionId } : {}),
        ...(imageArtifact?.id ? { artifactId: imageArtifact.id } : {}),
        ...(imageArtifact?.sha256 ? { sha256: imageArtifact.sha256 } : {}),
        ...(imageArtifact?.mediaType ? { mediaType: imageArtifact.mediaType } : {}),
      },
      originalWidth: width,
      originalHeight: height,
      annotations: raw,
    };
  }
  if (!isRecord(raw)) throw new Error("A structured annotation document is required.");
  if (raw.schema === "visual-image-studio.annotation" && raw.schemaVersion === 1) return raw;
  const source = isRecord(raw.sourceImage) ? raw.sourceImage : {};
  const sourceWidth = typeof source.width === "number" ? source.width : width;
  const sourceHeight = typeof source.height === "number" ? source.height : height;
  if (!(sourceWidth && sourceHeight)) throw new Error("Annotation dimensions are required.");
  // UI documents may contain a presentation src/data URL. Strip it before the
  // document enters the domain so image bytes never cross a model-visible tool.
  const safeSource = {
    width: sourceWidth,
    height: sourceHeight,
    ...(stringValue(source.revisionId) || imageRevisionId ? { revisionId: stringValue(source.revisionId) ?? imageRevisionId } : {}),
    ...(stringValue(source.artifactId) || imageArtifact?.id ? { artifactId: stringValue(source.artifactId) ?? imageArtifact?.id } : {}),
    ...(stringValue(source.sha256) || imageArtifact?.sha256 ? { sha256: stringValue(source.sha256) ?? imageArtifact?.sha256 } : {}),
    ...(stringValue(source.mediaType) || imageArtifact?.mediaType ? { mediaType: stringValue(source.mediaType) ?? imageArtifact?.mediaType } : {}),
  };
  if (raw.annotations !== undefined && !Array.isArray(raw.annotations)) throw new Error("annotations must be an array.");
  return {
    ...raw,
    sourceImage: safeSource,
    originalWidth: sourceWidth,
    originalHeight: sourceHeight,
    imageWidth: sourceWidth,
    imageHeight: sourceHeight,
    annotations: Array.isArray(raw.annotations) ? raw.annotations : [],
  };
}

function normalizeReview(raw: unknown, readModel: StudioReadModel): AnnotationDocument {
  const input = annotationInputFromRaw(raw, readModel);
  if (input.schema === "visual-image-studio.annotation" && input.schemaVersion === 1) {
    const validation = validateAnnotationDocument(input);
    if (!validation.valid) throw new AnnotationValidationError(validation);
    return input as unknown as AnnotationDocument;
  }
  const document = createAnnotationDocument(input as never);
  const validation = validateAnnotationDocument(document);
  if (!validation.valid) throw new AnnotationValidationError(validation);
  return document;
}

function annotationRawFromIntent(intent: Record<string, unknown>, readModel: StudioReadModel): unknown {
  const explicit = intent.annotationDocument ?? intent.annotations;
  if (explicit !== undefined) return explicit;
  const reviewId = stringValue(intent.reviewRevisionId) ?? readModel.current.reviewRevisionId;
  const revision = reviewId ? readModel.revisions.find((candidate) => candidate.id === reviewId && candidate.type === "review") : undefined;
  return revision?.payload.annotationDocument;
}

function effectFor(readModel: StudioReadModel, kind: StudioEffect["kind"]): StudioEffect | undefined {
  return [...readModel.effects].reverse().find((effect) => effect.kind === kind && effect.projectVersion === readModel.projectVersion);
}

function sniffImage(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | "image/gif" {
  const starts = (values: number[]) => values.every((value, index) => bytes[index] === value);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x52, 0x49, 0x46, 0x46]) && startsAt(8, [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  if (starts([0x47, 0x49, 0x46, 0x38])) return "image/gif";
  throw new Error("The selected file is not a supported PNG, JPEG, WebP, or GIF image.");

  function startsAt(offset: number, values: number[]): boolean {
    return values.every((value, index) => bytes[offset + index] === value);
  }
}

function sniffImageDimensions(bytes: Uint8Array, mediaType: string): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mediaType === "image/png" && bytes.byteLength >= 24) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (mediaType === "image/gif" && bytes.byteLength >= 10) {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (mediaType === "image/jpeg") {
    let offset = 2;
    while (offset + 9 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      const marker = bytes[offset + 1] ?? 0;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01) { offset += 2; continue; }
      const length = view.getUint16(offset + 2);
      if (length < 2 || offset + 2 + length > bytes.byteLength) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
      }
      offset += 2 + length;
    }
  }
  if (mediaType === "image/webp" && bytes.byteLength >= 30) {
    const chunk = new TextDecoder().decode(bytes.slice(12, 16));
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24] ?? 0) + ((bytes[25] ?? 0) << 8) + ((bytes[26] ?? 0) << 16);
      const height = 1 + (bytes[27] ?? 0) + ((bytes[28] ?? 0) << 8) + ((bytes[29] ?? 0) << 16);
      return { width, height };
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const width = 1 + (bytes[21] ?? 0) + (((bytes[22] ?? 0) & 0x3f) << 8);
      const height = 1 + ((bytes[22] ?? 0) >> 6) + ((bytes[23] ?? 0) << 2) + (((bytes[24] ?? 0) & 0x0f) << 10);
      return { width, height };
    }
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
  }
  return undefined;
}

async function importLocalImage(store: ArtifactStore, filePath: string, width?: number, height?: number): Promise<ArtifactRef> {
  if (!isAbsolute(filePath)) throw new Error("filePath must be an absolute local path.");
  const requested = resolve(filePath);
  const canonical = await realpath(requested);
  const info = await stat(canonical);
  if (!info.isFile()) throw new Error("filePath must point to a regular file.");
  const maxBytes = store.options.maxBytes ?? 64 * 1024 * 1024;
  if (info.size <= 0 || info.size > maxBytes) throw new Error(`Image file size must be between 1 and ${maxBytes} bytes.`);
  const bytes = await readFile(canonical);
  const mediaType = sniffImage(bytes);
  const dimensions = sniffImageDimensions(bytes, mediaType);
  return store.put(bytes, {
    mediaType,
    ...(width !== undefined ? { width } : dimensions?.width !== undefined ? { width: dimensions.width } : {}),
    ...(height !== undefined ? { height } : dimensions?.height !== undefined ? { height: dimensions.height } : {}),
  });
}

function makeDataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}

function imageSourceForArtifact(artifact: ArtifactRef, revisionId: string | undefined, bytes: Uint8Array | undefined): Record<string, unknown> {
  return {
    src: bytes ? makeDataUrl(artifact.mediaType, bytes) : `artifact://${encodeURIComponent(artifact.id)}`,
    width: artifact.width ?? 1,
    height: artifact.height ?? 1,
    ...(revisionId ? { revisionId } : {}),
    sha256: artifact.sha256,
    mediaType: artifact.mediaType,
    label: "Generated image",
  };
}

async function buildStudioSnapshot(
  context: ApplicationContextValue,
  readModel: StudioReadModel,
  imageDataLimit: number,
): Promise<Record<string, unknown>> {
  const compositionRevision = readModel.current.compositionRevisionId
    ? readModel.revisions.find((candidate) => candidate.id === readModel.current.compositionRevisionId && candidate.type === "composition")
    : undefined;
  let composition: Record<string, unknown> | undefined;
  if (compositionRevision && isRecord(compositionRevision.payload.composition)) {
    const document = createCompositionDocument(compositionRevision.payload.composition as never);
    const validation = validateCompositionDocument(document);
    if (!validation.valid) throw new CompositionValidationError(validation);
    const preview = renderCompositionPreview(document);
    const previewArtifact = await context.artifactStore.put(preview.svg, {
      mediaType: "image/svg+xml",
      width: preview.width,
      height: preview.height,
    });
    composition = {
      document,
      svg: preview.svg,
      title: document.title,
      directorNotes: document.notes,
      artifactTrust: "trusted",
      rendererVersion: preview.rendererVersion,
      aspectRatio: document.aspectRatio,
      artifactRef: previewArtifact,
    };
  }

  const imageArtifact = currentImageArtifact(readModel);
  let image: Record<string, unknown> | undefined;
  if (imageArtifact) {
    let bytes: Uint8Array | undefined;
    if (imageArtifact.byteLength <= imageDataLimit) {
      try {
        bytes = await context.artifactStore.read(imageArtifact);
      } catch {
        bytes = undefined;
      }
    }
    image = imageSourceForArtifact(imageArtifact, readModel.current.imageRevisionId, bytes);
  }

  const revisions = [];
  for (const revision of readModel.revisions) {
    if (revision.type !== "image") continue;
    const artifactId = revision.artifactIds[0];
    const artifact = artifactId ? readModel.artifacts.find((candidate) => candidate.id === artifactId) : undefined;
    if (!artifact || artifact.byteLength > imageDataLimit) continue;
    try {
      const bytes = await context.artifactStore.read(artifact);
      revisions.push({
        id: revision.id,
        label: revision.summary,
        src: makeDataUrl(artifact.mediaType, bytes),
        createdAt: revision.createdAt,
        status: revision.id === readModel.acceptedRevisionId ? "accepted" : revision.id === readModel.current.imageRevisionId ? "current" : "draft",
      });
    } catch {
      // A missing or corrupt historical artifact must not prevent the current
      // project snapshot from opening. It is excluded from the comparison rail.
    }
  }
  return {
    projectId: readModel.projectId,
    projectVersion: readModel.projectVersion,
    projectTitle: readModel.brief.title ?? readModel.brief.prompt,
    phase: readModel.phase,
    ...(composition ? { composition } : {}),
    ...(image ? { image } : {}),
    revisions,
  };
}

export function createVisualToolHandlers(
  context: ApplicationContextValue = new ApplicationContext(),
  options: VisualToolRegistrationOptions = {},
): VisualToolHandlers {
  const imageDataLimit = options.uiImageDataLimit ?? DEFAULT_UI_IMAGE_DATA_LIMIT;

  const visualProjectOpen = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      const mode = stringValue(args.mode);
      if (mode === "create") {
        if (!isRecord(args.brief)) throw new Error("brief is required when mode is create.");
        const commandId = stringValue(args.commandId);
        if (!commandId) throw new Error("commandId is required when mode is create.");
        const envelope = await context.kernel.open({ mode: "create", brief: clone(args.brief) as never, commandId });
        return resultFor(summaryForEnvelope("visual_project_open", envelope), envelope as unknown as Record<string, unknown>);
      }
      if (mode === "resume") {
        const projectId = stringValue(args.projectId);
        if (!projectId) throw new Error("projectId is required when mode is resume.");
        const atRevisionId = stringValue(args.atRevisionId);
        const envelope = await context.kernel.open({ mode: "resume", projectId, ...(atRevisionId ? { atRevisionId } : {}) });
        return resultFor(summaryForEnvelope("visual_project_open", envelope), envelope as unknown as Record<string, unknown>);
      }
      throw new Error("mode must be create or resume.");
    } catch (cause) {
      return errorResult(cause);
    }
  };

  const visualProjectAdvance = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      const projectId = stringValue(args.projectId);
      const commandId = stringValue(args.commandId);
      const expectedProjectVersion = args.expectedProjectVersion;
      if (!projectId || !commandId || typeof expectedProjectVersion !== "number" || !isRecord(args.intent)) throw new Error("projectId, expectedProjectVersion, commandId, and intent are required.");
      let intent = normalizeUiIntent(clone(args.intent));
      let additional: Record<string, unknown> = {};
      const type = intentType(intent);
      if (type === "CompleteEffect") {
        const prepared = await prepareComposition(context, intent);
        intent = prepared.intent;
        additional = { compositionPreview: { ...prepared.preview, artifactRef: prepared.previewArtifact } };
      } else if (type === "ReviseComposition" && isRecord(intent.composition)) {
        const document = createCompositionDocument(intent.composition as never);
        const validation = validateCompositionDocument(document);
        if (!validation.valid) throw new CompositionValidationError(validation);
        intent = { ...intent, composition: document };
      } else if (type === "SaveReview" || type === "RequestImageEdit") {
        const readModel = await context.kernel.read({ projectId });
        const document = normalizeReview(annotationRawFromIntent(intent, readModel), readModel);
        const derived = deriveReviewArtifacts(document);
        intent.annotationDocument = document;
        if (type === "SaveReview") {
          additional = { annotationDocument: document, reviewArtifacts: derived };
        } else {
          const sourceArtifact = currentImageArtifact(readModel);
          const sourceImageRevisionId = stringValue(intent.sourceImageRevisionId) ?? readModel.current.imageRevisionId;
          const instruction = stringValue(intent.instruction);
          const compiled = compileEditEffect(document, {
            executionMode: intent.executionMode === "exact-mask" ? "exact-mask" : "guided-overlay",
            ...(sourceImageRevisionId ? { sourceImageRevisionId } : {}),
            ...(sourceArtifact ? { sourceArtifact } : {}),
            ...(instruction ? { globalInstruction: instruction } : {}),
          });
          intent = {
            ...intent,
            annotationDocument: document,
            changeMask: compiled.changeMask,
            preserveMask: compiled.preserveMask,
            instruction: compiled.prompt,
            executionMode: compiled.executionMode,
          };
          additional = { editEffect: compiled };
        }
      }
      const envelope = await context.kernel.advance({
        projectId,
        expectedProjectVersion,
        commandId,
        intent: intent as StudioIntent,
      });
      // Mutation callers (including the UI bridge) need the same complete
      // presentation snapshot as a subsequent read.  Keep the existing
      // structured envelope/additional fields intact and expose the snapshot
      // through MCP `_meta` so image/artifact references remain host-owned.
      const latestModel = await context.kernel.read({ projectId });
      const studioSnapshot = await buildStudioSnapshot(context, latestModel, imageDataLimit);
      return resultFor(
        summaryForEnvelope("visual_project_advance", envelope),
        { ...envelope, ...additional },
        { studioSnapshot },
      );
    } catch (cause) {
      return errorResult(cause);
    }
  };

  const visualProjectRead = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      const projectId = stringValue(args.projectId);
      if (!projectId) throw new Error("projectId is required.");
      const atRevisionId = stringValue(args.atRevisionId);
      const model = await context.kernel.read({ projectId, ...(atRevisionId ? { atRevisionId } : {}) });
      const studioSnapshot = await buildStudioSnapshot(context, model, imageDataLimit);
      return resultFor(
        summaryForEnvelope("visual_project_read", model),
        model as unknown as Record<string, unknown>,
        { studioSnapshot },
      );
    } catch (cause) {
      return errorResult(cause);
    }
  };

  const visualArtifactRecord = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      const projectId = stringValue(args.projectId);
      const commandId = stringValue(args.commandId);
      const effectId = stringValue(args.effectId);
      const expectedProjectVersion = args.expectedProjectVersion;
      const filePath = stringValue(args.filePath) ?? stringValue(args.localPath) ?? stringValue(args.path);
      if (!projectId || !commandId || !effectId || typeof expectedProjectVersion !== "number" || !filePath) throw new Error("projectId, expectedProjectVersion, commandId, effectId, and an explicit local filePath are required.");
      const model = await context.kernel.read({ projectId });
      const expectedKind = model.phase === "GenerationPending" ? "GenerateImage" : model.phase === "EditPending" ? "EditImage" : undefined;
      const effect = model.effects.find((candidate) => candidate.id === effectId);
      if (!effect || !expectedKind || effect.kind !== expectedKind || effect.projectVersion !== model.projectVersion) throw new Error("effectId does not match the current pending image effect.");
      const artifact = await importLocalImage(context.artifactStore, filePath, typeof args.width === "number" ? args.width : undefined, typeof args.height === "number" ? args.height : undefined);
      const envelope = await context.kernel.advance({
        projectId,
        expectedProjectVersion,
        commandId,
        intent: { type: "RecordImageArtifact", effectId, artifact },
      });
      return resultFor(summaryForEnvelope("visual_artifact_record", envelope), { ...envelope, artifact });
    } catch (cause) {
      return errorResult(cause);
    }
  };

  const visualStudioOpen = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      const projectId = stringValue(args.projectId);
      if (!projectId) throw new Error("projectId is required.");
      const atRevisionId = stringValue(args.atRevisionId);
      const readModel = await context.kernel.read({ projectId, ...(atRevisionId ? { atRevisionId } : {}) });
      const studioSnapshot = await buildStudioSnapshot(context, readModel, imageDataLimit);
      const concise = {
        projectId: readModel.projectId,
        projectVersion: readModel.projectVersion,
        phase: readModel.phase,
        next: readModel.next,
        current: readModel.current,
      };
      return resultFor(summaryForEnvelope("visual_studio_open", readModel), concise, { studioSnapshot });
    } catch (cause) {
      return errorResult(cause);
    }
  };

  return { visualProjectOpen, visualProjectAdvance, visualProjectRead, visualArtifactRecord, visualStudioOpen };
}

export function registerVisualImageStudioTools(
  server: McpServer,
  context: ApplicationContextValue = new ApplicationContext(),
  options: VisualToolRegistrationOptions = {},
): Record<string, RegisteredTool> {
  const handlers = createVisualToolHandlers(context, options);
  const visualProjectOpen = server.registerTool("visual_project_open", {
    title: "Open Jia Huatu v1 project",
    description: "Create or resume a Jia Huatu v1 project.",
    inputSchema: openInputSchema,
  }, async (args) => handlers.visualProjectOpen(args as unknown as Record<string, unknown>));
  const visualProjectAdvance = server.registerTool("visual_project_advance", {
    title: "Advance Jia Huatu v1 project",
    description: "Apply one validated Jia Huatu v1 intent at an expected project version.",
    inputSchema: advanceInputSchema,
  }, async (args) => handlers.visualProjectAdvance(args as unknown as Record<string, unknown>));
  const visualProjectRead = server.registerTool("visual_project_read", {
    title: "Read Jia Huatu v1 project",
    description: "Read the current Jia Huatu v1 state and immutable revision history.",
    inputSchema: readInputSchema,
  }, async (args) => handlers.visualProjectRead(args as unknown as Record<string, unknown>));
  const visualArtifactRecord = server.registerTool("visual_artifact_record", {
    title: "Record Jia Huatu v1 image artifact",
    description: "Import an explicit local PNG, JPEG, WebP, or GIF file for the current Jia Huatu v1 image effect.",
    inputSchema: artifactInputSchema,
  }, async (args) => handlers.visualArtifactRecord(args as unknown as Record<string, unknown>));
  const visualStudioOpen = registerAppTool(server, "visual_studio_open", {
    title: "Open Jia Huatu v1",
    description: "Open the Jia Huatu v1 preview or review canvas for a project.",
    inputSchema: studioOpenInputSchema,
    _meta: { ui: { resourceUri: options.uiResourceUri ?? UI_RESOURCE_URI } },
  }, async (args) => handlers.visualStudioOpen(args as unknown as Record<string, unknown>));
  return { visual_project_open: visualProjectOpen, visual_project_advance: visualProjectAdvance, visual_project_read: visualProjectRead, visual_artifact_record: visualArtifactRecord, visual_studio_open: visualStudioOpen };
}
