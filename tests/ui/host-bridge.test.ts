import { describe, expect, it } from "vitest";
import {
  HttpHostBridge,
  InMemoryHostBridge,
  McpAppsHostBridge,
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
    expect(call?.name).toBe("visual_project_advance");
    const args = call?.arguments as Record<string, unknown>;
    expect(args).toMatchObject({ projectId: "p1", expectedProjectVersion: 5, intent: { type: "select-revision", revisionId: "rev-2" } });
    expect(typeof args.commandId).toBe("string");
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
    expect(compact.type).toBe("save-review");
    if (compact.type === "save-review") expect(compact.document.annotations[0]).not.toHaveProperty("fabricObject");
    const result = await bridge.sendIntent({ type: "save-review", document });
    expect(result.ok).toBe(true);
    expect(calls[0]?.url).toBe("http://127.0.0.1:4781/api/tools");
    expect(calls[0]?.init.headers).toMatchObject({ authorization: "Bearer secret" });
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(body.name).toBe("visual_project_advance");
    expect(body.arguments).toMatchObject({ projectId: "p2", expectedProjectVersion: 1 });
  });
});
