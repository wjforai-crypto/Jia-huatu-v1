import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectEvent, ProjectRepository, ProjectSnapshot } from "../studio-kernel/interface/types.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function safeProjectId(projectId: string): void {
  if (!/^[A-Za-z0-9-]+$/.test(projectId)) {
    throw new Error("Invalid project id.");
  }
}

/** Filesystem repository. Snapshot and event log replacements are temp+rename atomic writes. */
export class FilesystemProjectRepositoryAdapter implements ProjectRepository {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private projectDirectory(projectId: string): string {
    safeProjectId(projectId);
    return join(this.root, "projects", projectId);
  }

  private snapshotPath(projectId: string): string {
    return join(this.projectDirectory(projectId), "snapshot.json");
  }

  private eventsPath(projectId: string): string {
    return join(this.projectDirectory(projectId), "events.ndjson");
  }

  private async atomicWrite(path: string, content: string): Promise<void> {
    const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, content, "utf8");
    await rename(temporary, path);
  }

  private async writeSnapshot(snapshot: ProjectSnapshot): Promise<void> {
    const directory = this.projectDirectory(snapshot.id);
    await mkdir(join(directory, "recovery"), { recursive: true });
    await this.atomicWrite(this.snapshotPath(snapshot.id), `${JSON.stringify(snapshot, null, 2)}\n`);
  }

  private async writeEvents(projectId: string, events: ProjectEvent[]): Promise<void> {
    await this.atomicWrite(
      this.eventsPath(projectId),
      events.map((event) => JSON.stringify(event)).join("\n") + (events.length ? "\n" : ""),
    );
  }

  private async readEvents(projectId: string): Promise<ProjectEvent[]> {
    try {
      const content = await readFile(this.eventsPath(projectId), "utf8");
      return content
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as ProjectEvent);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async create(snapshot: ProjectSnapshot, event?: ProjectEvent): Promise<ProjectSnapshot> {
    const directory = this.projectDirectory(snapshot.id);
    await mkdir(join(this.root, "projects"), { recursive: true });
    await mkdir(directory, { recursive: false }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(`Project ${snapshot.id} already exists.`);
      }
      throw error;
    });
    await mkdir(join(directory, "recovery"), { recursive: true });
    await this.writeSnapshot(snapshot);
    await this.writeEvents(snapshot.id, event ? [event] : []);
    return clone(snapshot);
  }

  async get(projectId: string): Promise<ProjectSnapshot | null> {
    try {
      const content = await readFile(this.snapshotPath(projectId), "utf8");
      return clone(JSON.parse(content) as ProjectSnapshot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async save(snapshot: ProjectSnapshot, event?: ProjectEvent): Promise<ProjectSnapshot> {
    const existing = await this.get(snapshot.id);
    if (!existing) throw new Error(`Project ${snapshot.id} was not found.`);
    await this.writeSnapshot(snapshot);
    if (event) {
      const events = await this.readEvents(snapshot.id);
      events.push(event);
      await this.writeEvents(snapshot.id, events);
    }
    return clone(snapshot);
  }

  async appendEvent(projectId: string, event: ProjectEvent): Promise<void> {
    const existing = await this.get(projectId);
    if (!existing) throw new Error(`Project ${projectId} was not found.`);
    const events = await this.readEvents(projectId);
    events.push(event);
    await this.writeEvents(projectId, events);
  }

  async list(): Promise<ProjectSnapshot[]> {
    const projectsRoot = join(this.root, "projects");
    await mkdir(projectsRoot, { recursive: true });
    const entries = await readdir(projectsRoot, { withFileTypes: true });
    const snapshots = await Promise.all(entries
      .filter((entry) => entry.isDirectory() && /^[A-Za-z0-9-]+$/.test(entry.name))
      .map(async (entry) => this.get(entry.name)));
    return snapshots
      .filter((snapshot): snapshot is ProjectSnapshot => snapshot !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getEvents(projectId: string): Promise<ProjectEvent[]> {
    const existing = await this.get(projectId);
    if (!existing) return [];
    return clone(await this.readEvents(projectId));
  }
}

export { FilesystemProjectRepositoryAdapter as FilesystemRepositoryAdapter };

export default FilesystemProjectRepositoryAdapter;
