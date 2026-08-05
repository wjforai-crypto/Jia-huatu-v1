import type { ArtifactRef } from "../../repository/types.js";

export type { ArtifactRef } from "../../repository/types.js";

/** The persisted workflow phases in Architecture v1. */
export type StudioPhase =
  | "BriefDraft"
  | "PlanningComposition"
  | "CompositionReady"
  | "CompositionApproved"
  | "GenerationPending"
  | "ImageReady"
  | "ReviewDraft"
  | "EditPending"
  | "Accepted";

/** The only continuation values exposed to a Skill or surface adapter. */
export type NextStep =
  | "WaitForUser"
  | "OpenStudioView"
  | "PlanComposition"
  | "GenerateImage"
  | "EditImage"
  | "Completed";

export interface VisualBrief {
  prompt: string;
  audience?: string;
  useCase?: string;
  aspectRatio?: string;
  outputUse?: string;
  references?: ArtifactRef[];
  narrative?: string;
  emotionalGoal?: string;
  hardConstraints?: string[];
  negativeConstraints?: string[];
  title?: string;
  [key: string]: unknown;
}

export interface StudioWarning {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface StudioError {
  code: string;
  userMessage: string;
  retryable: boolean;
  statePreserved: boolean;
  recoveryAction?: string;
  details?: Record<string, unknown>;
}

export type RevisionType = "composition" | "generation" | "edit-request" | "image" | "review";

export interface Revision {
  id: string;
  createdAt: string;
  type: RevisionType;
  parentRevisionIds: string[];
  branch: string;
  summary: string;
  payload: Record<string, unknown>;
  artifactIds: string[];
}

export type EffectKind = "PlanComposition" | "GenerateImage" | "EditImage";

/** An effect is an immutable request handed to the host for the second phase. */
export interface StudioEffect {
  id: string;
  effectId?: string;
  kind: EffectKind;
  type?: EffectKind;
  projectId: string;
  projectVersion: number;
  createdAt: string;
  expiresAt: string;
  inputRevisionIds: string[];
  payload: Record<string, unknown>;
}

export interface ProjectCurrent {
  compositionRevisionId?: string;
  imageRevisionId?: string;
  reviewRevisionId?: string;
}

export interface BranchHeads {
  [branch: string]: string | undefined;
}

export interface StudioEnvelope {
  projectId: string;
  projectVersion: number;
  phase: StudioPhase;
  current: ProjectCurrent;
  artifacts: ArtifactRef[];
  next: NextStep;
  warnings: StudioWarning[];
  /** Present when the next step requires a host/model completion. */
  effect?: StudioEffect;
  /** The active branch is useful to surfaces, while remaining optional in the v1 wire shape. */
  branch?: string;
  /** A snapshot of branch heads makes restore/branch actions observable. */
  branchHeads?: BranchHeads;
}

export interface StudioReadModel extends StudioEnvelope {
  brief: VisualBrief;
  revisions: Revision[];
  effects: StudioEffect[];
  acceptedRevisionId?: string;
}

export interface OpenCreateRequest {
  mode: "create";
  brief: VisualBrief;
  commandId: string;
}

export interface OpenResumeRequest {
  mode: "resume";
  projectId: string;
  atRevisionId?: string;
}

export type OpenRequest = OpenCreateRequest | OpenResumeRequest;

export interface AdvanceRequest {
  projectId: string;
  expectedProjectVersion: number;
  commandId: string;
  intent: StudioIntent;
}

export interface ReadRequest {
  projectId: string;
  atRevisionId?: string;
}

export interface CompleteEffectIntent {
  type: "CompleteEffect";
  kind?: "CompleteEffect";
  effectId: string;
  /** Structured model output. Composition output is normally under composition. */
  output?: Record<string, unknown>;
  composition?: Record<string, unknown>;
  result?: Record<string, unknown>;
  compositionDocument?: Record<string, unknown>;
  effect?: Record<string, unknown>;
  /** Optional explicit status for host failures; failures never advance state. */
  status?: "success" | "failed";
  error?: string;
}

export interface ReviseCompositionIntent {
  type: "ReviseComposition";
  kind?: "ReviseComposition";
  composition?: Record<string, unknown>;
  output?: Record<string, unknown>;
  summary?: string;
}

export interface ApproveCompositionIntent {
  type: "ApproveComposition";
  kind?: "ApproveComposition";
  compositionRevisionId?: string;
}

export interface RecordImageArtifactIntent {
  type: "RecordImageArtifact";
  kind?: "RecordImageArtifact";
  effectId?: string;
  artifact?: ArtifactRef;
  artifactRef?: ArtifactRef;
  /** Host adapters may provide extra metadata without changing the contract. */
  metadata?: Record<string, unknown>;
}

export interface SaveReviewIntent {
  type: "SaveReview";
  kind?: "SaveReview";
  annotationDocument?: Record<string, unknown>;
  annotations?: Record<string, unknown> | Record<string, unknown>[];
  sourceImageRevisionId?: string;
  summary?: string;
}

export interface RequestImageEditIntent {
  type: "RequestImageEdit";
  kind?: "RequestImageEdit";
  sourceImageRevisionId?: string;
  reviewRevisionId?: string;
  annotationDocument?: Record<string, unknown>;
  changeMask?: Record<string, unknown>;
  preserveMask?: Record<string, unknown>;
  executionMode?: "guided-overlay" | "exact-mask";
  instruction?: string;
}

export interface AcceptImageRevisionIntent {
  type: "AcceptImageRevision";
  kind?: "AcceptImageRevision";
  imageRevisionId?: string;
  revisionId?: string;
}

export interface RestoreRevisionIntent {
  type: "RestoreRevision";
  kind?: "RestoreRevision";
  revisionId?: string;
  targetRevisionId?: string;
  branch?: string;
}

export interface CreateBranchIntent {
  type: "CreateBranch";
  kind?: "CreateBranch";
  branch?: string;
  branchName?: string;
  fromRevisionId?: string;
}

export type StudioIntent =
  | CompleteEffectIntent
  | ReviseCompositionIntent
  | ApproveCompositionIntent
  | RecordImageArtifactIntent
  | SaveReviewIntent
  | RequestImageEditIntent
  | AcceptImageRevisionIntent
  | RestoreRevisionIntent
  | CreateBranchIntent
  /** Runtime adapters may use kind instead of type; the kernel normalizes both. */
  | ({ kind: string; type?: string } & Record<string, unknown>);

export interface ProjectSnapshot {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  updatedAt: string;
  projectVersion: number;
  brief: VisualBrief;
  phase: StudioPhase;
  current: ProjectCurrent;
  activeBranch: string;
  branchHeads: BranchHeads;
  revisions: Revision[];
  artifacts: ArtifactRef[];
  pendingEffects: StudioEffect[];
  /** All issued effects, retained for audit/recovery; older snapshots may omit it. */
  effectHistory?: StudioEffect[];
  acceptedRevisionId?: string;
  /** commandId -> serialized envelope; this is the durable idempotency ledger. */
  commandResults: Record<string, StudioEnvelope>;
}

export interface ProjectEvent {
  id: string;
  projectId: string;
  projectVersion: number;
  commandId?: string;
  type: string;
  createdAt: string;
  payload: Record<string, unknown>;
}

export interface ProjectRepository {
  create(snapshot: ProjectSnapshot, event?: ProjectEvent): Promise<ProjectSnapshot>;
  get(projectId: string): Promise<ProjectSnapshot | null>;
  save(snapshot: ProjectSnapshot, event?: ProjectEvent): Promise<ProjectSnapshot>;
  appendEvent(projectId: string, event: ProjectEvent): Promise<void>;
  list(): Promise<ProjectSnapshot[]>;
}

export interface StudioKernelOptions {
  effectTtlMs?: number;
  now?: () => Date;
  clock?: () => Date;
  idFactory?: () => string;
}

export type Effect = StudioEffect;
export type PlanCompositionEffect = StudioEffect & { kind: "PlanComposition" };
export type GenerateImageEffect = StudioEffect & { kind: "GenerateImage" };
export type EditImageEffect = StudioEffect & { kind: "EditImage" };
