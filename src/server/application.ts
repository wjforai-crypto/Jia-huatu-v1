import { join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import type { ArtifactStoreOptions } from "../artifacts/index.js";
import { ArtifactStore } from "../artifacts/index.js";
import type { ProjectRepository } from "../studio-kernel/index.js";
import { FilesystemProjectRepositoryAdapter } from "../repository/index.js";
import type { StudioKernelContract, StudioKernelDependencies } from "../studio-kernel/implementation/studio-kernel.js";
import { StudioKernel } from "../studio-kernel/index.js";

/** Runtime dependencies shared by every server surface. */
export interface ApplicationContextOptions {
  /** Explicit data directory. It is never inferred from the installation directory. */
  dataDir?: string;
  repository?: ProjectRepository;
  artifactStore?: ArtifactStore;
  kernel?: StudioKernelContract;
  artifactStoreOptions?: ArtifactStoreOptions;
  kernelOptions?: StudioKernelDependencies;
}

/** The application-owned domain services used by MCP and local adapters. */
export interface ApplicationContextValue {
  readonly dataRoot: string;
  readonly repository: ProjectRepository;
  readonly kernel: StudioKernelContract;
  readonly artifactStore: ArtifactStore;
}

/**
 * Resolve a data root without writing into the plugin installation directory.
 * PLUGIN_DATA is the host convention; VISUAL_IMAGE_STUDIO_DATA_DIR is retained
 * for the checked-in .mcp.json used by older hosts.
 */
export function resolveApplicationDataRoot(explicit?: string): string {
  const configured = explicit?.trim()
    || process.env.PLUGIN_DATA?.trim()
    || process.env.VISUAL_IMAGE_STUDIO_DATA_DIR?.trim();
  if (configured) return resolve(configured);

  // LOCALAPPDATA is preferable on Windows. The homedir fallback is useful in
  // containers, while tmpdir keeps a non-writable home from breaking startup.
  const platformRoot = process.env.LOCALAPPDATA?.trim();
  if (platformRoot) return resolve(join(platformRoot, "VisualImageStudio", "data"));
  try {
    const home = homedir();
    if (home) return resolve(join(home, ".visual-image-studio", "data"));
  } catch {
    // Fall through to a process-local directory when the home directory is unavailable.
  }
  return resolve(join(tmpdir(), "visual-image-studio-data"));
}

/** Construct the default filesystem-backed application context. */
export class ApplicationContext implements ApplicationContextValue {
  readonly dataRoot: string;
  readonly repository: ProjectRepository;
  readonly kernel: StudioKernelContract;
  readonly artifactStore: ArtifactStore;

  constructor(options: ApplicationContextOptions = {}) {
    this.dataRoot = resolveApplicationDataRoot(options.dataDir);
    this.repository = options.repository ?? new FilesystemProjectRepositoryAdapter(this.dataRoot);
    this.artifactStore = options.artifactStore ?? new ArtifactStore(join(this.dataRoot, "artifacts"), options.artifactStoreOptions);
    this.kernel = options.kernel ?? new StudioKernel({
      ...(options.kernelOptions ?? {}),
      repository: this.repository,
    });
  }
}

export function createApplicationContext(options: ApplicationContextOptions = {}): ApplicationContext {
  return new ApplicationContext(options);
}
