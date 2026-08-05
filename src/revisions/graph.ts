import type { BranchHeads, Revision } from "../studio-kernel/interface/types.js";

function cloneRevision(revision: Revision): Revision {
  return {
    ...revision,
    parentRevisionIds: [...revision.parentRevisionIds],
    artifactIds: [...revision.artifactIds],
    payload: JSON.parse(JSON.stringify(revision.payload)) as Record<string, unknown>,
  };
}

/** Small immutable-DAG helper. The kernel owns persistence and branch policy. */
export class RevisionGraph {
  private readonly revisions = new Map<string, Revision>();
  private readonly heads: BranchHeads = {};

  constructor(revisions: Revision[] = [], heads: BranchHeads = {}) {
    for (const revision of revisions) this.revisions.set(revision.id, cloneRevision(revision));
    Object.assign(this.heads, heads);
  }

  add(revision: Revision): void {
    if (this.revisions.has(revision.id)) throw new Error(`Revision ${revision.id} already exists.`);
    for (const parent of revision.parentRevisionIds) {
      if (!this.revisions.has(parent)) throw new Error(`Parent revision ${parent} was not found.`);
    }
    this.revisions.set(revision.id, cloneRevision(revision));
    this.heads[revision.branch] = revision.id;
  }

  get(revisionId: string): Revision | null {
    const revision = this.revisions.get(revisionId);
    return revision ? cloneRevision(revision) : null;
  }

  has(revisionId: string): boolean {
    return this.revisions.has(revisionId);
  }

  list(): Revision[] {
    return [...this.revisions.values()].map(cloneRevision);
  }

  setHead(branch: string, revisionId: string): void {
    if (!this.revisions.has(revisionId)) throw new Error(`Revision ${revisionId} was not found.`);
    this.heads[branch] = revisionId;
  }

  getHead(branch: string): string | undefined {
    return this.heads[branch];
  }

  getHeads(): BranchHeads {
    return { ...this.heads };
  }

  /** Returns true when candidate is an ancestor of descendant. */
  isAncestor(candidate: string, descendant: string): boolean {
    if (candidate === descendant) return true;
    const seen = new Set<string>();
    const pending = [descendant];
    while (pending.length) {
      const current = pending.pop();
      if (!current || seen.has(current)) continue;
      seen.add(current);
      const revision = this.revisions.get(current);
      if (!revision) continue;
      if (revision.parentRevisionIds.includes(candidate)) return true;
      pending.push(...revision.parentRevisionIds);
    }
    return false;
  }
}

export type { BranchHeads, Revision } from "../studio-kernel/interface/types.js";
