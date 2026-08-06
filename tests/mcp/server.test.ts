import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ArtifactStore } from "../../src/artifacts/index.js";
import { ApplicationContext } from "../../src/server/application.js";
import { createVisualImageStudioServer } from "../../src/server/index.js";
import { MemoryProjectRepositoryAdapter } from "../../src/repository/index.js";
import { RESOURCE_MIME_TYPE, loadUiHtml } from "../../src/server/mcp/resource.js";

function pngBytes(): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  new DataView(bytes.buffer).setUint32(16, 3);
  new DataView(bytes.buffer).setUint32(20, 4);
  return bytes;
}

describe("Jia Huatu v1 MCP adapter", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function fixture() {
    const root = await mkdtemp(join(tmpdir(), "visual-image-mcp-"));
    roots.push(root);
    const context = new ApplicationContext({
      dataDir: root,
      repository: new MemoryProjectRepositoryAdapter(),
      artifactStore: new ArtifactStore(join(root, "artifacts")),
      kernelOptions: { idFactory: (() => { let index = 0; return () => `mcp-${++index}`; })() },
    });
    return createVisualImageStudioServer({ context });
  }

  it("registers the five fixed tools and only binds UI metadata to visual_studio_open", async () => {
    const { server } = await fixture();
    const registered = (server as unknown as {
      _registeredTools: Record<string, { title?: string; description?: string; _meta?: Record<string, unknown> }>;
      _registeredResources: Record<string, { name?: string; metadata?: Record<string, unknown> }>;
    });
    const registeredTools = registered._registeredTools;
    const tools = Object.entries(registeredTools).map(([name, value]) => ({ name, ...value }));
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "visual_artifact_record",
      "visual_project_advance",
      "visual_project_open",
      "visual_project_read",
      "visual_studio_open",
    ]);
    expect(tools.find((tool) => tool.name === "visual_studio_open")?._meta).toMatchObject({ ui: { resourceUri: "ui://visual-image-studio/v1.html" } });
    expect(tools.find((tool) => tool.name === "visual_project_read")?._meta).toBeUndefined();
    expect(tools.find((tool) => tool.name === "visual_project_open")).toMatchObject({
      title: "Open Jia Huatu v1 project",
      description: "Create or resume a Jia Huatu v1 project.",
    });
    expect(tools.find((tool) => tool.name === "visual_project_advance")).toMatchObject({
      title: "Advance Jia Huatu v1 project",
      description: "Apply one validated Jia Huatu v1 intent at an expected project version.",
    });
    expect(tools.find((tool) => tool.name === "visual_project_read")).toMatchObject({
      title: "Read Jia Huatu v1 project",
      description: "Read the current Jia Huatu v1 state and immutable revision history.",
    });
    expect(tools.find((tool) => tool.name === "visual_artifact_record")).toMatchObject({
      title: "Record Jia Huatu v1 image artifact",
      description: "Import an explicit local PNG, JPEG, WebP, or GIF file for the current Jia Huatu v1 image effect.",
    });
    expect(tools.find((tool) => tool.name === "visual_studio_open")).toMatchObject({
      title: "Open Jia Huatu v1",
      description: "Open the Jia Huatu v1 preview or review canvas for a project.",
    });
    expect(registered._registeredResources["ui://visual-image-studio/v1.html"]).toMatchObject({
      name: "Jia Huatu v1 UI",
      metadata: { description: "Interactive Jia Huatu v1 composition preview and review canvas." },
    });
  });

  it("validates and stores a deterministic composition preview before advancing", async () => {
    const { handlers, context } = await fixture();
    const opened = await handlers.visualProjectOpen({ mode: "create", brief: { prompt: "A red umbrella" }, commandId: "open" });
    const openContent = opened.structuredContent as { projectId: string; projectVersion: number; effect: { id: string } };
    const advanced = await handlers.visualProjectAdvance({
      projectId: openContent.projectId,
      expectedProjectVersion: openContent.projectVersion,
      commandId: "complete",
      intent: { type: "CompleteEffect", effectId: openContent.effect.id, composition: { prompt: "A red umbrella", aspectRatio: "3:4", subjects: [] } },
    });
    expect(advanced.isError).not.toBe(true);
    const structured = advanced.structuredContent as { phase: string; compositionPreview: { artifactRef: { mediaType: string; localPath: string } } };
    expect(structured.phase).toBe("CompositionReady");
    expect(structured.compositionPreview.artifactRef.mediaType).toBe("image/svg+xml");
    expect(await context.artifactStore.has(structured.compositionPreview.artifactRef as never)).toBe(true);
  });

  it("returns the UI snapshot identity/document and maps kebab-case composition revision intents", async () => {
    const { handlers } = await fixture();
    const opened = await handlers.visualProjectOpen({ mode: "create", brief: { prompt: "A red umbrella" }, commandId: "open" });
    const first = opened.structuredContent as { projectId: string; projectVersion: number; effect: { id: string } };
    const completed = await handlers.visualProjectAdvance({
      projectId: first.projectId,
      expectedProjectVersion: first.projectVersion,
      commandId: "complete",
      intent: { type: "CompleteEffect", effectId: first.effect.id, composition: { prompt: "A red umbrella", aspectRatio: "3:4", compositionGuidance: "strict", subjects: [] } },
    });
    const completedModel = completed.structuredContent as { projectVersion: number };
    const studio = await handlers.visualStudioOpen({ projectId: first.projectId });
    const snapshot = (studio._meta as { studioSnapshot: Record<string, unknown> }).studioSnapshot;
    expect(snapshot).toMatchObject({
      projectId: first.projectId,
      projectVersion: completedModel.projectVersion,
      composition: { document: { prompt: "A red umbrella", aspectRatio: "3:4", compositionGuidance: "strict" } },
    });
    const composition = (snapshot.composition as Record<string, unknown>).document as Record<string, unknown>;
    expect(composition).not.toHaveProperty("svg");
    composition.markups = [{
      id: "markup-1",
      kind: "arrow",
      points: [{ x: 0.3, y: 0.4 }, { x: 0.5, y: 0.6 }],
      instruction: "把主体移到箭头终点",
    }];

    const revised = await handlers.visualProjectAdvance({
      projectId: first.projectId,
      expectedProjectVersion: completedModel.projectVersion,
      commandId: "revise",
      intent: { type: "revise-composition", instruction: "move the subject left", composition },
    });
    expect(revised.isError).not.toBe(true);
    expect((revised.structuredContent as { phase: string }).phase).toBe("CompositionReady");
    expect(revised._meta).toHaveProperty("studioSnapshot.composition.document.markups.0.instruction", "把主体移到箭头终点");
    const reopened = await handlers.visualStudioOpen({ projectId: first.projectId });
    const reopenedSnapshot = (reopened._meta as { studioSnapshot: Record<string, unknown> }).studioSnapshot;
    expect(reopenedSnapshot).toHaveProperty("composition.document.markups.0.instruction", "把主体移到箭头终点");
  });

  it("maps invalid composition input to a structured MCP error", async () => {
    const { handlers } = await fixture();
    const opened = await handlers.visualProjectOpen({ mode: "create", brief: { prompt: "A red umbrella" }, commandId: "open" });
    const openContent = opened.structuredContent as { projectId: string; projectVersion: number; effect: { id: string } };
    const result = await handlers.visualProjectAdvance({
      projectId: openContent.projectId,
      expectedProjectVersion: openContent.projectVersion,
      commandId: "invalid",
      intent: { type: "CompleteEffect", effectId: openContent.effect.id, composition: { aspectRatio: "not-a-ratio" } },
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: "EFFECT_OUTPUT_INVALID", statePreserved: true } });
  });

  it("sniffs a local image, verifies the effect, and records the artifact", async () => {
    const { handlers } = await fixture();
    const opened = await handlers.visualProjectOpen({ mode: "create", brief: { prompt: "A red umbrella" }, commandId: "open" });
    const first = opened.structuredContent as { projectId: string; projectVersion: number; effect: { id: string } };
    const completed = await handlers.visualProjectAdvance({
      projectId: first.projectId,
      expectedProjectVersion: first.projectVersion,
      commandId: "complete",
      intent: { type: "CompleteEffect", effectId: first.effect.id, composition: { prompt: "A red umbrella", subjects: [] } },
    });
    const composition = completed.structuredContent as { projectVersion: number; current: { compositionRevisionId?: string }; projectId: string };
    const approved = await handlers.visualProjectAdvance({
      projectId: first.projectId,
      expectedProjectVersion: composition.projectVersion,
      commandId: "approve",
      intent: { type: "ApproveComposition" },
    });
    const generation = approved.structuredContent as { projectVersion: number; effect: { id: string } };
    const imagePath = join(roots[0]!, "generated.png");
    await writeFile(imagePath, pngBytes());
    const recorded = await handlers.visualArtifactRecord({
      projectId: first.projectId,
      expectedProjectVersion: generation.projectVersion,
      commandId: "record",
      effectId: generation.effect.id,
      filePath: imagePath,
    });
    expect(recorded.isError).not.toBe(true);
    expect(recorded.structuredContent).toMatchObject({ artifact: { mediaType: "image/png", width: 3, height: 4 }, phase: "ImageReady" });
  });

  it("serves the MCP Apps MIME type and an understandable Jia Huatu v1 fallback", async () => {
    const html = await loadUiHtml({ html: "<html><body>injected</body></html>" });
    expect(html).toContain("injected");
    const root = await mkdtemp(join(tmpdir(), "jia-huatu-ui-"));
    roots.push(root);
    const fallback = await loadUiHtml({ rootDir: root });
    expect(fallback).toContain("<title>Jia Huatu v1</title>");
    expect(fallback).toContain("<h1>Jia Huatu v1</h1>");
    expect(RESOURCE_MIME_TYPE).toBe("text/html;profile=mcp-app");
  });
});
