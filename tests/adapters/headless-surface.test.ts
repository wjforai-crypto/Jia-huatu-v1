import { describe, expect, it } from "vitest";
import { createCompositionDocument } from "../../src/composition/index.js";
import { HeadlessSurfaceAdapter } from "../../src/adapters/headless-surface.js";
import type { StudioReadModel } from "../../src/studio-kernel/interface/types.js";

function model(): StudioReadModel {
  const composition = createCompositionDocument({ prompt: "A quiet editorial still life", title: "Test composition" });
  return {
    projectId: "project-1",
    projectVersion: 2,
    phase: "CompositionReady",
    current: { compositionRevisionId: "revision-1" },
    artifacts: [{
      id: "artifact-svg",
      sha256: "a".repeat(64),
      mediaType: "image/svg+xml",
      byteLength: 12,
      localPath: "C:/visual-image-studio-data/artifacts/a.svg",
    }],
    next: "WaitForUser",
    warnings: [],
    brief: { prompt: "A quiet editorial still life" },
    revisions: [{
      id: "revision-1",
      createdAt: new Date(0).toISOString(),
      type: "composition",
      parentRevisionIds: [],
      branch: "main",
      summary: "ready",
      payload: { composition },
      artifactIds: [],
    }],
    effects: [],
  };
}

describe("HeadlessSurfaceAdapter", () => {
  it("exports JSON, deterministic SVG, artifact paths, and a legal next step", () => {
    const output = new HeadlessSurfaceAdapter().render(model());
    expect(output.next).toBe("WaitForUser");
    expect(output.svg).toContain("<svg");
    expect(output.artifactPaths).toEqual(["C:/visual-image-studio-data/artifacts/a.svg"]);
    expect(output.json.projectId).toBe("project-1");
    expect(JSON.parse(output.jsonText).schema).toBe("visual-image-studio.headless");
  });

  it("does not mutate the read model", () => {
    const input = model();
    const output = new HeadlessSurfaceAdapter().render(input);
    output.readModel.brief.prompt = "changed";
    expect(input.brief.prompt).toBe("A quiet editorial still life");
  });
});
