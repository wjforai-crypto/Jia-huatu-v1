import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface ProjectRevision {
  id: string;
  createdAt: string;
  type: "composition" | "generation" | "edit-request" | "image";
  summary: string;
  payload: Record<string, unknown>;
}

export interface VisualProject {
  id: string;
  title: string;
  prompt: string;
  createdAt: string;
  updatedAt: string;
  composition: Record<string, unknown>;
  sourceImagePath?: string;
  revisions: ProjectRevision[];
}

export interface CreateProjectInput {
  title: string;
  prompt: string;
  composition: Record<string, unknown>;
  sourceImagePath?: string;
}

export class ProjectStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private projectPath(id: string) {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error("Invalid project id.");
    return join(this.root, "projects", `${id}.json`);
  }

  async create(input: CreateProjectInput): Promise<VisualProject> {
    const now = new Date().toISOString();
    const project: VisualProject = {
      id: randomUUID(),
      title: input.title.trim() || "未命名视觉项目",
      prompt: input.prompt.trim(),
      createdAt: now,
      updatedAt: now,
      composition: input.composition,
      revisions: [],
      ...(input.sourceImagePath ? { sourceImagePath: input.sourceImagePath } : {}),
    };
    await this.write(project);
    return project;
  }

  async get(id: string): Promise<VisualProject | null> {
    try {
      const content = await readFile(this.projectPath(id), "utf8");
      return JSON.parse(content) as VisualProject;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async list(): Promise<VisualProject[]> {
    const directory = join(this.root, "projects");
    await mkdir(directory, { recursive: true });
    const entries = await readdir(directory, { withFileTypes: true });
    const projects = await Promise.all(entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map(async (entry) => JSON.parse(await readFile(join(directory, entry.name), "utf8")) as VisualProject));
    return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async update(id: string, patch: Partial<Pick<VisualProject, "title" | "prompt" | "composition" | "sourceImagePath">>): Promise<VisualProject> {
    const project = await this.get(id);
    if (!project) throw new Error(`Project ${id} was not found.`);
    const updated: VisualProject = { ...project, ...patch, updatedAt: new Date().toISOString() };
    await this.write(updated);
    return updated;
  }

  async addRevision(id: string, revision: Omit<ProjectRevision, "id" | "createdAt">): Promise<VisualProject> {
    const project = await this.get(id);
    if (!project) throw new Error(`Project ${id} was not found.`);
    const updated: VisualProject = {
      ...project,
      updatedAt: new Date().toISOString(),
      revisions: [...project.revisions, { id: randomUUID(), createdAt: new Date().toISOString(), ...revision }],
    };
    await this.write(updated);
    return updated;
  }

  private async write(project: VisualProject) {
    const directory = join(this.root, "projects");
    await mkdir(directory, { recursive: true });
    const target = this.projectPath(project.id);
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(project, null, 2)}\n`, "utf8");
    await rename(temporary, target);
  }
}
