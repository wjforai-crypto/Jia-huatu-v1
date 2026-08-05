import { HttpHostBridge, InMemoryHostBridge, McpAppsHostBridge } from "./host-bridge.js";
import { mountStudioUi, type StudioUiController } from "./studio-ui.js";
import type { HostBridge, StudioUiSnapshot } from "./types.js";

export * from "./index.js";

export interface BrowserStudioAppOptions {
  mount?: HTMLElement;
  bridge?: HostBridge;
  snapshot?: StudioUiSnapshot;
}

export function mountStudioApp(options: BrowserStudioAppOptions = {}): StudioUiController | undefined {
  if (typeof document === "undefined") return undefined;
  const mount = options.mount ?? document.querySelector<HTMLElement>("[data-visual-image-studio-root]") ?? undefined;
  if (!mount) return undefined;
  const bridge = options.bridge ?? new InMemoryHostBridge(options.snapshot ?? {});
  const controller = mountStudioUi({
    mount,
    bridge,
    ...(options.snapshot ? { snapshot: options.snapshot } : {}),
  });
  void bridge.read()
    .then((snapshot) => controller.update(snapshot))
    .catch((error: unknown) => bridge.notify?.(`画布状态读取失败：${error instanceof Error ? error.message : String(error)}`));
  return controller;
}

let autoController: StudioUiController | undefined;

/**
 * Local Web and MCP Apps can expose a bridge before loading this bundle.  The
 * opt-in data attribute keeps importing `app.ts` safe in a host page that has
 * no studio mount point.
 */
export function autoMountStudioApp(): StudioUiController | undefined {
  if (typeof document === "undefined") return undefined;
  const mount = document.querySelector<HTMLElement>("[data-visual-image-studio-root]");
  if (!mount) return undefined;
  const configured = (globalThis as typeof globalThis & { __VISUAL_IMAGE_STUDIO_BRIDGE__?: HostBridge }).__VISUAL_IMAGE_STUDIO_BRIDGE__;
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token");
  const projectId = params.get("projectId") ?? undefined;
  const bridge = configured
    ?? (token
      ? new HttpHostBridge({
        baseUrl: window.location.href,
        token,
        ...(projectId ? { snapshot: { projectId } } : {}),
      })
      : window.parent !== window
        ? new McpAppsHostBridge()
        : new InMemoryHostBridge());
  autoController?.destroy();
  autoController = mountStudioApp({ ...(bridge ? { bridge } : {}), mount });
  return autoController;
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void autoMountStudioApp(), { once: true });
  else void autoMountStudioApp();
}
