import type { ArtifactResolver, HostDispatcher } from "../../adapters/host-dispatcher.js";

export interface LocalWebHttpOptions {
  dispatcher: HostDispatcher;
  artifactResolver: ArtifactResolver;
  /** The server rejects any value other than this loopback address. */
  host?: "127.0.0.1" | string;
  port?: number;
  /** Test/integration override; when omitted a cryptographically random token is generated. */
  token?: string;
  tokenTtlMs?: number;
  /** Maximum accepted POST body size. */
  maxRequestBytes?: number;
  /** Maximum artifact response size. */
  maxResponseBytes?: number;
  /** Inline JavaScript for the bundled Studio UI. */
  uiBundle?: string;
  /** Explicit bundle file. It is read once at server start and never chosen by a request. */
  uiBundlePath?: string;
  /** Optional root used to constrain uiBundlePath. */
  uiBundleRoot?: string;
  /** Maximum bytes allowed for the UI bundle. */
  maxUiBundleBytes?: number;
}

export interface LocalWebServerAddress {
  host: "127.0.0.1";
  port: number;
  token: string;
  expiresAt: string;
  url: string;
}

export interface HttpJsonError {
  ok: false;
  error: {
    code: string;
    message: string;
  };
}

export interface HttpJsonSuccess {
  ok: true;
  result: unknown;
}

export type HttpJsonResponse = HttpJsonError | HttpJsonSuccess;
