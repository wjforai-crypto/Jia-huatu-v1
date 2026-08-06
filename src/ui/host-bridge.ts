import type {
  AnnotationDocument,
  HostBridge,
  HostBridgeListener,
  HostBridgeResult,
  StudioUiIntent,
  StudioUiSnapshot,
} from "./types.js";
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

type JsonRpcId = number | string;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

interface MessageEndpoint {
  postMessage(message: unknown, targetOrigin?: string): void;
  addEventListener?(type: string, listener: (event: MessageEvent) => void): void;
  removeEventListener?(type: string, listener: (event: MessageEvent) => void): void;
}

export interface McpAppsHostBridgeOptions {
  /** Window/MessagePort-like endpoint used for JSON-RPC postMessage traffic. */
  target?: MessageEndpoint;
  /** Alias useful when embedding the bridge in an iframe host. */
  window?: MessageEndpoint;
  /** Separate endpoint for incoming messages (defaults to target/window). */
  receive?: MessageEndpoint;
  targetOrigin?: string;
  requestTimeoutMs?: number;
  snapshot?: StudioUiSnapshot;
  /** Injectable official Apps client used by unit tests and custom embedders. */
  app?: McpAppsClient;
}

export interface McpAppsClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  callServerTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<CallToolResult>;
  requestDisplayMode(params: { mode: "fullscreen" | "inline" | "pip" }): Promise<{ mode: "fullscreen" | "inline" | "pip" }>;
  sendMessage(params: { role: "user"; content: Array<{ type: "text"; text: string }> }): Promise<unknown>;
  ontoolresult?: ((params: CallToolResult) => void) | undefined;
}

export interface HttpHostBridgeOptions {
  /** Any origin/base path; requests always resolve to the fixed `/api/tools`. */
  baseUrl?: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
  requestTimeoutMs?: number;
  snapshot?: StudioUiSnapshot;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT = 15_000;
const MCP_PROTOCOL_VERSION = "2025-06-18";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function commandId(): string {
  const cryptoApi = (globalThis as typeof globalThis & { crypto?: Crypto }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function parseText(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

/** Unwrap MCP structured content and the common text-content JSON shape. */
export function unwrapToolPayload(value: unknown): unknown {
  let current = value;
  for (let i = 0; i < 4; i += 1) {
    const record = asRecord(current);
    if (!record) return parseText(current);
    if ("result" in record && record.result !== undefined) {
      current = record.result;
      continue;
    }
    if (record.structuredContent !== undefined) {
      current = record.structuredContent;
      continue;
    }
    const content = record.content;
    if (Array.isArray(content)) {
      const text = content.find((item) => asRecord(item)?.type === "text");
      const textValue = asRecord(text)?.text;
      if (textValue !== undefined) {
        current = parseText(textValue);
        continue;
      }
    }
    if (record.data !== undefined && typeof record.data === "object") {
      current = record.data;
      continue;
    }
    return current;
  }
  return current;
}

function snapshotFrom(value: unknown): StudioUiSnapshot | undefined {
  const direct = asRecord(value);
  const nestedResult = asRecord(direct?.result);
  const meta = asRecord(direct?._meta) ?? asRecord(nestedResult?._meta);
  const metaSnapshot = asRecord(meta?.studioSnapshot);
  if (metaSnapshot) return metaSnapshot as StudioUiSnapshot;
  const payload = unwrapToolPayload(value);
  const record = asRecord(payload);
  if (!record) return undefined;
  const snapshot = asRecord(record.snapshot);
  if (snapshot) return snapshot as StudioUiSnapshot;
  // A read tool may return the read model directly rather than wrapping it.
  if ("projectId" in record || "projectVersion" in record || "phase" in record || "composition" in record || "image" in record) {
    return record as StudioUiSnapshot;
  }
  return undefined;
}

function errorFrom(value: unknown): HostBridgeResult["error"] | undefined {
  const root = asRecord(value);
  const structured = asRecord(root?.structuredContent);
  const nestedResult = asRecord(root?.result);
  const nestedStructured = asRecord(nestedResult?.structuredContent);
  const candidate = asRecord(root?.error)
    ?? asRecord(structured?.error)
    ?? asRecord(nestedResult?.error)
    ?? asRecord(nestedStructured?.error);
  if (!candidate) return undefined;
  const userMessage = typeof candidate.userMessage === "string"
    ? candidate.userMessage
    : typeof candidate.message === "string" ? candidate.message : "The host rejected this operation.";
  return {
    code: typeof candidate.code === "string" ? candidate.code : "HOST_TOOL_ERROR",
    userMessage,
    ...(typeof candidate.retryable === "boolean" ? { retryable: candidate.retryable } : {}),
  };
}

function hostResultFrom(value: unknown): HostBridgeResult {
  const root = asRecord(value);
  const mappedError = errorFrom(value);
  if (root?.isError === true || mappedError) {
    return { ok: false, ...(mappedError ? { error: mappedError } : { error: { code: "HOST_TOOL_ERROR", userMessage: "The host rejected this operation.", retryable: false } }) };
  }
  const payload = unwrapToolPayload(value);
  const record = asRecord(payload);
  if (!record) return typeof payload === "string" ? { ok: true, message: payload } : { ok: true };
  if (typeof record.ok === "boolean") {
    const snapshot = snapshotFrom(record);
    const error = asRecord(record.error);
    return {
      ok: record.ok,
      ...(typeof record.message === "string" ? { message: record.message } : {}),
      ...(snapshot ? { snapshot } : {}),
      ...(error ? { error: error as NonNullable<HostBridgeResult["error"]> } : {}),
    };
  }
  const snapshot = snapshotFrom(record);
  return { ok: true, ...(snapshot ? { snapshot } : {}) };
}

/**
 * Mutation acknowledgements are allowed to contain only the new envelope
 * identity/version/phase.  Preserve the existing UI model until a complete
 * read snapshot arrives; this prevents a save/revise response from collapsing
 * the canvas into an empty shell.
 */
function mergeMutationSnapshot(previous: StudioUiSnapshot, next: StudioUiSnapshot): StudioUiSnapshot {
  return clone({ ...previous, ...next });
}

function compactDocument(document: AnnotationDocument): AnnotationDocument {
  // Fabric JSON can contain large, host-specific presentation data.  The
  // bridge carries only document truth; source bytes and artifacts stay in
  // the host snapshot as references.
  return {
    schemaVersion: document.schemaVersion,
    sourceImage: {
      revisionId: document.sourceImage.revisionId,
      ...(document.sourceImage.sha256 ? { sha256: document.sourceImage.sha256 } : {}),
      ...(document.sourceImage.mediaType ? { mediaType: document.sourceImage.mediaType } : {}),
      width: document.sourceImage.width,
      height: document.sourceImage.height,
    },
    annotations: document.annotations.map((annotation) => {
      const compact = { ...annotation };
      delete compact.fabricObject;
      return compact;
    }),
    globalInstruction: document.globalInstruction,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

const COMPOSITION_DOCUMENT_KEYS = [
  "schema", "schemaVersion", "version", "rendererVersion", "title", "prompt", "aspectRatio", "width", "height",
  "canvas", "camera", "visualCenter", "lighting", "palette", "style", "meaning", "negativeConstraints", "subjects",
  "layers", "textZones", "markups", "notes", "requiredContent", "forbiddenContent", "compositionGuidance",
] as const;

function compactComposition(value: unknown): Record<string, unknown> | undefined {
  const source = asRecord(value);
  if (!source) return undefined;
  const document = asRecord(source.document) ?? source;
  const compact: Record<string, unknown> = {};
  for (const key of COMPOSITION_DOCUMENT_KEYS) {
    if (document[key] !== undefined) compact[key] = clone(document[key]);
  }
  return compact;
}

/** Convert presentation/UI intents into the kernel's PascalCase contract. */
export function compactIntent(intent: StudioUiIntent): Record<string, unknown> {
  const raw = intent as unknown as Record<string, unknown>;
  switch (raw.type) {
    case "approve-composition":
      return { type: "ApproveComposition" };
    case "revise-composition": {
      const composition = compactComposition(raw.composition ?? raw.document);
      const instruction = typeof raw.instruction === "string" ? raw.instruction.trim() : "";
      return {
        type: "ReviseComposition",
        ...(instruction ? { summary: instruction } : {}),
        ...(composition && Object.keys(composition).length ? { composition } : {}),
      };
    }
    case "save-review":
      return { type: "SaveReview", annotationDocument: compactDocument(raw.document as AnnotationDocument) };
    case "request-image-edit":
      return { type: "RequestImageEdit", annotationDocument: compactDocument(raw.document as AnnotationDocument) };
    case "restore-revision":
      return { type: "RestoreRevision", revisionId: raw.revisionId };
    case "select-revision":
      // Revision selection is a read-only operation and is routed through
      // visual_project_read by the concrete bridges below.
      return { type: "SelectRevision", revisionId: raw.revisionId };
    default:
      return clone(raw);
  }
}

/** Standard arguments sent to `visual_project_advance`. */
export function buildAdvanceArguments(intent: StudioUiIntent, snapshot: StudioUiSnapshot): Record<string, unknown> {
  if (isSelectRevision(intent)) {
    throw new Error("select-revision is read-only; use visual_project_read with atRevisionId.");
  }
  return {
    projectId: snapshot.projectId ?? "",
    expectedProjectVersion: Number.isFinite(snapshot.projectVersion) ? snapshot.projectVersion : 0,
    commandId: commandId(),
    intent: compactIntent(intent),
  };
}

function isSelectRevision(intent: StudioUiIntent): intent is Extract<StudioUiIntent, { type: "select-revision" }> {
  return intent.type === "select-revision";
}

function buildReadArguments(intent: Extract<StudioUiIntent, { type: "select-revision" }>, snapshot: StudioUiSnapshot): Record<string, unknown> {
  return {
    projectId: snapshot.projectId ?? "",
    atRevisionId: intent.revisionId,
  };
}

function errorResult(error: unknown): HostBridgeResult {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, error: { code: "HOST_BRIDGE_ERROR", userMessage: message, retryable: true } };
}

/**
 * MCP Apps bridge.  It deliberately uses only JSON-RPC postMessage and never
 * relies on `window.openai`; hosts without the optional fullscreen capability
 * still get the complete read/intent flow.
 */
export class McpAppsHostBridge implements HostBridge {
  private readonly app: McpAppsClient;
  private readonly listeners = new Set<HostBridgeListener>();
  private snapshot: StudioUiSnapshot;
  private initializePromise?: Promise<void>;

  constructor(options: McpAppsHostBridgeOptions = {}) {
    const browserWindow = typeof window !== "undefined" ? window : undefined;
    const target = options.target ?? options.window ?? browserWindow?.parent;
    if (options.app) {
      this.app = options.app;
    } else {
      if (!target || !browserWindow) throw new Error("MCP Apps host window is unavailable");
      const app = new App(
        { name: "jia-huatu-v1", version: "1.0.0" },
        {},
        { autoResize: true, strict: true },
      );
      const transport = new PostMessageTransport(target as unknown as Window, target as unknown as MessageEventSource);
      this.app = {
        connect: () => app.connect(transport),
        close: () => transport.close(),
        callServerTool: (params) => app.callServerTool(params),
        requestDisplayMode: (params) => app.requestDisplayMode(params),
        sendMessage: (params) => app.sendMessage(params),
        get ontoolresult() { return app.ontoolresult; },
        set ontoolresult(callback) { app.ontoolresult = callback; },
      };
    }
    this.snapshot = clone(options.snapshot ?? {});
    this.app.ontoolresult = (params) => {
      const result = hostResultFrom(params);
      if (result.ok && result.snapshot) this.setSnapshot(mergeMutationSnapshot(this.snapshot, result.snapshot));
    };
  }

  async initialize(): Promise<void> {
    if (!this.initializePromise) {
      this.initializePromise = this.app.connect();
    }
    return this.initializePromise;
  }

  async read(): Promise<StudioUiSnapshot> {
    try {
      await this.initialize();
      const projectId = this.snapshot.projectId;
      if (!projectId) return clone(this.snapshot);
      const result = await this.app.callServerTool({ name: "visual_project_read", arguments: { projectId } });
      const snapshot = snapshotFrom(result);
      if (snapshot) this.setSnapshot(snapshot);
      return clone(this.snapshot);
    } catch (error) {
      throw error;
    }
  }

  async sendIntent(intent: StudioUiIntent): Promise<HostBridgeResult> {
    try {
      await this.initialize();
      const result = await this.app.callServerTool({
        name: isSelectRevision(intent) ? "visual_project_read" : "visual_project_advance",
        arguments: isSelectRevision(intent) ? buildReadArguments(intent, this.snapshot) : buildAdvanceArguments(intent, this.snapshot),
      });
      const hostResult = hostResultFrom(result);
      if (hostResult.ok && hostResult.snapshot) {
        if (isSelectRevision(intent)) this.setSnapshot(hostResult.snapshot);
        else this.setSnapshot(mergeMutationSnapshot(this.snapshot, hostResult.snapshot));
      }
      return hostResult;
    } catch (error) {
      return errorResult(error);
    }
  }

  subscribe(listener: HostBridgeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(message: string): void {
    void this.initialize()
      .then(() => this.app.sendMessage({ role: "user", content: [{ type: "text", text: message }] }))
      .catch(() => undefined);
  }

  /** Optional capability: feature-detect the host's fullscreen API. */
  async requestFullscreen(element?: Element): Promise<boolean> {
    try {
      await this.initialize();
      const result = await this.app.requestDisplayMode({ mode: "fullscreen" });
      if (result.mode === "fullscreen") return true;
    } catch {
      // Fall back to the browser Fullscreen API for Local Web-compatible hosts.
    }
    const candidate = element ?? (typeof document !== "undefined" ? document.documentElement : undefined);
    const request = candidate?.requestFullscreen;
    if (typeof request !== "function") return false;
    try {
      await request.call(candidate);
      return true;
    } catch {
      return false;
    }
  }

  setSnapshot(snapshot: StudioUiSnapshot): void {
    this.snapshot = clone(snapshot);
    const view = clone(this.snapshot);
    for (const listener of this.listeners) listener(view);
  }

  dispose(): void {
    void this.app.close().catch(() => undefined);
  }
}

/**
 * Local Web fallback using one fixed endpoint and the same HostBridge
 * contract.  Images and artifacts are never placed in the request body.
 */
export class HttpHostBridge implements HostBridge {
  private readonly endpoint: string;
  private readonly token: string | undefined;
  private readonly requestFetch: typeof globalThis.fetch;
  private readonly timeout: number;
  private snapshot: StudioUiSnapshot;
  private readonly listeners = new Set<HostBridgeListener>();

  constructor(options: HttpHostBridgeOptions = {}) {
    this.endpoint = options.baseUrl ? new URL("/api/tools", options.baseUrl).toString() : "/api/tools";
    this.token = options.token;
    this.requestFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeout = options.requestTimeoutMs ?? DEFAULT_TIMEOUT;
    this.snapshot = clone(options.snapshot ?? {});
  }

  async read(): Promise<StudioUiSnapshot> {
    const projectId = this.snapshot.projectId;
    if (!projectId) return clone(this.snapshot);
    const result = await this.callTool("visual_project_read", { projectId });
    const snapshot = snapshotFrom(result);
    if (snapshot) this.setSnapshot(snapshot);
    return clone(this.snapshot);
  }

  async sendIntent(intent: StudioUiIntent): Promise<HostBridgeResult> {
    try {
      const result = await this.callTool(
        isSelectRevision(intent) ? "visual_project_read" : "visual_project_advance",
        isSelectRevision(intent) ? buildReadArguments(intent, this.snapshot) : buildAdvanceArguments(intent, this.snapshot),
      );
      const hostResult = hostResultFrom(result);
      if (hostResult.ok && hostResult.snapshot) {
        if (isSelectRevision(intent)) this.setSnapshot(hostResult.snapshot);
        else this.setSnapshot(mergeMutationSnapshot(this.snapshot, hostResult.snapshot));
      }
      return hostResult;
    } catch (error) {
      return errorResult(error);
    }
  }

  subscribe(listener: HostBridgeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(message: string): void {
    // HTTP has no server-push channel; retain the same method for callers but
    // intentionally do not invent a second endpoint outside `/api/tools`.
    void this.callTool("ui/message", { message }).catch(() => undefined);
  }

  setSnapshot(snapshot: StudioUiSnapshot): void {
    this.snapshot = clone(snapshot);
    const view = clone(this.snapshot);
    for (const listener of this.listeners) listener(view);
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeout) : undefined;
    try {
      const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
      if (this.token) headers.authorization = `Bearer ${this.token}`;
      const response = await this.requestFetch(this.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ name, arguments: args }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const body = await response.json() as unknown;
      if (!response.ok) {
        const record = asRecord(body);
        throw new Error(typeof record?.message === "string" ? record.message : `HTTP ${response.status}`);
      }
      return body;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** A tiny in-memory bridge for UI tests and Local Web bootstrapping. */
export class InMemoryHostBridge implements HostBridge {
  private snapshot: StudioUiSnapshot;
  private readonly listeners = new Set<HostBridgeListener>();
  private readonly intentLog: StudioUiIntent[] = [];
  private nextResult: HostBridgeResult | undefined;

  constructor(initial: StudioUiSnapshot = {}) {
    this.snapshot = clone(initial);
  }

  async read(): Promise<StudioUiSnapshot> {
    return clone(this.snapshot);
  }

  async sendIntent(intent: StudioUiIntent): Promise<HostBridgeResult> {
    this.intentLog.push(clone(intent));
    const result = this.nextResult ?? { ok: true, message: "已将操作交给宿主。" };
    this.nextResult = undefined;
    if (result.ok && result.snapshot) this.setSnapshot(mergeMutationSnapshot(this.snapshot, result.snapshot));
    return { ...result, ...(result.snapshot ? { snapshot: clone(result.snapshot) } : {}) };
  }

  subscribe(listener: HostBridgeListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  notify(_message: string): void {
    // No-op by design; production bridges can forward this to their host.
  }

  setSnapshot(snapshot: StudioUiSnapshot): void {
    this.snapshot = clone(snapshot);
    const view = clone(this.snapshot);
    for (const listener of this.listeners) listener(view);
  }

  queueResult(result: HostBridgeResult): void {
    this.nextResult = result;
  }

  getIntents(): StudioUiIntent[] {
    return this.intentLog.map(clone);
  }

  clearIntents(): void {
    this.intentLog.length = 0;
  }
}

export function createNoopHostBridge(snapshot: StudioUiSnapshot = {}): HostBridge {
  return new InMemoryHostBridge(snapshot);
}
