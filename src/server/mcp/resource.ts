import { access, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { registerAppResource, RESOURCE_MIME_TYPE, type McpUiReadResourceResult } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer, RegisteredResource } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UI_RESOURCE_URI } from "./tools.js";

export interface UiResourceOptions {
  /** Full HTML to inject, primarily useful for tests and embedders. */
  html?: string;
  /** Alias used by embedders that provide an already-rendered app document. */
  uiHtml?: string;
  /** Plugin root used to locate dist/ui.js or dist/ui/app.js. */
  rootDir?: string;
  uri?: string;
}

const FALLBACK_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Visual Image Studio</title></head>
<body><main><h1>Visual Image Studio</h1><p>The interactive studio bundle is not available in this build. Use the data tools to inspect or advance the project.</p></main></body>
</html>`;

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Read the packaged UI or return a deterministic, understandable fallback. */
export async function loadUiHtml(options: UiResourceOptions = {}): Promise<string> {
  if (options.html?.trim()) return options.html;
  if (options.uiHtml?.trim()) return options.uiHtml;
  const root = resolve(options.rootDir ?? process.cwd());
  const candidates = [
    join(root, "dist", "ui.js"),
    join(root, "dist", "ui", "app.js"),
  ];
  for (const bundle of candidates) {
    if (!(await fileExists(bundle))) continue;
    try {
      const javascript = await readFile(bundle, "utf8");
      return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Visual Image Studio</title></head>
<body><main id="app" data-visual-image-studio-root></main><script>${javascript.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
    } catch {
      // Fall through to the explanatory fallback if a bundle disappears during a read.
    }
  }
  return FALLBACK_HTML;
}

export function registerVisualImageStudioResource(
  server: McpServer,
  options: UiResourceOptions = {},
): RegisteredResource {
  const uri = options.uri ?? UI_RESOURCE_URI;
  return registerAppResource(server, "Visual Image Studio UI", uri, {
    description: "Interactive Visual Image Studio composition preview and review canvas.",
  }, async (): Promise<McpUiReadResourceResult> => ({
    contents: [{
      uri,
      mimeType: RESOURCE_MIME_TYPE,
      text: await loadUiHtml(options),
    }],
  }));
}

export { RESOURCE_MIME_TYPE };
