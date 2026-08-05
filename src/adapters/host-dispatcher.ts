/**
 * Host seams used by the Local Web and Headless surfaces.
 *
 * These contracts deliberately contain no MCP types.  An application host can
 * map the five public visual tools to its kernel (or to another transport)
 * without making the browser adapter aware of the transport details.
 */

/** The only tool names that the Local Web surface is allowed to forward. */
export const VISUAL_TOOL_NAMES = [
  "visual_project_open",
  "visual_project_advance",
  "visual_project_read",
  "visual_studio_open",
  "visual_artifact_record",
] as const;

export type VisualToolName = (typeof VISUAL_TOOL_NAMES)[number];

export interface HostDispatchRequest {
  name: VisualToolName;
  arguments?: Record<string, unknown>;
}

/** Application-owned dispatcher.  The HTTP surface only supplies this shape. */
export interface HostDispatcher {
  dispatch(request: HostDispatchRequest): Promise<unknown>;
}

/** A resolver result contains bytes, never a caller-supplied filesystem path. */
export interface ArtifactPayload {
  body: Uint8Array;
  mediaType: string;
  /** Optional explicit size; the adapter verifies it against body.byteLength. */
  byteLength?: number;
  etag?: string;
}

/** Application-owned artifact lookup used by GET /api/artifacts/:id. */
export interface ArtifactResolver {
  resolve(id: string): Promise<ArtifactPayload | null | undefined>;
}

export function isVisualToolName(value: unknown): value is VisualToolName {
  return typeof value === "string" && (VISUAL_TOOL_NAMES as readonly string[]).includes(value);
}
