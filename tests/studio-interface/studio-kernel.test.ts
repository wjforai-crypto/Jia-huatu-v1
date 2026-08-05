import { describe, expect, it } from "vitest";
import {
  StudioKernel,
  StudioKernelError,
  type ArtifactRef,
} from "../../src/studio-kernel/index.js";
import { MemoryProjectRepositoryAdapter } from "../../src/repository/index.js";

const artifact: ArtifactRef = {
  id: "artifact-1",
  sha256: "hash-1",
  mediaType: "image/png",
  byteLength: 10,
  width: 900,
  height: 1200,
  localPath: "artifacts/hash-1.png",
};

async function createReadyKernel() {
  const repository = new MemoryProjectRepositoryAdapter();
  const kernel = new StudioKernel(repository, { idFactory: (() => {
    let n = 0;
    return () => `id-${++n}`;
  })() });
  const opened = await kernel.open({ mode: "create", brief: { prompt: "A calm insurance advisor" }, commandId: "create-1" });
  const completed = await kernel.advance({
    projectId: opened.projectId,
    expectedProjectVersion: opened.projectVersion,
    commandId: "complete-1",
    intent: { type: "CompleteEffect", effectId: opened.effect?.id ?? "", composition: { aspectRatio: "3:4", subjects: [] } },
  });
  return { kernel, repository, opened, completed };
}

describe("StudioKernel interface workflow", () => {
  it("runs create -> composition -> generation -> image -> review -> edit -> accepted", async () => {
    const { kernel, opened, completed } = await createReadyKernel();
    expect(opened.next).toBe("PlanComposition");
    expect(completed.phase).toBe("CompositionReady");

    const approved = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: completed.projectVersion,
      commandId: "approve-1",
      intent: { type: "ApproveComposition" },
    });
    expect(approved.next).toBe("GenerateImage");
    const firstImage = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: approved.projectVersion,
      commandId: "record-1",
      intent: { type: "RecordImageArtifact", ...(approved.effect?.id ? { effectId: approved.effect.id } : {}), artifact },
    });
    expect(firstImage.phase).toBe("ImageReady");

    const review = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: firstImage.projectVersion,
      commandId: "review-1",
      intent: { type: "SaveReview", annotationDocument: { shapes: [{ id: "shape-1" }] } },
    });
    expect(review.phase).toBe("ReviewDraft");
    const edit = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: review.projectVersion,
      commandId: "edit-1",
      intent: { type: "RequestImageEdit", instruction: "Remove the background person" },
    });
    expect(edit.next).toBe("EditImage");
    const edited = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: edit.projectVersion,
      commandId: "record-2",
      intent: { type: "RecordImageArtifact", ...(edit.effect?.id ? { effectId: edit.effect.id } : {}), artifact: { ...artifact, id: "artifact-2", sha256: "hash-2" } },
    });
    expect(edited.phase).toBe("ImageReady");
    expect(edited.current.imageRevisionId).not.toBe(firstImage.current.imageRevisionId);
    const accepted = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: edited.projectVersion,
      commandId: "accept-1",
      intent: { type: "AcceptImageRevision" },
    });
    expect(accepted.phase).toBe("Accepted");
    expect(accepted.next).toBe("Completed");
  });

  it("is idempotent by commandId and rejects stale project versions", async () => {
    const { kernel, opened, completed } = await createReadyKernel();
    const duplicate = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: 999,
      commandId: "complete-1",
      intent: { type: "CompleteEffect", effectId: "wrong", composition: {} },
    });
    expect(duplicate.projectVersion).toBe(completed.projectVersion);
    await expect(kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: opened.projectVersion,
      commandId: "another-command",
      intent: { type: "ReviseComposition" },
    })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  });

  it("keeps revisions immutable while restore and branch move heads", async () => {
    const { kernel, opened, completed } = await createReadyKernel();
    const approved = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: completed.projectVersion,
      commandId: "approve-1",
      intent: { type: "ApproveComposition" },
    });
    const image = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: approved.projectVersion,
      commandId: "record-1",
      intent: { type: "RecordImageArtifact", artifact, ...(approved.effect?.id ? { effectId: approved.effect.id } : {}) },
    });
    const readBefore = await kernel.read({ projectId: opened.projectId });
    const branch = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: image.projectVersion,
      commandId: "branch-1",
      intent: { type: "CreateBranch", branch: "alternate" },
    });
    expect(branch.branchHeads?.alternate).toBe(image.current.imageRevisionId);
    const restored = await kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: branch.projectVersion,
      commandId: "restore-1",
      intent: { type: "RestoreRevision", revisionId: readBefore.current.compositionRevisionId ?? "", branch: "alternate" },
    });
    expect(restored.phase).toBe("CompositionReady");
    const readAfter = await kernel.read({ projectId: opened.projectId });
    expect(readAfter.revisions).toHaveLength(readBefore.revisions.length);
    expect(readAfter.branchHeads?.alternate).toBe(readBefore.current.compositionRevisionId);
  });

  it("rejects an expired effect without changing state", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const repository = new MemoryProjectRepositoryAdapter();
    const kernel = new StudioKernel(repository, { effectTtlMs: 10, now: () => now });
    const opened = await kernel.open({ mode: "create", brief: { prompt: "test" }, commandId: "create" });
    now = new Date("2026-01-01T00:00:00.100Z");
    await expect(kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: opened.projectVersion,
      commandId: "complete",
      intent: { type: "CompleteEffect", effectId: opened.effect?.id ?? "", composition: {} },
    })).rejects.toBeInstanceOf(StudioKernelError);
    await expect(kernel.advance({
      projectId: opened.projectId,
      expectedProjectVersion: opened.projectVersion,
      commandId: "complete-2",
      intent: { type: "CompleteEffect", effectId: opened.effect?.id ?? "", composition: {} },
    })).rejects.toMatchObject({ code: "EFFECT_STALE" });
  });
});
