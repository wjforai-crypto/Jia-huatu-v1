/**
 * Shared, presentation-only contracts for the Studio UI.
 *
 * The UI deliberately does not import or mutate StudioKernel state.  The
 * bridge receives small intents and the host remains the owner of projects,
 * artifacts and revision decisions.
 */

export type AspectRatio = "1:1" | "3:4" | "4:5" | "16:9" | "9:16";

export type StudioTool =
  | "select"
  | "rect"
  | "ellipse"
  | "lasso"
  | "brush"
  | "arrow"
  | "text";

export type AnnotationMode = "modify" | "preserve" | "comment" | "crop" | "outpaint";

export type AnnotationKind = StudioTool | "crop" | "outpaint";

/**
 * The UI only needs the declarative CompositionDocument shape while editing.
 * Keep this as a type-only import so the browser bundle does not pull in the
 * server-side renderer or its hashing dependency.
 */
import type { CompositionDocument } from "../composition/index.js";

export interface Point {
  x: number;
  y: number;
}

export interface PixelBounds {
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

export interface ImageSource {
  /** URL or data URL used by the view. It is never copied into an annotation document. */
  src: string;
  width: number;
  height: number;
  /** Revision and content identity are supplied by the host. */
  revisionId?: string;
  sha256?: string;
  mediaType?: string;
  label?: string;
}

export interface AnnotationRecord {
  id: string;
  kind: AnnotationKind;
  mode: AnnotationMode;
  instruction: string;
  bounds: PixelBounds;
  normalizedBounds: NormalizedBounds;
  points?: Point[];
  normalizedPoints?: Point[];
  /** Fabric JSON is retained as a presentation hint, never as domain state. */
  fabricObject?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Serialized review truth.  It contains source identity and geometry only;
 * the original image bytes and derived mask/overlay artifacts remain separate.
 */
export interface AnnotationDocument {
  schemaVersion: "1.0";
  sourceImage: {
    revisionId: string;
    sha256?: string;
    mediaType?: string;
    width: number;
    height: number;
  };
  annotations: AnnotationRecord[];
  globalInstruction: string;
  createdAt: string;
  updatedAt: string;
}

export interface CompositionPreviewInput {
  svg: string;
  title?: string;
  directorNotes?: string[];
  artifactTrust?: "trusted" | "sanitized";
  rendererVersion?: string;
  aspectRatio?: AspectRatio | string;
  /** Canonical document used by the optional in-place geometry editor. */
  document?: CompositionDocument;
  /** Revision identity lets the host correlate a geometry save. */
  revisionId?: string;
}

export interface RevisionThumbnail {
  id: string;
  label: string;
  src: string;
  /** Optional metadata useful for accessible labels and host diagnostics. */
  createdAt?: string;
  width?: number;
  height?: number;
  status?: "current" | "accepted" | "draft" | "failed";
}

export interface StudioUiSnapshot {
  projectId?: string;
  /** Version used for optimistic `visual_project_advance` calls. */
  projectVersion?: number;
  projectTitle?: string;
  phase?: string;
  composition?: CompositionPreviewInput;
  image?: ImageSource;
  revisions?: RevisionThumbnail[];
  review?: AnnotationDocument;
}

export type StudioUiIntent =
  | { type: "approve-composition" }
  /**
   * Text-only revision remains supported.  When `document` is present the
   * intent carries the complete edited CompositionDocument as the source of
   * truth; the host can validate it and create a new composition revision.
   */
  | { type: "revise-composition"; instruction?: string; document?: CompositionDocument }
  | { type: "save-review"; document: AnnotationDocument }
  | { type: "request-image-edit"; document: AnnotationDocument }
  | { type: "select-revision"; revisionId: string }
  | { type: "restore-revision"; revisionId: string };

export interface HostBridgeResult {
  ok: boolean;
  message?: string;
  snapshot?: StudioUiSnapshot;
  error?: {
    code: string;
    userMessage: string;
    retryable?: boolean;
  };
}

export type HostBridgeListener = (snapshot: StudioUiSnapshot) => void;

/**
 * Host adapter consumed by MCP Apps and Local Web.  The UI calls only this
 * interface; it never invokes image_gen or writes project files itself.
 */
export interface HostBridge {
  read(): Promise<StudioUiSnapshot>;
  sendIntent(intent: StudioUiIntent): Promise<HostBridgeResult>;
  subscribe(listener: HostBridgeListener): () => void;
  notify?(message: string): void;
}

export interface ReviewCanvasOptions {
  mount: HTMLElement;
  bridge?: HostBridge;
  image?: ImageSource;
  initialDocument?: AnnotationDocument;
  revisions?: RevisionThumbnail[];
  onDocumentChange?: (document: AnnotationDocument) => void;
}

export interface CompositionPreviewOptions {
  mount: HTMLElement;
  input: CompositionPreviewInput;
  bridge?: HostBridge;
  onApprove?: () => void;
  onRevise?: (instruction: string) => void;
  onDocumentChange?: (document: CompositionDocument) => void;
}

export interface StudioUiOptions {
  mount: HTMLElement;
  bridge: HostBridge;
  snapshot?: StudioUiSnapshot;
}
