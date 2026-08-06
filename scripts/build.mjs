import { build } from "esbuild";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(resolve(dist, "ui"), { recursive: true });

await build({
  absWorkingDir: root,
  entryPoints: ["src/ui/app.ts"],
  outfile: "dist/ui/app.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "VisualImageStudio",
  target: ["es2022"],
  sourcemap: true,
  minify: false,
  legalComments: "external",
});

await build({
  absWorkingDir: root,
  entryPoints: ["src/server/index.ts"],
  outfile: "dist/server.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node20"],
  sourcemap: true,
  minify: false,
  legalComments: "external",
  banner: { js: "#!/usr/bin/env node" },
});

await writeFile(resolve(dist, "build-info.json"), `${JSON.stringify({
  name: "visual-image-studio",
  builtAt: new Date().toISOString(),
  uiResource: "ui://visual-image-studio/v1.html",
}, null, 2)}\n`, "utf8");

await Promise.all([
  copyFile(resolve(root, "LICENSE"), resolve(dist, "LICENSE")),
  copyFile(resolve(root, "THIRD_PARTY_NOTICES.md"), resolve(dist, "THIRD_PARTY_NOTICES.md")),
]);
