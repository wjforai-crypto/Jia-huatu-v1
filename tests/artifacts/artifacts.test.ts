import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ArtifactCorruptError, ArtifactStore } from "../../src/artifacts/index.js";

describe("content-addressed artifact store", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("deduplicates equal bytes and detects corruption", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-image-artifacts-"));
    roots.push(root);
    const store = new ArtifactStore(root);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const first = await store.put(png, { mediaType: "image/png", width: 1, height: 1 });
    const second = await store.put(new Uint8Array(png), { mediaType: "image/png", width: 1, height: 1 });
    expect(second).toEqual(first);
    expect(await store.verify(first)).toBe(true);
    await writeFile(first.localPath, Buffer.from("corrupted"));
    await expect(store.read(first)).rejects.toBeInstanceOf(ArtifactCorruptError);
    expect(await store.verify(first)).toBe(false);
  });

  it("writes atomically into a hash-addressed path", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-image-artifacts-"));
    roots.push(root);
    const store = new ArtifactStore(root);
    const ref = await store.put("<svg></svg>", { mediaType: "image/svg+xml" });
    expect(ref.localPath).toContain(join("sha256", ref.sha256.slice(0, 2)));
    expect(await readFile(ref.localPath, "utf8")).toBe("<svg></svg>");
  });
});
