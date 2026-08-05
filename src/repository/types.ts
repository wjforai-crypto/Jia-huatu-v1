/** A content-addressed reference; bytes stay outside project JSON. */
export interface ArtifactRef {
  id: string;
  sha256: string;
  mediaType: string;
  byteLength: number;
  width?: number;
  height?: number;
  localPath: string;
}

export function cloneArtifact(artifact: ArtifactRef): ArtifactRef {
  return { ...artifact };
}
