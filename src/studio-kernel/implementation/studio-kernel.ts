import { randomUUID } from "node:crypto";
import type {
  AdvanceRequest,
  ApproveCompositionIntent,
  ArtifactRef,
  CompleteEffectIntent,
  CreateBranchIntent,
  ProjectCurrent,
  ProjectEvent,
  ProjectRepository,
  ProjectSnapshot,
  OpenRequest,
  ReadRequest,
  RecordImageArtifactIntent,
  Revision,
  RestoreRevisionIntent,
  ReviseCompositionIntent,
  SaveReviewIntent,
  StudioEffect,
  StudioEnvelope,
  StudioError,
  StudioIntent,
  StudioKernelOptions,
  StudioPhase,
  StudioReadModel,
  VisualBrief,
} from "../interface/types.js";
import type { NextStep } from "../interface/types.js";
import { MemoryProjectRepositoryAdapter } from "../../repository/memory-adapter.js";

export type { AdvanceRequest, ReadRequest, StudioEnvelope, StudioError, StudioIntent, StudioKernelOptions } from "../interface/types.js";

export interface StudioKernelContract {
  open(request: OpenRequest): Promise<StudioEnvelope>;
  advance(request: AdvanceRequest): Promise<StudioEnvelope>;
  read(request: ReadRequest): Promise<StudioReadModel>;
}

export interface StudioKernelDependencies extends StudioKernelOptions {
  repository?: ProjectRepository;
}

export class StudioKernelError extends Error implements StudioError {
  readonly code: string;
  readonly userMessage: string;
  readonly retryable: boolean;
  readonly statePreserved: boolean;
  readonly recoveryAction?: string;
  readonly details?: Record<string, unknown>;

  constructor(error: StudioError) {
    super(error.userMessage);
    this.name = "StudioKernelError";
    this.code = error.code;
    this.userMessage = error.userMessage;
    this.retryable = error.retryable;
    this.statePreserved = error.statePreserved;
    if (error.recoveryAction !== undefined) this.recoveryAction = error.recoveryAction;
    if (error.details !== undefined) this.details = error.details;
  }
}

const DEFAULT_EFFECT_TTL_MS = 60 * 60 * 1000;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function nowIso(now: () => Date): string {
  return now().toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function error(
  code: string,
  userMessage: string,
  options: { retryable?: boolean; recoveryAction?: string; details?: Record<string, unknown> } = {},
): StudioKernelError {
  const details: StudioError = {
    code,
    userMessage,
    retryable: options.retryable ?? false,
    statePreserved: true,
    ...(options.recoveryAction !== undefined ? { recoveryAction: options.recoveryAction } : {}),
    ...(options.details !== undefined ? { details: options.details } : {}),
  };
  return new StudioKernelError(details);
}

function intentType(intent: StudioIntent): string {
  const candidate = intent as unknown as Record<string, unknown>;
  const value = candidate.type ?? candidate.kind ?? candidate.intent;
  return typeof value === "string" ? value : "";
}

function validateCommandId(commandId: unknown): asserts commandId is string {
  if (!nonEmptyString(commandId)) throw error("INPUT_INVALID", "commandId is required.");
}

function validateBrief(brief: VisualBrief): void {
  if (!isRecord(brief) || !nonEmptyString(brief.prompt)) {
    throw error("INPUT_INVALID", "A non-empty visual brief prompt is required.");
  }
}

function validateArtifact(artifact: ArtifactRef): void {
  if (!isRecord(artifact)
    || !nonEmptyString(artifact.id)
    || !nonEmptyString(artifact.sha256)
    || !nonEmptyString(artifact.mediaType)
    || !nonEmptyString(artifact.localPath)
    || typeof artifact.byteLength !== "number"
    || !Number.isFinite(artifact.byteLength)
    || artifact.byteLength < 0) {
    throw error("EFFECT_OUTPUT_INVALID", "The image artifact reference is invalid.");
  }
}

function projectRevision(snapshot: ProjectSnapshot, revisionId: string | undefined): Revision | undefined {
  if (!revisionId) return undefined;
  return snapshot.revisions.find((revision) => revision.id === revisionId);
}

function revisionPayload(snapshot: ProjectSnapshot, revisionId: string | undefined): Record<string, unknown> | undefined {
  return projectRevision(snapshot, revisionId)?.payload;
}

function makeCurrent(snapshot: ProjectSnapshot): ProjectCurrent {
  return { ...snapshot.current };
}

/**
 * The deep module owning all workflow transitions. Adapters only persist snapshots and events.
 */
export class StudioKernel implements StudioKernelContract {
  readonly repository: ProjectRepository;
  private readonly effectTtlMs: number;
  private readonly now: () => Date;
  private readonly idFactory: () => string;

  constructor(repository?: ProjectRepository, options?: StudioKernelOptions);
  constructor(dependencies?: StudioKernelDependencies);
  constructor(
    repositoryOrDependencies: ProjectRepository | StudioKernelDependencies = new MemoryProjectRepositoryAdapter(),
    suppliedOptions: StudioKernelOptions = {},
  ) {
    const looksLikeRepository = typeof (repositoryOrDependencies as ProjectRepository).get === "function"
      && typeof (repositoryOrDependencies as ProjectRepository).save === "function";
    const dependencies: StudioKernelDependencies = looksLikeRepository
      ? suppliedOptions
      : repositoryOrDependencies as StudioKernelDependencies;
    this.repository = looksLikeRepository
      ? repositoryOrDependencies as ProjectRepository
      : dependencies.repository ?? new MemoryProjectRepositoryAdapter();
    this.effectTtlMs = dependencies.effectTtlMs ?? DEFAULT_EFFECT_TTL_MS;
    this.now = dependencies.now ?? dependencies.clock ?? (() => new Date());
    this.idFactory = dependencies.idFactory ?? randomUUID;
  }

  async open(request: OpenRequest): Promise<StudioEnvelope> {
    if (request.mode === "resume") {
      const snapshot = await this.repository.get(request.projectId);
      if (!snapshot) throw error("PROJECT_NOT_FOUND", `Project ${request.projectId} was not found.`);
      const normalized = this.normalizeSnapshot(snapshot);
      if (request.atRevisionId && !projectRevision(normalized, request.atRevisionId)) {
        throw error("REVISION_NOT_FOUND", `Revision ${request.atRevisionId} was not found.`);
      }
      return this.envelope(normalized, request.atRevisionId);
    }

    validateCommandId(request.commandId);
    const prior = await this.findCommand(request.commandId);
    if (prior) return prior;
    validateBrief(request.brief);

    const now = this.now();
    const projectId = this.idFactory();
    const snapshot: ProjectSnapshot = {
      schemaVersion: 1,
      id: projectId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      projectVersion: 1,
      brief: clone(request.brief),
      phase: "PlanningComposition",
      current: {},
      activeBranch: "main",
      branchHeads: {},
      revisions: [],
      artifacts: clone(request.brief.references ?? []),
      pendingEffects: [],
      effectHistory: [],
      commandResults: {},
    };
    const effect = this.issueEffect(snapshot, "PlanComposition", {
      brief: clone(request.brief),
    }, []);
    snapshot.pendingEffects.push(effect);
    snapshot.effectHistory?.push(effect);
    const envelope = this.envelope(snapshot);
    snapshot.commandResults[request.commandId] = envelope;
    const event = this.event(snapshot, request.commandId, "ProjectCreated", { brief: clone(request.brief) });
    try {
      await this.repository.create(snapshot, event);
    } catch (cause) {
      throw error("PERSISTENCE_FAILURE", "The project could not be saved.", {
        retryable: true,
        details: { cause: cause instanceof Error ? cause.message : String(cause) },
      });
    }
    return clone(envelope);
  }

  async advance(request: AdvanceRequest): Promise<StudioEnvelope> {
    validateCommandId(request.commandId);
    const loaded = await this.repository.get(request.projectId);
    if (!loaded) throw error("PROJECT_NOT_FOUND", `Project ${request.projectId} was not found.`);
    const snapshot = this.normalizeSnapshot(loaded);
    const prior = snapshot.commandResults[request.commandId];
    if (prior) return clone(prior);
    if (!Number.isInteger(request.expectedProjectVersion)) {
      throw error("INPUT_INVALID", "expectedProjectVersion must be an integer.");
    }
    if (request.expectedProjectVersion !== snapshot.projectVersion) {
      throw error("VERSION_CONFLICT", "The project changed before this command was applied.", {
        retryable: true,
        recoveryAction: "Read the project and retry with its current projectVersion.",
        details: {
          expectedProjectVersion: request.expectedProjectVersion,
          actualProjectVersion: snapshot.projectVersion,
        },
      });
    }
    if (!request.intent || !nonEmptyString(intentType(request.intent))) {
      throw error("INPUT_INVALID", "A supported StudioIntent is required.");
    }

    const working = clone(snapshot);
    const type = intentType(request.intent);
    switch (type) {
      case "CompleteEffect":
        this.completeEffect(working, request.intent as CompleteEffectIntent);
        break;
      case "ReviseComposition":
        this.reviseComposition(working, request.intent as ReviseCompositionIntent);
        break;
      case "ApproveComposition":
        this.approveComposition(working, request.intent as ApproveCompositionIntent);
        break;
      case "RecordImageArtifact":
        this.recordImageArtifact(working, request.intent as RecordImageArtifactIntent);
        break;
      case "SaveReview":
        this.saveReview(working, request.intent as SaveReviewIntent);
        break;
      case "RequestImageEdit":
        this.requestImageEdit(working, request.intent);
        break;
      case "AcceptImageRevision":
        this.acceptImageRevision(working, request.intent);
        break;
      case "RestoreRevision":
        this.restoreRevision(working, request.intent as RestoreRevisionIntent);
        break;
      case "CreateBranch":
        this.createBranch(working, request.intent as CreateBranchIntent);
        break;
      default:
        throw error("INPUT_INVALID", `Unsupported StudioIntent: ${type}.`);
    }

    working.projectVersion = snapshot.projectVersion + 1;
    working.updatedAt = nowIso(this.now);
    // Effects created during the transition bind to the committed version.
    for (const effect of working.pendingEffects) {
      if (effect.projectVersion === snapshot.projectVersion) effect.projectVersion = working.projectVersion;
    }
    const envelope = this.envelope(working);
    working.commandResults[request.commandId] = envelope;
    const event = this.event(working, request.commandId, type, this.eventPayload(request.intent));
    try {
      await this.repository.save(working, event);
    } catch (cause) {
      throw error("PERSISTENCE_FAILURE", "The project could not be saved.", {
        retryable: true,
        details: { cause: cause instanceof Error ? cause.message : String(cause) },
      });
    }
    return clone(envelope);
  }

  async read(request: ReadRequest | string): Promise<StudioReadModel> {
    const normalizedRequest: ReadRequest = typeof request === "string" ? { projectId: request } : request;
    const snapshot = await this.repository.get(normalizedRequest.projectId);
    if (!snapshot) throw error("PROJECT_NOT_FOUND", `Project ${normalizedRequest.projectId} was not found.`);
    const normalized = this.normalizeSnapshot(snapshot);
    const envelope = this.envelope(normalized, normalizedRequest.atRevisionId);
    return {
      ...envelope,
      brief: clone(normalized.brief),
      revisions: normalized.revisions.map((revision) => clone(revision)),
      effects: (normalized.effectHistory ?? normalized.pendingEffects).map((effect) => clone(effect)),
      ...(normalized.acceptedRevisionId ? { acceptedRevisionId: normalized.acceptedRevisionId } : {}),
    };
  }

  private normalizeSnapshot(input: ProjectSnapshot): ProjectSnapshot {
    const snapshot = clone(input);
    snapshot.schemaVersion = 1;
    snapshot.commandResults ??= {};
    snapshot.branchHeads ??= {};
    snapshot.activeBranch ??= "main";
    snapshot.current ??= {};
    snapshot.revisions ??= [];
    snapshot.artifacts ??= [];
    snapshot.pendingEffects ??= [];
    snapshot.effectHistory ??= [...snapshot.pendingEffects];
    return snapshot;
  }

  private envelope(snapshot: ProjectSnapshot, atRevisionId?: string): StudioEnvelope {
    const current = makeCurrent(snapshot);
    let phase = snapshot.phase;
    let next = this.nextStep(snapshot);
    if (atRevisionId) {
      const revision = projectRevision(snapshot, atRevisionId);
      if (!revision) throw error("REVISION_NOT_FOUND", `Revision ${atRevisionId} was not found.`);
      if (revision.type === "composition") {
        current.compositionRevisionId = revision.id;
        delete current.imageRevisionId;
        phase = "CompositionReady";
        next = "WaitForUser";
      } else if (revision.type === "image") {
        current.imageRevisionId = revision.id;
        phase = "ImageReady";
        next = "WaitForUser";
      }
    }
    const pending = snapshot.pendingEffects.at(-1);
    return {
      projectId: snapshot.id,
      projectVersion: snapshot.projectVersion,
      phase,
      current,
      artifacts: snapshot.artifacts.map((artifact) => clone(artifact)),
      next,
      warnings: [],
      ...(pending && (next === "PlanComposition" || next === "GenerateImage" || next === "EditImage")
        ? { effect: clone(pending) }
        : {}),
      branch: snapshot.activeBranch,
      branchHeads: { ...snapshot.branchHeads },
    };
  }

  private nextStep(snapshot: ProjectSnapshot): NextStep {
    switch (snapshot.phase) {
      case "PlanningComposition": return "PlanComposition";
      case "GenerationPending": return "GenerateImage";
      case "EditPending": return "EditImage";
      case "Accepted": return "Completed";
      case "BriefDraft": return "PlanComposition";
      default: return "WaitForUser";
    }
  }

  private issueEffect(
    snapshot: ProjectSnapshot,
    kind: StudioEffect["kind"],
    payload: Record<string, unknown>,
    inputRevisionIds: string[],
  ): StudioEffect {
    const createdAt = this.now();
    const expiresAt = new Date(createdAt.getTime() + Math.max(0, this.effectTtlMs));
    const id = this.idFactory();
    return {
      id,
      effectId: id,
      kind,
      type: kind,
      projectId: snapshot.id,
      projectVersion: snapshot.projectVersion,
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      inputRevisionIds: [...inputRevisionIds],
      payload: clone(payload),
    };
  }

  private pendingEffect(snapshot: ProjectSnapshot, kind: StudioEffect["kind"]): StudioEffect {
    const effect = [...snapshot.pendingEffects].reverse().find((candidate) => candidate.kind === kind);
    if (!effect) throw error("ORDER_VIOLATION", `No pending ${kind} effect is available.`);
    if (effect.projectVersion !== snapshot.projectVersion || new Date(effect.expiresAt).getTime() <= this.now().getTime()) {
      throw error("EFFECT_STALE", "This effect is no longer current and must be regenerated.", {
        retryable: true,
        recoveryAction: "Read the project and request a fresh effect.",
        details: { effectId: effect.id, effectProjectVersion: effect.projectVersion, projectVersion: snapshot.projectVersion },
      });
    }
    return effect;
  }

  private consumeEffect(snapshot: ProjectSnapshot, effectId: string): StudioEffect {
    const index = snapshot.pendingEffects.findIndex((effect) => effect.id === effectId);
    if (index < 0) throw error("EFFECT_RESULT_CONFLICT", "The effect is unknown, already completed, or belongs to another state.");
    const effect = snapshot.pendingEffects[index];
    if (!effect) throw error("EFFECT_RESULT_CONFLICT", "The effect is unknown.");
    if (effect.projectVersion !== snapshot.projectVersion || new Date(effect.expiresAt).getTime() <= this.now().getTime()) {
      throw error("EFFECT_STALE", "This effect is no longer current and must be regenerated.", {
        retryable: true,
        recoveryAction: "Read the project and request a fresh effect.",
        details: { effectId, effectProjectVersion: effect.projectVersion, projectVersion: snapshot.projectVersion },
      });
    }
    snapshot.pendingEffects.splice(index, 1);
    return effect;
  }

  private completeEffect(snapshot: ProjectSnapshot, intent: CompleteEffectIntent): void {
    if (snapshot.phase !== "PlanningComposition") {
      throw error("ORDER_VIOLATION", "Composition can only be completed while planning.");
    }
    const effect = this.pendingEffect(snapshot, "PlanComposition");
    if (intent.effectId !== effect.id) throw error("EFFECT_RESULT_CONFLICT", "The completion does not match the current effect.");
    const output = intent.composition
      ?? intent.compositionDocument
      ?? intent.output
      ?? intent.result
      ?? (isRecord(intent.effect) ? intent.effect.output : undefined);
    if (intent.status === "failed") {
      throw error("IMAGE_TOOL_FAILED", intent.error ?? "The composition effect failed.", { retryable: true });
    }
    if (!isRecord(output)) throw error("EFFECT_OUTPUT_INVALID", "CompleteEffect requires a structured composition output.");
    this.consumeEffect(snapshot, effect.id);
    const revision = this.addRevision(snapshot, {
      type: "composition",
      parentRevisionIds: effect.inputRevisionIds,
      summary: "Composition completed",
      payload: { composition: clone(output), effectId: effect.id },
      artifactIds: [],
    });
    snapshot.current.compositionRevisionId = revision.id;
    delete snapshot.current.imageRevisionId;
    snapshot.phase = "CompositionReady";
  }

  private reviseComposition(snapshot: ProjectSnapshot, intent: ReviseCompositionIntent): void {
    if (snapshot.phase !== "CompositionReady") throw error("ORDER_VIOLATION", "Composition can only be revised when it is ready.");
    const output = intent.composition ?? intent.output;
    if (isRecord(output)) {
      const revision = this.addRevision(snapshot, {
        type: "composition",
        parentRevisionIds: snapshot.current.compositionRevisionId ? [snapshot.current.compositionRevisionId] : [],
        summary: intent.summary ?? "Composition revised",
        payload: { composition: clone(output) },
        artifactIds: [],
      });
      snapshot.current.compositionRevisionId = revision.id;
      snapshot.phase = "CompositionReady";
      return;
    }
    snapshot.phase = "PlanningComposition";
    const effect = this.issueEffect(snapshot, "PlanComposition", {
      brief: clone(snapshot.brief),
      previousCompositionRevisionId: snapshot.current.compositionRevisionId,
    }, snapshot.current.compositionRevisionId ? [snapshot.current.compositionRevisionId] : []);
    snapshot.pendingEffects.push(effect);
    snapshot.effectHistory?.push(effect);
  }

  private approveComposition(snapshot: ProjectSnapshot, intent: ApproveCompositionIntent): void {
    if (snapshot.phase !== "CompositionReady") throw error("ORDER_VIOLATION", "Only a ready composition can be approved.");
    const compositionId = intent.compositionRevisionId ?? snapshot.current.compositionRevisionId;
    const composition = projectRevision(snapshot, compositionId);
    if (!composition || composition.type !== "composition") throw error("REVISION_NOT_FOUND", "The composition revision was not found.");
    snapshot.current.compositionRevisionId = composition.id;
    snapshot.phase = "GenerationPending";
    const effect = this.issueEffect(snapshot, "GenerateImage", {
      brief: clone(snapshot.brief),
      compositionRevisionId: composition.id,
      composition: clone(revisionPayload(snapshot, composition.id)?.composition ?? composition.payload),
    }, [composition.id]);
    snapshot.pendingEffects.push(effect);
    snapshot.effectHistory?.push(effect);
  }

  private recordImageArtifact(snapshot: ProjectSnapshot, intent: RecordImageArtifactIntent): void {
    if (snapshot.phase !== "GenerationPending" && snapshot.phase !== "EditPending") {
      throw error("ORDER_VIOLATION", "An image artifact can only be recorded for a pending image effect.");
    }
    const expectedKind = snapshot.phase === "GenerationPending" ? "GenerateImage" : "EditImage";
    const active = this.pendingEffect(snapshot, expectedKind);
    const effectId = intent.effectId ?? active.id;
    if (effectId !== active.id) throw error("EFFECT_RESULT_CONFLICT", "The artifact does not match the current effect.");
    const suppliedArtifact = intent.artifact ?? intent.artifactRef;
    if (!suppliedArtifact) throw error("EFFECT_OUTPUT_INVALID", "RecordImageArtifact requires an artifact reference.");
    validateArtifact(suppliedArtifact);
    const effect = this.consumeEffect(snapshot, active.id);
    const existingArtifact = snapshot.artifacts.find((candidate) => candidate.sha256 === suppliedArtifact.sha256);
    const artifact = existingArtifact ?? clone(suppliedArtifact);
    if (!existingArtifact) snapshot.artifacts.push(artifact);
    const parentIds = effect.inputRevisionIds.length ? effect.inputRevisionIds : (
      snapshot.current.imageRevisionId ? [snapshot.current.imageRevisionId] : []);
    const revision = this.addRevision(snapshot, {
      type: "image",
      parentRevisionIds: parentIds,
      summary: snapshot.phase === "EditPending" ? "Edited image artifact" : "Generated image artifact",
      payload: { artifact: clone(artifact), effectId: effect.id, ...(intent.metadata ? { metadata: clone(intent.metadata) } : {}) },
      artifactIds: [artifact.id],
    });
    snapshot.current.imageRevisionId = revision.id;
    snapshot.phase = "ImageReady";
    delete snapshot.current.reviewRevisionId;
  }

  private saveReview(snapshot: ProjectSnapshot, intent: SaveReviewIntent): void {
    if (snapshot.phase !== "ImageReady") throw error("ORDER_VIOLATION", "A review can only be saved for a ready image.");
    const imageId = intent.sourceImageRevisionId ?? snapshot.current.imageRevisionId;
    const image = projectRevision(snapshot, imageId);
    if (!image || image.type !== "image") throw error("REVISION_NOT_FOUND", "The image revision was not found.");
    const annotation = intent.annotationDocument ?? intent.annotations;
    if (annotation !== undefined && !isRecord(annotation) && !Array.isArray(annotation)) {
      throw error("INPUT_INVALID", "The annotation document must be structured data.");
    }
    const revision = this.addRevision(snapshot, {
      type: "review",
      parentRevisionIds: [image.id],
      summary: intent.summary ?? "Review saved",
      payload: {
        sourceImageRevisionId: image.id,
        ...(annotation !== undefined ? { annotationDocument: clone(annotation) } : {}),
      },
      artifactIds: [],
    });
    snapshot.current.reviewRevisionId = revision.id;
    snapshot.phase = "ReviewDraft";
  }

  private requestImageEdit(snapshot: ProjectSnapshot, intent: StudioIntent): void {
    if (snapshot.phase !== "ReviewDraft" && snapshot.phase !== "ImageReady") {
      throw error("ORDER_VIOLATION", "An image edit can only be requested from a saved review.");
    }
    const candidate = intent as unknown as Record<string, unknown>;
    const sourceId = (typeof candidate.sourceImageRevisionId === "string" ? candidate.sourceImageRevisionId : undefined)
      ?? snapshot.current.imageRevisionId;
    const source = projectRevision(snapshot, sourceId);
    if (!source || source.type !== "image") throw error("REVISION_NOT_FOUND", "The source image revision was not found.");
    const reviewId = typeof candidate.reviewRevisionId === "string" ? candidate.reviewRevisionId : snapshot.current.reviewRevisionId;
    const review = reviewId ? projectRevision(snapshot, reviewId) : undefined;
    if (reviewId && (!review || review.type !== "review")) throw error("REVISION_NOT_FOUND", "The review revision was not found.");
    const effect = this.issueEffect(snapshot, "EditImage", {
      sourceImageRevisionId: source.id,
      reviewRevisionId: review?.id,
      annotationDocument: clone(candidate.annotationDocument ?? (review?.payload.annotationDocument ?? {})),
      changeMask: clone(candidate.changeMask ?? {}),
      preserveMask: clone(candidate.preserveMask ?? {}),
      executionMode: candidate.executionMode === "exact-mask" ? "exact-mask" : "guided-overlay",
      instruction: typeof candidate.instruction === "string" ? candidate.instruction : "",
      sourceArtifactIds: clone(source.artifactIds),
    }, [source.id]);
    snapshot.pendingEffects.push(effect);
    snapshot.effectHistory?.push(effect);
    snapshot.phase = "EditPending";
  }

  private acceptImageRevision(snapshot: ProjectSnapshot, intent: StudioIntent): void {
    if (snapshot.phase !== "ImageReady" && snapshot.phase !== "ReviewDraft") {
      throw error("ORDER_VIOLATION", "Only a ready image can be accepted.");
    }
    const candidate = intent as unknown as Record<string, unknown>;
    const imageId = (typeof candidate.imageRevisionId === "string" ? candidate.imageRevisionId : undefined)
      ?? (typeof candidate.revisionId === "string" ? candidate.revisionId : undefined)
      ?? snapshot.current.imageRevisionId;
    const image = projectRevision(snapshot, imageId);
    if (!image || image.type !== "image") throw error("REVISION_NOT_FOUND", "The image revision was not found.");
    snapshot.acceptedRevisionId = image.id;
    snapshot.branchHeads[snapshot.activeBranch] = image.id;
    snapshot.current.imageRevisionId = image.id;
    snapshot.phase = "Accepted";
  }

  private restoreRevision(snapshot: ProjectSnapshot, intent: RestoreRevisionIntent): void {
    const revisionId = intent.revisionId ?? intent.targetRevisionId;
    const revision = projectRevision(snapshot, revisionId);
    if (!revision) throw error("REVISION_NOT_FOUND", `Revision ${revisionId ?? ""} was not found.`);
    const branch = nonEmptyString(intent.branch) ? intent.branch : snapshot.activeBranch;
    snapshot.activeBranch = branch;
    snapshot.branchHeads[branch] = revision.id;
    snapshot.current = this.currentForRevision(snapshot, revision);
    if (revision.type === "composition") snapshot.phase = "CompositionReady";
    else if (revision.type === "review") snapshot.phase = "ReviewDraft";
    else if (revision.type === "image") snapshot.phase = "ImageReady";
    else snapshot.phase = "CompositionReady";
    snapshot.pendingEffects = [];
  }

  private createBranch(snapshot: ProjectSnapshot, intent: CreateBranchIntent): void {
    const branchName = intent.branch ?? intent.branchName;
    if (!nonEmptyString(branchName) || branchName === "main" || !/^[A-Za-z0-9._-]+$/.test(branchName)) {
      throw error("INPUT_INVALID", "A branch name must be non-empty and safe.");
    }
    if (snapshot.branchHeads[branchName] !== undefined) throw error("INPUT_INVALID", `Branch ${branchName} already exists.`);
    const sourceId = intent.fromRevisionId ?? snapshot.current.imageRevisionId ?? snapshot.current.compositionRevisionId;
    if (!sourceId || !projectRevision(snapshot, sourceId)) throw error("REVISION_NOT_FOUND", "The branch source revision was not found.");
    snapshot.branchHeads[branchName] = sourceId;
    snapshot.activeBranch = branchName;
  }

  private currentForRevision(snapshot: ProjectSnapshot, revision: Revision): ProjectCurrent {
    const current: ProjectCurrent = {};
    if (revision.type === "composition") {
      current.compositionRevisionId = revision.id;
    } else if (revision.type === "image") {
      current.imageRevisionId = revision.id;
      const composition = revision.parentRevisionIds
        .map((id) => projectRevision(snapshot, id))
        .find((candidate) => candidate?.type === "composition");
      if (composition) current.compositionRevisionId = composition.id;
    } else if (revision.type === "review") {
      current.reviewRevisionId = revision.id;
      const image = revision.parentRevisionIds
        .map((id) => projectRevision(snapshot, id))
        .find((candidate) => candidate?.type === "image");
      if (image) {
        current.imageRevisionId = image.id;
        const composition = image.parentRevisionIds
          .map((id) => projectRevision(snapshot, id))
          .find((candidate) => candidate?.type === "composition");
        if (composition) current.compositionRevisionId = composition.id;
      }
    }
    return current;
  }

  private addRevision(snapshot: ProjectSnapshot, input: Omit<Revision, "id" | "createdAt" | "branch">): Revision {
    for (const parent of input.parentRevisionIds) {
      if (!projectRevision(snapshot, parent)) throw error("REVISION_NOT_FOUND", `Parent revision ${parent} was not found.`);
    }
    const revision: Revision = {
      id: this.idFactory(),
      createdAt: nowIso(this.now),
      branch: snapshot.activeBranch,
      ...clone(input),
    };
    snapshot.revisions.push(revision);
    snapshot.branchHeads[snapshot.activeBranch] = revision.id;
    return revision;
  }

  private event(snapshot: ProjectSnapshot, commandId: string | undefined, type: string, payload: Record<string, unknown>): ProjectEvent {
    return {
      id: this.idFactory(),
      projectId: snapshot.id,
      projectVersion: snapshot.projectVersion,
      ...(commandId ? { commandId } : {}),
      type,
      createdAt: nowIso(this.now),
      payload: clone(payload),
    };
  }

  private eventPayload(intent: StudioIntent): Record<string, unknown> {
    const raw = intent as unknown as Record<string, unknown>;
    return clone(raw);
  }

  private async findCommand(commandId: string): Promise<StudioEnvelope | null> {
    const projects = await this.repository.list();
    for (const project of projects) {
      const result = project.commandResults?.[commandId];
      if (result) return clone(result);
    }
    return null;
  }
}

export { StudioKernel as DefaultStudioKernel };

export function createStudioKernel(repository?: ProjectRepository, options?: StudioKernelOptions): StudioKernel {
  return new StudioKernel(repository, options);
}
