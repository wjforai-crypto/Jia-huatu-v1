import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";

export interface ArtifactRef {
  id: string;
  sha256: string;
  mediaType: string;
  byteLength: number;
  width?: number;
  height?: number;
  localPath: string;
}

export interface ArtifactMetadata {
  mediaType: string;
  width?: number;
  height?: number;
  /** Optional extension override for a custom but valid MIME type. */
  extension?: string;
}

export interface ArtifactStoreOptions {
  maxBytes?: number;
  allowedMediaTypes?: readonly string[];
}

export interface ArtifactValidationResult {
  valid: boolean;
  errors: string[];
}

export class ArtifactValidationError extends Error {
  readonly code = "ARTIFACT_INVALID";
  readonly errors: string[];

  constructor(errors: string[]) {
    super(errors.join("; ") || "Invalid artifact.");
    this.name = "ArtifactValidationError";
    this.errors = errors;
  }
}

export class ArtifactCorruptError extends Error {
  readonly code = "ARTIFACT_CORRUPT";

  constructor(message: string) {
    super(message);
    this.name = "ArtifactCorruptError";
  }
}

export const DEFAULT_ARTIFACT_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "application/json",
  "application/octet-stream",
] as const;

const EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "application/json": ".json",
  "application/octet-stream": ".bin",
};

const HASH_PATTERN = /^[a-f0-9]{64}$/;
const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

export function sha256Bytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function asBytes(value: Uint8Array | string): Uint8Array {
  return typeof value === "string" ? new TextEncoder().encode(value) : value;
}

function extensionFor(metadata: ArtifactMetadata): string {
  const supplied = metadata.extension?.trim();
  if (supplied) {
    const normalized = supplied.startsWith(".") ? supplied : `.${supplied}`;
    if (!/^\.[a-z0-9]{1,12}$/i.test(normalized)) throw new ArtifactValidationError(["extension is invalid"]);
    return normalized.toLowerCase();
  }
  return EXTENSIONS[metadata.mediaType] ?? ".bin";
}

function bytesStartWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value);
}

function isImageSignatureValid(bytes: Uint8Array, mediaType: string): boolean {
  if (mediaType === "image/png") return bytesStartWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mediaType === "image/jpeg") return bytesStartWith(bytes, [0xff, 0xd8, 0xff]);
  if (mediaType === "image/gif") return bytesStartWith(bytes, [0x47, 0x49, 0x46, 0x38]);
  if (mediaType === "image/webp") return bytesStartWith(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes.slice(8, 12).every((value, index) => value === [0x57, 0x45, 0x42, 0x50][index]);
  return true;
}

export function validateArtifactBytes(bytes: Uint8Array, metadata: ArtifactMetadata, options: ArtifactStoreOptions = {}): ArtifactValidationResult {
  const errors: string[] = [];
  if (!(bytes instanceof Uint8Array) || bytes.byteLength <= 0) errors.push("artifact bytes must not be empty");
  if (!metadata || typeof metadata.mediaType !== "string" || !MIME_PATTERN.test(metadata.mediaType)) errors.push("mediaType must be a valid MIME type");
  const allowed = options.allowedMediaTypes ?? DEFAULT_ARTIFACT_MEDIA_TYPES;
  if (typeof metadata?.mediaType === "string" && !allowed.includes(metadata.mediaType)) errors.push(`mediaType is not allowed: ${metadata.mediaType}`);
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  if (bytes.byteLength > maxBytes) errors.push(`artifact exceeds maximum size of ${maxBytes} bytes`);
  for (const key of ["width", "height"] as const) {
    const value = metadata?.[key];
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) errors.push(`${key} must be a positive integer when supplied`);
  }
  if (bytes.byteLength > 0 && typeof metadata?.mediaType === "string" && metadata.mediaType.startsWith("image/") && !isImageSignatureValid(bytes, metadata.mediaType)) errors.push(`bytes do not match ${metadata.mediaType}`);
  if (metadata?.mediaType === "image/svg+xml" && bytes.byteLength > 0) {
    const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "").trimStart();
    if (!/^<svg(?:\s|>)/i.test(text)) errors.push("SVG artifact must begin with an <svg> element");
  }
  return { valid: errors.length === 0, errors };
}

export function validateArtifactRef(ref: ArtifactRef, options: Pick<ArtifactStoreOptions, "maxBytes" | "allowedMediaTypes"> = {}): ArtifactValidationResult {
  const errors: string[] = [];
  if (!ref || typeof ref !== "object") return { valid: false, errors: ["artifact ref must be an object"] };
  if (typeof ref.id !== "string" || !ref.id) errors.push("id is required");
  if (typeof ref.sha256 !== "string" || !HASH_PATTERN.test(ref.sha256)) errors.push("sha256 must be a lowercase SHA-256 digest");
  if (typeof ref.mediaType !== "string" || !MIME_PATTERN.test(ref.mediaType)) errors.push("mediaType must be a valid MIME type");
  const allowed = options.allowedMediaTypes ?? DEFAULT_ARTIFACT_MEDIA_TYPES;
  if (typeof ref.mediaType === "string" && !allowed.includes(ref.mediaType)) errors.push(`mediaType is not allowed: ${ref.mediaType}`);
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  if (!Number.isInteger(ref.byteLength) || ref.byteLength <= 0 || ref.byteLength > maxBytes) errors.push("byteLength is outside the allowed range");
  if (ref.width !== undefined && (!Number.isInteger(ref.width) || ref.width <= 0)) errors.push("width must be a positive integer");
  if (ref.height !== undefined && (!Number.isInteger(ref.height) || ref.height <= 0)) errors.push("height must be a positive integer");
  if (typeof ref.localPath !== "string" || !ref.localPath) errors.push("localPath is required");
  return { valid: errors.length === 0, errors };
}

function refFor(root: string, hash: string, metadata: ArtifactMetadata, byteLength: number): ArtifactRef {
  const extension = extensionFor(metadata);
  const localPath = join(root, "sha256", hash.slice(0, 2), `${hash}${extension}`);
  return {
    id: `artifact-${hash}`,
    sha256: hash,
    mediaType: metadata.mediaType,
    byteLength,
    ...(metadata.width !== undefined ? { width: metadata.width } : {}),
    ...(metadata.height !== undefined ? { height: metadata.height } : {}),
    localPath,
  };
}

/** Content-addressed, atomic artifact storage for image/mask/overlay/SVG files. */
export class ArtifactStore {
  readonly root: string;
  readonly options: ArtifactStoreOptions;

  constructor(root: string, options: ArtifactStoreOptions = {}) {
    if (!root.trim()) throw new Error("Artifact store root is required.");
    this.root = resolve(root);
    this.options = { ...options };
  }

  pathFor(ref: Pick<ArtifactRef, "sha256" | "mediaType">): string {
    if (!HASH_PATTERN.test(ref.sha256)) throw new ArtifactValidationError(["sha256 is invalid"]);
    const extension = extensionFor({ mediaType: ref.mediaType });
    return join(this.root, "sha256", ref.sha256.slice(0, 2), `${ref.sha256}${extension}`);
  }

  async put(value: Uint8Array | string, metadata: ArtifactMetadata): Promise<ArtifactRef> {
    const bytes = asBytes(value);
    const validation = validateArtifactBytes(bytes, metadata, this.options);
    if (!validation.valid) throw new ArtifactValidationError(validation.errors);
    const hash = sha256Bytes(bytes);
    const reference = refFor(this.root, hash, metadata, bytes.byteLength);
    const target = this.pathFor(reference);
    await mkdir(dirname(target), { recursive: true });
    try {
      const existing = await readFile(target);
      if (sha256Bytes(existing) !== hash || existing.byteLength !== bytes.byteLength) throw new ArtifactCorruptError(`Existing artifact is corrupt: ${target}`);
      return reference;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof ArtifactCorruptError)) throw error;
      if (error instanceof ArtifactCorruptError) throw error;
    }
    const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes, { flag: "wx" });
      try {
        await rename(temporary, target);
      } catch (error) {
        // Another writer may have won the race. Verify its bytes before accepting it.
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" && (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        const existing = await readFile(target);
        if (sha256Bytes(existing) !== hash || existing.byteLength !== bytes.byteLength) throw new ArtifactCorruptError(`Existing artifact is corrupt: ${target}`);
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    return reference;
  }

  async putBytes(value: Uint8Array | string, metadata: ArtifactMetadata): Promise<ArtifactRef> {
    return this.put(value, metadata);
  }

  async putFile(filePath: string, metadata: ArtifactMetadata): Promise<ArtifactRef> {
    const bytes = await readFile(filePath);
    return this.put(bytes, metadata);
  }

  async read(ref: ArtifactRef): Promise<Buffer> {
    const validation = validateArtifactRef(ref, this.options);
    if (!validation.valid) throw new ArtifactValidationError(validation.errors);
    const target = this.pathFor(ref);
    try {
      const bytes = await readFile(target);
      if (bytes.byteLength !== ref.byteLength || sha256Bytes(bytes) !== ref.sha256) throw new ArtifactCorruptError(`Artifact content hash or size mismatch: ${target}`);
      return bytes;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ArtifactCorruptError(`Artifact is missing: ${target}`);
      throw error;
    }
  }

  async verify(ref: ArtifactRef): Promise<boolean> {
    try {
      await this.read(ref);
      return true;
    } catch {
      return false;
    }
  }

  async has(ref: ArtifactRef): Promise<boolean> {
    try {
      const info = await stat(this.pathFor(ref));
      return info.isFile();
    } catch {
      return false;
    }
  }

  async resolve(ref: ArtifactRef): Promise<string> {
    await this.read(ref);
    return this.pathFor(ref);
  }
}

export const ContentAddressedArtifactStore = ArtifactStore;

export async function verifyArtifact(ref: ArtifactRef, root: string, options: ArtifactStoreOptions = {}): Promise<boolean> {
  return new ArtifactStore(root, options).verify(ref);
}

export function isArtifactPathInsideStore(root: string, target: string): boolean {
  const relativePath = relative(resolve(root), resolve(target));
  return relativePath === "" || (!relativePath.startsWith("..") && !relativePath.includes(":"));
}
