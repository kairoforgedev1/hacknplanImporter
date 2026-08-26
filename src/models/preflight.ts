import type { ExportFileName } from "./export.js";

export type PreflightSeverity = "error" | "warning";

export interface PreflightIssue {
  readonly severity: PreflightSeverity;
  readonly code: string;
  readonly message: string;
  readonly file?: ExportFileName | string;
  /** One-based logical CSV record number, with the header at row 1. */
  readonly row?: number;
  readonly field?: string;
  readonly value?: string | number | boolean | null;
}

export interface PreflightCounts {
  readonly projects: number;
  readonly boards: number;
  readonly milestones: number;
  readonly projectUsers: number;
  readonly workItems: number;
  readonly subtasks: number;
  readonly workItemAssignments: number;
  readonly dependencies: number;
  readonly workItemTags: number;
  readonly worklogs: number;
  readonly categories: number;
  readonly tags: number;
  readonly designElementTypes: number;
  readonly stages: number;
  readonly importanceLevels: number;
  readonly backlogWorkItems: number;
  readonly attachmentPlaceholderWorkItems: number;
  readonly attachmentPlaceholderReferences: number;
}

export interface PreflightResult {
  readonly ok: boolean;
  readonly sourceProjectId: number | null;
  readonly counts: PreflightCounts;
  readonly issues: readonly PreflightIssue[];
  readonly errors: readonly PreflightIssue[];
  readonly warnings: readonly PreflightIssue[];
}

export interface ArchiveEntryMetadata {
  readonly name: string;
  readonly compressedBytes: number;
  readonly uncompressedBytes: number;
}

export interface ArchiveMetadata {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly entries: readonly ArchiveEntryMetadata[];
}
