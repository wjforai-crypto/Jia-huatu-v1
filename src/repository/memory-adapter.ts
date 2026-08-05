import type { ProjectEvent, ProjectRepository, ProjectSnapshot } from "../studio-kernel/interface/types.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** In-memory repository used by interface and recovery tests. */
export class MemoryProjectRepositoryAdapter implements ProjectRepository {
  private readonly snapshots = new Map<string, ProjectSnapshot>();
  private readonly events = new Map<string, ProjectEvent[]>();

  async create(snapshot: ProjectSnapshot, event?: ProjectEvent): Promise<ProjectSnapshot> {
    if (this.snapshots.has(snapshot.id)) {
      throw new Error(`Project ${snapshot.id} already exists.`);
    }
    this.snapshots.set(snapshot.id, clone(snapshot));
    this.events.set(snapshot.id, event ? [clone(event)] : []);
    return clone(snapshot);
  }

  async get(projectId: string): Promise<ProjectSnapshot | null> {
    const snapshot = this.snapshots.get(projectId);
    return snapshot ? clone(snapshot) : null;
  }

  async save(snapshot: ProjectSnapshot, event?: ProjectEvent): Promise<ProjectSnapshot> {
    if (!this.snapshots.has(snapshot.id)) {
      throw new Error(`Project ${snapshot.id} was not found.`);
    }
    this.snapshots.set(snapshot.id, clone(snapshot));
    if (event) await this.appendEvent(snapshot.id, event);
    return clone(snapshot);
  }

  async appendEvent(projectId: string, event: ProjectEvent): Promise<void> {
    if (!this.snapshots.has(projectId)) {
      throw new Error(`Project ${projectId} was not found.`);
    }
    const events = this.events.get(projectId) ?? [];
    events.push(clone(event));
    this.events.set(projectId, events);
  }

  async list(): Promise<ProjectSnapshot[]> {
    return [...this.snapshots.values()]
      .map((snapshot) => clone(snapshot))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getEvents(projectId: string): Promise<ProjectEvent[]> {
    return clone(this.events.get(projectId) ?? []);
  }

  async clear(): Promise<void> {
    this.snapshots.clear();
    this.events.clear();
  }
}

export { MemoryProjectRepositoryAdapter as MemoryRepositoryAdapter };

export default MemoryProjectRepositoryAdapter;
