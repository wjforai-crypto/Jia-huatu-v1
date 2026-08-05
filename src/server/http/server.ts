import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type {
  ArtifactPayload,
  ArtifactResolver,
  HostDispatcher,
  HostDispatchRequest,
  VisualToolName,
} from "../../adapters/host-dispatcher.js";
import { isVisualToolName } from "../../adapters/host-dispatcher.js";
import type {
  HttpJsonError,
  LocalWebHttpOptions,
  LocalWebServerAddress,
} from "./types.js";

export const LOOPBACK_HOST = "127.0.0.1" as const;
export const DEFAULT_TOKEN_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_REQUEST_BYTES = 1024 * 1024;
export const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_UI_BUNDLE_BYTES = 8 * 1024 * 1024;

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const ARTIFACT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonError(code: string, message: string): HttpJsonError {
  return { ok: false, error: { code, message } };
}

function cloneJson(value: unknown): unknown {
  // Dispatcher results are expected to be JSON-safe.  Serializing here also
  // prevents a host-owned object from being mutated by an HTTP caller.
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return value;
  }
}

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return true;
  if (address === "::1") return true;
  if (address.startsWith("127.")) return true;
  return address.startsWith("::ffff:127.");
}

function validPort(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 65535;
}

function validPositiveLimit(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeInlineScript(value: string): string {
  // Prevent an inline bundle from terminating the containing script element.
  return value.replace(/<\/script/gi, "<\\/script");
}

function contentTypeIsSafe(value: unknown): value is string {
  return typeof value === "string" && MIME_PATTERN.test(value) && value.length <= 128;
}

function tokenEqual(supplied: string, expected: string): boolean {
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizeBundlePath(bundlePath: string, root?: string): string {
  if (!bundlePath.trim()) throw new Error("uiBundlePath must not be empty.");
  const target = resolve(bundlePath);
  if (root !== undefined) {
    const rootPath = resolve(root);
    const rel = relative(rootPath, target);
    if (rel === ".." || rel.startsWith(`..${requirePathSeparator()}`) || isAbsolute(rel)) {
      throw new Error("uiBundlePath must remain inside uiBundleRoot.");
    }
  }
  return target;
}

function requirePathSeparator(): string {
  // `relative` uses the platform separator; keeping this helper local avoids
  // importing path.sep into the security-sensitive path check.
  return process.platform === "win32" ? "\\" : "/";
}

function readAddress(server: Server): { host: "127.0.0.1"; port: number } {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The HTTP server has no bound address.");
  return { host: LOOPBACK_HOST, port: address.port };
}

/**
 * A dependency-free loopback HTTP server for the Local Web surface.
 * It is intentionally not an MCP transport: application tools are supplied
 * through HostDispatcher and artifacts through ArtifactResolver.
 */
export class LocalWebHttpServer {
  readonly dispatcher: HostDispatcher;
  readonly artifactResolver: ArtifactResolver;
  readonly host = LOOPBACK_HOST;
  readonly requestedPort: number;
  readonly token: string;
  readonly tokenTtlMs: number;
  readonly maxRequestBytes: number;
  readonly maxResponseBytes: number;
  readonly maxUiBundleBytes: number;
  readonly uiBundle?: string;
  readonly uiBundlePath?: string;

  private server: Server | undefined;
  private expiresAtMs: number;
  private bound: LocalWebServerAddress | undefined;

  constructor(options: LocalWebHttpOptions) {
    if (!options || typeof options !== "object") throw new Error("Local Web HTTP options are required.");
    if (options.host !== undefined && options.host !== LOOPBACK_HOST) {
      throw new Error("Local Web must listen on 127.0.0.1 only.");
    }
    if (!options.dispatcher || typeof options.dispatcher.dispatch !== "function") {
      throw new Error("A HostDispatcher is required.");
    }
    if (!options.artifactResolver || typeof options.artifactResolver.resolve !== "function") {
      throw new Error("An ArtifactResolver is required.");
    }
    const port = options.port ?? 0;
    if (!validPort(port)) throw new Error("port must be an integer between 0 and 65535.");
    const tokenTtlMs = options.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS;
    const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
    const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    const maxUiBundleBytes = options.maxUiBundleBytes ?? DEFAULT_MAX_UI_BUNDLE_BYTES;
    if (!validPositiveLimit(tokenTtlMs)) throw new Error("tokenTtlMs must be a positive integer.");
    if (!validPositiveLimit(maxRequestBytes)) throw new Error("maxRequestBytes must be a positive integer.");
    if (!validPositiveLimit(maxResponseBytes)) throw new Error("maxResponseBytes must be a positive integer.");
    if (!validPositiveLimit(maxUiBundleBytes)) throw new Error("maxUiBundleBytes must be a positive integer.");
    const token = options.token ?? randomBytes(32).toString("base64url");
    if (!token || token.length < 16 || token.length > 512) throw new Error("token must be 16-512 characters.");
    if (options.uiBundle !== undefined && typeof options.uiBundle !== "string") throw new Error("uiBundle must be a string.");
    if (options.uiBundlePath !== undefined) {
      this.uiBundlePath = normalizeBundlePath(options.uiBundlePath, options.uiBundleRoot);
    }
    this.dispatcher = options.dispatcher;
    this.artifactResolver = options.artifactResolver;
    this.requestedPort = port;
    this.token = token;
    this.tokenTtlMs = tokenTtlMs;
    this.maxRequestBytes = maxRequestBytes;
    this.maxResponseBytes = maxResponseBytes;
    this.maxUiBundleBytes = maxUiBundleBytes;
    if (options.uiBundle !== undefined) {
      const bytes = Buffer.byteLength(options.uiBundle, "utf8");
      if (bytes > maxUiBundleBytes) throw new Error("uiBundle exceeds the maximum size.");
      this.uiBundle = options.uiBundle;
    }
    this.expiresAtMs = Date.now() + tokenTtlMs;
  }

  get isRunning(): boolean {
    return this.server !== undefined;
  }

  get expiresAt(): Date {
    return new Date(this.expiresAtMs);
  }

  get address(): LocalWebServerAddress | undefined {
    return this.bound ? { ...this.bound } : undefined;
  }

  get url(): string | undefined {
    return this.bound?.url;
  }

  async start(): Promise<LocalWebServerAddress> {
    if (this.bound && this.server) return { ...this.bound };
    this.expiresAtMs = Date.now() + this.tokenTtlMs;
    const bundle = await this.loadBundle();
    const server = createServer((request, response) => {
      void this.handle(request, response, bundle).catch(() => {
        if (!response.headersSent) this.sendJson(response, 500, jsonError("INTERNAL_ERROR", "The request could not be handled."));
        else response.destroy();
      });
    });
    this.server = server;
    await new Promise<void>((resolvePromise, reject) => {
      const onError = (error: Error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolvePromise();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      // The host is deliberately hard-coded; options.host is validated above
      // so a caller cannot accidentally expose the UI on a LAN interface.
      server.listen(this.requestedPort, LOOPBACK_HOST);
    }).catch((error) => {
      this.server = undefined;
      throw error;
    });
    const address = readAddress(server);
    this.bound = {
      ...address,
      token: this.token,
      expiresAt: this.expiresAt.toISOString(),
      url: `http://${address.host}:${address.port}/`,
    };
    return { ...this.bound };
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.bound = undefined;
    if (!server) return;
    await new Promise<void>((resolvePromise, reject) => {
      server.close((error) => error ? reject(error) : resolvePromise());
    });
  }

  private async loadBundle(): Promise<string> {
    if (this.uiBundle !== undefined) return this.uiBundle;
    if (!this.uiBundlePath) return "";
    const data = await readFile(this.uiBundlePath);
    if (data.byteLength > this.maxUiBundleBytes) throw new Error("uiBundle exceeds the maximum size.");
    return data.toString("utf8");
  }

  private async handle(request: IncomingMessage, response: ServerResponse, bundle: string): Promise<void> {
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      this.sendJson(response, 403, jsonError("LOOPBACK_ONLY", "Only loopback requests are allowed."));
      return;
    }
    const hostHeader = request.headers.host;
    if (hostHeader && !this.isAllowedHost(hostHeader)) {
      this.sendJson(response, 403, jsonError("LOOPBACK_ONLY", "Only the local host is allowed."));
      return;
    }
    const url = this.parseUrl(request.url);
    if (!url) {
      this.sendJson(response, 400, jsonError("PATH_INVALID", "The request path is invalid."));
      return;
    }
    const method = (request.method ?? "GET").toUpperCase();
    if (method === "GET" && url.pathname === "/health") {
      this.sendJson(response, 200, {
        ok: true,
        status: "ok",
        host: LOOPBACK_HOST,
        ...(this.bound ? { port: this.bound.port } : {}),
        tokenExpiresAt: this.expiresAt.toISOString(),
      });
      return;
    }
    if (!this.authorized(request, url)) {
      response.setHeader("WWW-Authenticate", "Bearer");
      this.sendJson(response, 401, jsonError("TOKEN_REQUIRED", "A valid local session token is required."));
      return;
    }
    if (method === "GET" && url.pathname === "/") {
      this.sendIndex(response, bundle);
      return;
    }
    if (method === "POST" && url.pathname === "/api/tools") {
      await this.handleTools(request, response);
      return;
    }
    if (method === "GET" && url.pathname.startsWith("/api/artifacts/")) {
      await this.handleArtifact(url.pathname, response);
      return;
    }
    this.sendJson(response, 404, jsonError("NOT_FOUND", "The requested route does not exist."));
  }

  private parseUrl(rawUrl: string | undefined): URL | undefined {
    if (!rawUrl || rawUrl.length > 4096) return undefined;
    try {
      return new URL(rawUrl, "http://127.0.0.1");
    } catch {
      return undefined;
    }
  }

  private isAllowedHost(hostHeader: string): boolean {
    const value = hostHeader.trim().toLowerCase();
    if (value === LOOPBACK_HOST || value.startsWith(`${LOOPBACK_HOST}:`)) return true;
    if (value === "localhost" || value.startsWith("localhost:")) return true;
    return false;
  }

  private authorized(request: IncomingMessage, url: URL): boolean {
    if (Date.now() >= this.expiresAtMs) return false;
    const authorization = request.headers.authorization;
    const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const supplied = bearer ?? request.headers["x-visual-token"] ?? request.headers["x-session-token"] ?? url.searchParams.get("token") ?? "";
    return typeof supplied === "string" && tokenEqual(supplied, this.token);
  }

  private async handleTools(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let body: unknown;
    try {
      body = JSON.parse((await this.readBody(request)).toString("utf8")) as unknown;
    } catch (error) {
      const code = error instanceof BodyTooLargeError ? "BODY_TOO_LARGE" : "JSON_INVALID";
      const status = error instanceof BodyTooLargeError ? 413 : 400;
      this.sendJson(response, status, jsonError(code, error instanceof BodyTooLargeError ? "The request body is too large." : "The request body must be valid JSON."));
      return;
    }
    if (!isRecord(body) || !isVisualToolName(body.name)) {
      this.sendJson(response, 400, jsonError("TOOL_NOT_ALLOWED", "Only the fixed visual_* tools may be dispatched."));
      return;
    }
    const rawArguments = body.arguments;
    if (rawArguments !== undefined && !isRecord(rawArguments)) {
      this.sendJson(response, 400, jsonError("ARGUMENTS_INVALID", "arguments must be a JSON object."));
      return;
    }
    const requestForHost: HostDispatchRequest = {
      name: body.name as VisualToolName,
      ...(rawArguments !== undefined ? { arguments: rawArguments } : {}),
    };
    try {
      const result = await this.dispatcher.dispatch(requestForHost);
      this.sendJson(response, 200, { ok: true, result: cloneJson(result) });
    } catch (error) {
      this.sendJson(response, 500, jsonError("DISPATCH_FAILED", error instanceof Error ? error.message : "The host tool failed."));
    }
  }

  private async handleArtifact(pathname: string, response: ServerResponse): Promise<void> {
    const rawId = pathname.slice("/api/artifacts/".length);
    if (!rawId || rawId.includes("/") || rawId.includes("\\") || rawId.includes("..")) {
      this.sendJson(response, 400, jsonError("ARTIFACT_ID_INVALID", "The artifact id is invalid."));
      return;
    }
    let id: string;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      this.sendJson(response, 400, jsonError("ARTIFACT_ID_INVALID", "The artifact id is invalid."));
      return;
    }
    if (!ARTIFACT_ID_PATTERN.test(id) || id.includes("..")) {
      this.sendJson(response, 400, jsonError("ARTIFACT_ID_INVALID", "The artifact id is invalid."));
      return;
    }
    let payload: ArtifactPayload | null | undefined;
    try {
      payload = await this.artifactResolver.resolve(id);
    } catch {
      this.sendJson(response, 404, jsonError("ARTIFACT_NOT_FOUND", "The artifact was not found."));
      return;
    }
    if (!payload) {
      this.sendJson(response, 404, jsonError("ARTIFACT_NOT_FOUND", "The artifact was not found."));
      return;
    }
    if (!contentTypeIsSafe(payload.mediaType) || !(payload.body instanceof Uint8Array)) {
      this.sendJson(response, 502, jsonError("ARTIFACT_INVALID", "The artifact resolver returned an invalid payload."));
      return;
    }
    const bytes = Buffer.from(payload.body);
    if (payload.byteLength !== undefined && payload.byteLength !== bytes.byteLength) {
      this.sendJson(response, 502, jsonError("ARTIFACT_INVALID", "The artifact size did not match its metadata."));
      return;
    }
    if (bytes.byteLength > this.maxResponseBytes) {
      this.sendJson(response, 413, jsonError("ARTIFACT_TOO_LARGE", "The artifact exceeds the response size limit."));
      return;
    }
    response.statusCode = 200;
    response.setHeader("Content-Type", payload.mediaType);
    response.setHeader("Content-Length", bytes.byteLength);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (payload.etag) response.setHeader("ETag", payload.etag);
    response.end(bytes);
  }

  private sendIndex(response: ServerResponse, bundle: string): void {
    const nonce = randomBytes(16).toString("base64");
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Visual Image Studio</title></head><body><main id="app" data-visual-image-studio-root></main><script nonce="${escapeHtml(nonce)}">${safeInlineScript(bundle)}</script></body></html>`;
    response.statusCode = 200;
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Content-Length", Buffer.byteLength(html));
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", `default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self';`);
    response.end(html);
  }

  private sendJson(response: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    response.statusCode = status;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Content-Length", Buffer.byteLength(text));
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.end(text);
  }

  private async readBody(request: IncomingMessage): Promise<Buffer> {
    const contentLength = request.headers["content-length"];
    if (contentLength !== undefined) {
      const length = Number(contentLength);
      if (!Number.isSafeInteger(length) || length < 0 || length > this.maxRequestBytes) throw new BodyTooLargeError();
    }
    return await new Promise<Buffer>((resolvePromise, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      request.on("data", (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.byteLength;
        if (size > this.maxRequestBytes) {
          reject(new BodyTooLargeError());
          request.destroy();
          return;
        }
        chunks.push(bytes);
      });
      request.once("end", () => resolvePromise(Buffer.concat(chunks)));
      request.once("error", reject);
      request.once("aborted", () => reject(new Error("Request aborted.")));
    });
  }
}

export class BodyTooLargeError extends Error {
  constructor() {
    super("The request body is too large.");
    this.name = "BodyTooLargeError";
  }
}

export function createLocalWebHttpServer(options: LocalWebHttpOptions): LocalWebHttpServer {
  return new LocalWebHttpServer(options);
}

export const createHttpServer = createLocalWebHttpServer;
export const LoopbackHttpServer = LocalWebHttpServer;
