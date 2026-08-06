import { describe, expect, it } from "vitest";
import {
  HttpHostBridge,
  InMemoryHostBridge,
  McpAppsHostBridge,
  buildAdvanceArguments,
  compactIntent,
} from "../../src/ui/host-bridge.js";
import type { StudioUiSnapshot } from "../../src/ui/types.js";
import type { McpAppsClient } from "../../src/ui/host-bridge.js";

describe("InMemoryHostBridge", () => {
  it("records intents and notifies subscribers with cloned snapshots", async () => {
    const bridge = new InMemoryHostBridge({ projectId: "p1", phase: "ReviewDraft" });
    const received: string[] = [];
    const unsubscribe = bridge.subscribe((snapshot) => received.push(snapshot.phase ?? ""));
    const result = await bridge.sendIntent({ type: "approve-composition" });
    expect(result.ok).toBe(true);
    expect(bridge.getIntents()).toEqual([{ type: "approve-composition" }]);
    bridge.setSnapshot({ projectId: "p1", phase: "CompositionApproved" });
    expect(received).toEqual(["CompositionApproved"]);
    unsubscribe();
    bridge.setSnapshot({ projectId: "p1", phase: "GenerationPending" });
    expect(received).toEqual(["CompositionApproved"]);
  });

  it("uses the official MCP Apps client for tool calls and handles tool-result snapshots", async () => {
    const calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
    const app: McpAppsClient = {
      connect: async () => undefined,
      close: async () => undefined,
      callServerTool: async (params) => {
        calls.push(params);
        return {
          content: [],
          structuredContent: { snapshot: { projectId: "p1", projectVersion: 4, phase: "ReviewDraft" } },
        };
      },
      requestDisplayMode: async ({ mode }) => ({ mode }),
      sendMessage: async () => ({}),
    };
    const bridge = new McpAppsHostBridge({ app, snapshot: { projectId: "p1" } });
    const snapshot = await bridge.read();
    expect(snapshot).toEqual({ projectId: "p1", projectVersion: 4, phase: "ReviewDraft" });
    expect(calls[0]).toEqual({ name: "visual_project_read", arguments: { projectId: "p1" } });

    const received: StudioUiSnapshot[] = [];
    bridge.subscribe((next) => received.push(next));
    app.ontoolresult?.({
      content: [],
      _meta: { studioSnapshot: { projectId: "p1", projectVersion: 5, phase: "ImageReady" } },
    });
    expect(received[0]?.phase).toBe("ImageReady");

    const result = await bridge.sendIntent({ type: "select-revision", revisionId: "rev-2" });
    expect(result.ok).toBe(true);
    const call = calls[1];
    expect(call?.name).toBe("visual_project_read");
    const args = call?.arguments as Record<string, unknown>;
    expect(args).toEqual({ projectId: "p1", atRevisionId: "rev-2" });
    bridge.dispose();
  });

  it("maps HTTP calls to /api/tools with a Bearer header and compact intent", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true, snapshot: { projectId: "p2", projectVersion: 2, phase: "ReviewDraft" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const bridge = new HttpHostBridge({ baseUrl: "http://127.0.0.1:4781/anything", token: "secret", fetch: fakeFetch, snapshot: { projectId: "p2", projectVersion: 1 } });
    const document = {
      schemaVersion: "1.0" as const,
      sourceImage: { revisionId: "img-1", width: 10, height: 10 },
      annotations: [{ id: "a", kind: "rect" as const, mode: "modify" as const, instruction: "x", bounds: { left: 0, top: 0, width: 1, height: 1 }, normalizedBounds: { x: 0, y: 0, width: .1, height: .1 }, fabricObject: { path: ["large-presentation-data"] } }],
      globalInstruction: "",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const compact = compactIntent({ type: "save-review", document });
    expect(compact.type).toBe("SaveReview");
    expect(compact).toHaveProperty("annotationDocument.annotations[0]");
    expect(compact).not.toHaveProperty("annotationDocument.annotations[0].fabricObject");
    const result = await bridge.sendIntent({ type: "save-review", document });
    expect(result.ok).toBe(true);
    expect(calls[0]?.url).toBe("http://127.0.0.1:4781/api/tools");
    expect(calls[0]?.init.headers).toMatchObject({ authorization: "Bearer secret" });
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(body.name).toBe("visual_project_advance");
    expect(body.arguments).toMatchObject({ projectId: "p2", expectedProjectVersion: 1 });

    const selected = await bridge.sendIntent({ type: "select-revision", revisionId: "rev-3" });
    expect(selected.ok).toBe(true);
    const readBody = JSON.parse(String(calls[1]?.init.body)) as Record<string, unknown>;
    expect(readBody).toEqual({ name: "visual_project_read", arguments: { projectId: "p2", atRevisionId: "rev-3" } });
  });

  it("does not replace a complete composition snapshot with a bare advance envelope", async () => {
    const completeSnapshot: StudioUiSnapshot = {
      projectId: "p2",
      projectVersion: 1,
      projectTitle: "水箱很稳，只是滴得慢",
      phase: "CompositionReady",
      composition: { svg: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>", title: "水箱很稳，只是滴得慢" },
    };
    const fakeFetch = (async () => new Response(JSON.stringify({
      content: [{ type: "text", text: "advanced" }],
      structuredContent: { projectId: "p2", projectVersion: 2, phase: "CompositionReady" },
    }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    const bridge = new HttpHostBridge({
      baseUrl: "http://127.0.0.1:4781",
      token: "secret",
      fetch: fakeFetch,
      snapshot: completeSnapshot,
    });
    const received: StudioUiSnapshot[] = [];
    bridge.subscribe((snapshot) => received.push(snapshot));

    await bridge.sendIntent({ type: "revise-composition", instruction: "向左微调" });

    expect(received.at(-1)?.composition).toEqual(completeSnapshot.composition);
    expect(received.at(-1)?.projectTitle).toBe("水箱很稳，只是滴得慢");
  });

  it("maps every UI intent to a PascalCase kernel intent and keeps composition requests compact", () => {
    const composition = {
      schema: "visual-image-studio.composition",
      schemaVersion: 1,
      rendererVersion: "svg-composition-v1",
      prompt: "A red umbrella",
      aspectRatio: "3:4",
      compositionGuidance: "strict",
      svg: "<svg>must not cross the bridge</svg>",
      image: "data:image/png;base64,AAAA",
      markups: [{
        id: "markup-1",
        kind: "rect",
        points: [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.5 }],
        instruction: "放大这个区域",
      }],
    };
    const document = {
      schemaVersion: "1.0" as const,
      sourceImage: { revisionId: "img-1", width: 10, height: 10 },
      annotations: [],
      globalInstruction: "",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const snapshot = { projectId: "p1", projectVersion: 7 };
    const cases = [
      [{ type: "approve-composition" }, "ApproveComposition"],
      [{ type: "revise-composition", instruction: "move left", composition }, "ReviseComposition"],
      [{ type: "save-review", document }, "SaveReview"],
      [{ type: "request-image-edit", document }, "RequestImageEdit"],
      [{ type: "restore-revision", revisionId: "rev-1" }, "RestoreRevision"],
    ] as const;

    for (const [input, expectedType] of cases) {
      const args = buildAdvanceArguments(input as never, snapshot);
      expect((args.intent as Record<string, unknown>).type).toBe(expectedType);
      expect(JSON.stringify(args.intent)).not.toContain("<svg>");
      expect(JSON.stringify(args.intent)).not.toContain("data:image/png");
    }
    expect(buildAdvanceArguments({ type: "revise-composition", instruction: "move left", composition } as never, snapshot).intent)
      .toMatchObject({
        type: "ReviseComposition",
        summary: "move left",
        composition: {
          prompt: "A red umbrella",
          compositionGuidance: "strict",
          markups: [{ id: "markup-1", kind: "rect", instruction: "放大这个区域" }],
        },
      });
  });
});
