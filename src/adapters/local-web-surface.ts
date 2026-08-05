import { LocalWebHttpServer } from "../server/http/server.js";
import type { LocalWebHttpOptions, LocalWebServerAddress } from "../server/http/types.js";

export type LocalWebSurfaceOptions = LocalWebHttpOptions;

/**
 * Browser-facing surface adapter.  State and tool execution remain in the
 * injected application dispatcher; this class only owns server lifecycle.
 */
export class LocalWebSurfaceAdapter {
  readonly httpServer: LocalWebHttpServer;

  constructor(options: LocalWebSurfaceOptions) {
    this.httpServer = new LocalWebHttpServer(options);
  }

  get token(): string {
    return this.httpServer.token;
  }

  get url(): string | undefined {
    return this.httpServer.url;
  }

  get address(): LocalWebServerAddress | undefined {
    return this.httpServer.address;
  }

  get isRunning(): boolean {
    return this.httpServer.isRunning;
  }

  async start(): Promise<LocalWebServerAddress> {
    return this.httpServer.start();
  }

  async listen(): Promise<LocalWebServerAddress> {
    return this.start();
  }

  async stop(): Promise<void> {
    await this.httpServer.stop();
  }
}

export function createLocalWebSurfaceAdapter(options: LocalWebSurfaceOptions): LocalWebSurfaceAdapter {
  return new LocalWebSurfaceAdapter(options);
}

export { LocalWebSurfaceAdapter as LocalWebAdapter };
