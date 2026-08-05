import {
  assertValidCompositionDocument,
  renderComposition,
  type CompositionDocument,
} from "../composition/index.js";
import type {
  ArtifactRef,
  NextStep,
  Revision,
  StudioPhase,
  StudioReadModel,
} from "../studio-kernel/interface/types.js";

export interface HeadlessSurfaceOptions {
  /** Render the current composition when one is available (default: true). */
  includeSvg?: boolean;
}

/** A JSON-safe package consumable by scripts and non-browser hosts. */
export interface HeadlessSurfaceOutput {
  schema: "visual-image-studio.headless";
  schemaVersion: 1;
  projectId: string;
  projectVersion: number;
  phase: StudioPhase;
  /** Always one of the six values in the StudioKernel contract. */
  next: NextStep;
  json: HeadlessJson;
  /** String form is useful to stdout/file callers; `json` stays structured. */
  jsonText: string;
  /** The deterministic composition preview, when the read model contains one. */
  svg?: string;
  artifacts: ArtifactRef[];
  artifactPaths: string[];
  /** The cloned model is included so consumers need not reconstruct it. */
  readModel: StudioReadModel;
}

export interface HeadlessJson {
  schema: "visual-image-studio.headless";
  schemaVersion: 1;
  projectId: string;
  projectVersion: number;
  phase: StudioPhase;
  next: NextStep;
  artifacts: ArtifactRef[];
  artifactPaths: string[];
  readModel: StudioReadModel;
  /** Included when a preview was rendered. */
  svg?: string;
}

const VALID_NEXT_STEPS: readonly NextStep[] = [
  "WaitForUser",
  "OpenStudioView",
  "PlanComposition",
  "GenerateImage",
  "EditImage",
  "Completed",
];

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function legalNextStep(model: StudioReadModel): NextStep {
  if (VALID_NEXT_STEPS.includes(model.next)) return model.next;
  switch (model.phase) {
    case "BriefDraft":
    case "PlanningComposition": return "PlanComposition";
    case "GenerationPending": return "GenerateImage";
    case "EditPending": return "EditImage";
    case "Accepted": return "Completed";
    default: return "WaitForUser";
  }
}

function revisionComposition(model: StudioReadModel): CompositionDocument | undefined {
  const id = model.current.compositionRevisionId;
  const revision = id ? model.revisions.find((candidate) => candidate.id === id) : undefined;
  const candidates: unknown[] = [];
  if (revision) {
    candidates.push(revision.payload.composition);
    candidates.push(revision.payload.compositionDocument);
    candidates.push(revision.payload.output);
    candidates.push(revision.payload);
  }
  // A few hosts expose the document in a generated effect instead of the
  // revision payload.  This remains read-only and is only a fallback.
  for (const effect of model.effects) {
    candidates.push(effect.payload.composition);
    candidates.push(effect.payload.compositionDocument);
  }
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    try {
      assertValidCompositionDocument(candidate);
      return clone(candidate);
    } catch {
      // This candidate is not a CompositionDocument; continue to the next.
    }
  }
  return undefined;
}

function artifactPaths(artifacts: readonly ArtifactRef[]): string[] {
  return [...new Set(artifacts
    .map((artifact) => artifact.localPath)
    .filter((path): path is string => typeof path === "string" && path.length > 0))];
}

/**
 * Converts a StudioKernel read model without owning or changing project state.
 * The adapter intentionally returns paths/references rather than embedding
 * image bytes in JSON.
 */
export class HeadlessSurfaceAdapter {
  readonly options: Readonly<HeadlessSurfaceOptions>;

  constructor(options: HeadlessSurfaceOptions = {}) {
    this.options = { includeSvg: options.includeSvg ?? true };
  }

  adapt(model: StudioReadModel): HeadlessSurfaceOutput {
    return this.render(model);
  }

  render(model: StudioReadModel): HeadlessSurfaceOutput {
    const readModel = clone(model);
    const next = legalNextStep(readModel);
    const artifacts = readModel.artifacts.map((artifact) => clone(artifact));
    const paths = artifactPaths(artifacts);
    let svg: string | undefined;
    if (this.options.includeSvg !== false) {
      const composition = revisionComposition(readModel);
      if (composition) svg = renderComposition(composition).svg;
    }
    const json: HeadlessJson = {
      schema: "visual-image-studio.headless",
      schemaVersion: 1,
      projectId: readModel.projectId,
      projectVersion: readModel.projectVersion,
      phase: readModel.phase,
      next,
      artifacts,
      artifactPaths: paths,
      readModel,
      ...(svg !== undefined ? { svg } : {}),
    };
    const jsonText = JSON.stringify(json);
    return {
      schema: "visual-image-studio.headless",
      schemaVersion: 1,
      projectId: readModel.projectId,
      projectVersion: readModel.projectVersion,
      phase: readModel.phase,
      next,
      json,
      jsonText,
      ...(svg !== undefined ? { svg } : {}),
      artifacts,
      artifactPaths: paths,
      readModel,
    };
  }

  /** Alias for callers that use the surface as a serializer. */
  toExchange(model: StudioReadModel): HeadlessSurfaceOutput {
    return this.render(model);
  }

  /** JSON-safe object only, without the convenience output envelope. */
  toJSON(model: StudioReadModel): HeadlessJson {
    return this.render(model).json;
  }

  /** Stable text representation for files/stdio. */
  toJSONText(model: StudioReadModel): string {
    return this.render(model).jsonText;
  }
}

export function createHeadlessSurfaceAdapter(options: HeadlessSurfaceOptions = {}): HeadlessSurfaceAdapter {
  return new HeadlessSurfaceAdapter(options);
}

/** Kept as a short alias for hosts that name adapters by their surface. */
export { HeadlessSurfaceAdapter as HeadlessAdapter };
