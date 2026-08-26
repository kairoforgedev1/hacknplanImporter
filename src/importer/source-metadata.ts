import type { SourceWorkItem } from "./types.js";

const SOURCE_METADATA_MARKER = "HacknPlan source metadata (immutable)";

/**
 * Produces the exact destination description used by execution and verification.
 * Source metadata is deliberately opt-in because descriptions are user content.
 */
export function descriptionForImport(
  source: SourceWorkItem,
  appendSourceMetadata: boolean,
): string {
  if (!appendSourceMetadata) return source.description;

  const metadata = [
    SOURCE_METADATA_MARKER,
    `Source WorkItemId: ${String(source.id)}`,
    `CreationDate: ${source.creationDate ?? "not present"}`,
    `UpdateDate: ${source.updateDate ?? "not present"}`,
    `CompletionDate: ${source.completionDate ?? "not present"}`,
  ].join("\n");
  if (source.description === "") return metadata;
  return `${source.description}${source.description.endsWith("\n") ? "\n" : "\n\n"}${metadata}`;
}

export function hasSourceMetadataMarker(value: string): boolean {
  return value.includes(SOURCE_METADATA_MARKER);
}
