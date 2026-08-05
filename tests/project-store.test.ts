import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectStore } from "../src/core/project-store.js";

describe("project persistence seam", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("saves, reloads, lists, and versions a visual project", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-image-studio-"));
    roots.push(root);
    const store = new ProjectStore(root);

    const created = await store.create({
      title: "雨夜车站",
      prompt: "雨夜里的保险顾问",
      composition: { aspectRatio: "3:4" },
    });
    await store.addRevision(created.id, {
      type: "edit-request",
      summary: "删除背景路人",
      payload: { annotationCount: 1 },
    });

    const loaded = await store.get(created.id);
    const listed = await store.list();

    expect(loaded?.title).toBe("雨夜车站");
    expect(loaded?.revisions).toHaveLength(1);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(created.id);
  });
});
