import { afterEach, describe, expect, it } from "vitest";
import { LocalWebHttpServer } from "../../src/server/http/server.js";
import type { HostDispatchRequest } from "../../src/adapters/host-dispatcher.js";

const servers: LocalWebHttpServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

async function makeServer(): Promise<{ server: LocalWebHttpServer; origin: string }> {
  const calls: HostDispatchRequest[] = [];
  const server = new LocalWebHttpServer({
    dispatcher: {
      dispatch: async (request) => {
        calls.push(request);
        return { dispatched: request.name };
      },
    },
    artifactResolver: {
      resolve: async (id) => id === "artifact-1" ? {
        body: new TextEncoder().encode("svg-bytes"),
        mediaType: "image/svg+xml",
      } : null,
    },
    uiBundle: "window.__studio = true;",
    tokenTtlMs: 30_000,
  });
  servers.push(server);
  const address = await server.start();
  return { server, origin: `http://${address.host}:${address.port}` };
}

describe("LocalWebHttpServer", () => {
  it("is loopback-only and protects routes with its short-lived token", async () => {
    const { server, origin } = await makeServer();
    const health = await fetch(`${origin}/health`);
    expect(health.status).toBe(200);
    const missing = await fetch(`${origin}/`);
    expect(missing.status).toBe(401);
    const wrong = await fetch(`${origin}/`, { headers: { authorization: "Bearer wrong-token" } });
    expect(wrong.status).toBe(401);
    const root = await fetch(`${origin}/`, { headers: { authorization: `Bearer ${server.token}` } });
    expect(root.status).toBe(200);
    expect(root.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    expect(root.headers.get("content-security-policy")).not.toContain("unsafe-eval");
    expect(await root.text()).toContain("window.__studio = true");
  });

  it("maps only fixed tools and resolves artifacts by id", async () => {
    const { server, origin } = await makeServer();
    const headers = { authorization: `Bearer ${server.token}`, "content-type": "application/json" };
    const accepted = await fetch(`${origin}/api/tools`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "visual_project_read", arguments: { projectId: "p1" } }),
    });
    expect(accepted.status).toBe(200);
    expect((await accepted.json() as { result: { dispatched: string } }).result.dispatched).toBe("visual_project_read");
    const unknown = await fetch(`${origin}/api/tools`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "fs_read", arguments: { path: "secret" } }),
    });
    expect(unknown.status).toBe(400);
    const artifact = await fetch(`${origin}/api/artifacts/artifact-1`, { headers });
    expect(artifact.status).toBe(200);
    expect(artifact.headers.get("content-type")).toBe("image/svg+xml");
    expect(await artifact.text()).toBe("svg-bytes");
    const traversal = await fetch(`${origin}/api/artifacts/%2e%2e%2fsecret`, { headers });
    expect([400, 404]).toContain(traversal.status);
  });
});
