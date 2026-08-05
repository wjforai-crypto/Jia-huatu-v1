import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FilesystemProjectRepositoryAdapter, MemoryProjectRepositoryAdapter } from "../../src/repository/index.js";
import type { ProjectEvent, ProjectSnapshot } from "../../src/studio-kernel/interface/types.js";

const snapshot: ProjectSnapshot = {
  schemaVersion: 1,
  id: "project-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  projectVersion: 1,
  brief: { prompt: "test" },
  phase: "PlanningComposition",
  current: {},
  activeBranch: "main",
  branchHeads: {},
  revisions: [],
  artifacts: [],
  pendingEffects: [],
  commandResults: {},
};

const event: ProjectEvent = {
  id: "event-1",
  projectId: snapshot.id,
  projectVersion: 1,
  commandId: "create",
  type: "ProjectCreated",
  createdAt: snapshot.createdAt,
  payload: {},
};

describe("repository adapters", () => {
  it.each(["memory", "filesystem"]) ("persists snapshots and events (%s)", async (kind) => {
    const root = kind === "filesystem" ? await mkdtemp(join(tmpdir(), "visual-image-studio-repo-")) : undefined;
    try {
      const repository = kind === "filesystem"
        ? new FilesystemProjectRepositoryAdapter(root ?? "")
        : new MemoryProjectRepositoryAdapter();
      await repository.create(snapshot, event);
      const loaded = await repository.get(snapshot.id);
      expect(loaded).toEqual(snapshot);
      await repository.save({ ...snapshot, projectVersion: 2, updatedAt: "2026-01-01T00:00:01.000Z" }, { ...event, id: "event-2", projectVersion: 2 });
      expect((await repository.list())[0]?.projectVersion).toBe(2);
      if (kind === "filesystem") {
        const content = await readFile(join(root ?? "", "projects", snapshot.id, "events.ndjson"), "utf8");
        expect(content.split(/\r?\n/).filter(Boolean)).toHaveLength(2);
      }
    } finally {
      if (root) await rm(root, { recursive: true, force: true });
    }
  });
});
