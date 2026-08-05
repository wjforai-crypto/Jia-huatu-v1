import type { ArtifactRef } from "../artifacts/index.js";
import type { ArtifactResolver, HostDispatcher, HostDispatchRequest } from "../adapters/host-dispatcher.js";
import type { ApplicationContextValue } from "./application.js";
import type { VisualToolHandlers } from "./mcp/tools.js";

/** Map the transport-neutral five-tool seam to the application handlers. */
export function createApplicationHostDispatcher(handlers: VisualToolHandlers): HostDispatcher {
  return {
    async dispatch(request: HostDispatchRequest): Promise<unknown> {
      const args = request.arguments ?? {};
      switch (request.name) {
        case "visual_project_open": return handlers.visualProjectOpen(args);
        case "visual_project_advance": return handlers.visualProjectAdvance(args);
        case "visual_project_read": return handlers.visualProjectRead(args);
        case "visual_studio_open": return handlers.visualStudioOpen(args);
        case "visual_artifact_record": return handlers.visualArtifactRecord(args);
      }
    },
  };
}

/** Resolve only artifact ids already referenced by durable project snapshots. */
export function createApplicationArtifactResolver(context: ApplicationContextValue): ArtifactResolver {
  return {
    async resolve(id: string) {
      const projects = await context.repository.list();
      let artifact: ArtifactRef | undefined;
      for (const project of projects) {
        artifact = project.artifacts.find((candidate) => candidate.id === id);
        if (artifact) break;
      }
      if (!artifact) return null;
      const body = await context.artifactStore.read(artifact);
      return {
        body,
        mediaType: artifact.mediaType,
        byteLength: artifact.byteLength,
        etag: `"${artifact.sha256}"`,
      };
    },
  };
}
