import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ApplicationContext,
  createApplicationContext,
  resolveApplicationDataRoot,
  type ApplicationContextOptions,
  type ApplicationContextValue,
} from "./application.js";
import {
  createVisualToolHandlers,
  registerVisualImageStudioTools,
  UI_RESOURCE_URI,
  type VisualToolHandlers,
  type VisualToolRegistrationOptions,
} from "./mcp/tools.js";
import {
  loadUiHtml,
  registerVisualImageStudioResource,
  RESOURCE_MIME_TYPE,
  type UiResourceOptions,
} from "./mcp/resource.js";
import { LocalWebSurfaceAdapter } from "../adapters/local-web-surface.js";
import { createApplicationArtifactResolver, createApplicationHostDispatcher } from "./host-adapters.js";

export * from "./application.js";
export * from "./mcp/errors.js";
export * from "./mcp/resource.js";
export * from "./mcp/tools.js";
export * from "./host-adapters.js";

export interface VisualImageStudioServerOptions extends VisualToolRegistrationOptions, UiResourceOptions {
  context?: ApplicationContextValue;
  contextOptions?: ApplicationContextOptions;
  serverName?: string;
  serverVersion?: string;
}

/** Build an MCP server without connecting a transport (convenient for tests). */
export function createVisualImageStudioServer(options: VisualImageStudioServerOptions = {}): {
  server: McpServer;
  context: ApplicationContextValue;
  handlers: VisualToolHandlers;
} {
  const context = options.context ?? createApplicationContext(options.contextOptions);
  const server = new McpServer({
    name: options.serverName ?? "visual-image-studio",
    version: options.serverVersion ?? "0.1.0",
  });
  const handlers = createVisualToolHandlers(context, options);
  registerVisualImageStudioTools(server, context, options);
  registerVisualImageStudioResource(server, options);
  return { server, context, handlers };
}

/** Short alias used by adapters that do not need the context in the return value. */
export function createMcpServer(options: VisualImageStudioServerOptions = {}): McpServer {
  return createVisualImageStudioServer(options).server;
}

export async function startStdioServer(options: VisualImageStudioServerOptions = {}): Promise<void> {
  const { server } = createVisualImageStudioServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export interface LocalWebStartOptions extends VisualImageStudioServerOptions {
  projectId: string;
  port?: number;
  tokenTtlMs?: number;
  pluginRoot?: string;
}

/** Start the token-protected loopback fallback and return its project URL. */
export async function startLocalWebServer(options: LocalWebStartOptions): Promise<{
  surface: LocalWebSurfaceAdapter;
  url: string;
  expiresAt: string;
}> {
  if (!options.projectId.trim()) throw new Error("projectId is required for Local Web mode.");
  const context = options.context ?? createApplicationContext(options.contextOptions);
  const handlers = createVisualToolHandlers(context, options);
  const inferredRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const pluginRoot = resolve(options.pluginRoot ?? process.env.PLUGIN_ROOT ?? inferredRoot);
  const surface = new LocalWebSurfaceAdapter({
    dispatcher: createApplicationHostDispatcher(handlers),
    artifactResolver: createApplicationArtifactResolver(context),
    uiBundlePath: join(pluginRoot, "dist", "ui", "app.js"),
    uiBundleRoot: pluginRoot,
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(options.tokenTtlMs !== undefined ? { tokenTtlMs: options.tokenTtlMs } : {}),
  });
  const address = await surface.start();
  const query = new URLSearchParams({ token: address.token, projectId: options.projectId });
  return { surface, url: `${address.url}?${query.toString()}`, expiresAt: address.expiresAt };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    // Plugin cache roots can be directory junctions on Windows. Comparing
    // canonical paths keeps the entrypoint detectable through either alias.
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (isMainModule()) {
  const webMode = process.argv.includes("--web");
  const projectIndex = process.argv.indexOf("--project");
  const projectId = projectIndex >= 0 ? process.argv[projectIndex + 1] : undefined;
  const startup = webMode
    ? projectId
      ? startLocalWebServer({ projectId }).then(({ url, expiresAt }) => {
        process.stdout.write(`${JSON.stringify({ url, expiresAt })}\n`);
      })
      : Promise.reject(new Error("--project <projectId> is required with --web."))
    : startStdioServer();
  startup.catch((cause: unknown) => {
    // stdout belongs exclusively to the stdio JSON-RPC transport.
    const message = cause instanceof Error ? cause.stack ?? cause.message : String(cause);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
