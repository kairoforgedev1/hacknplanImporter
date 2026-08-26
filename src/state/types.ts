import type { ImportDataset } from "../importer/types.js";

export const IMPORT_STATE_SCHEMA_VERSION = 1 as const;

export const IMPORT_PHASES = [
  "target",
  "master-data",
  "users",
  "milestones",
  "boards",
  "work-items",
  "stages",
  "assignments",
  "relationships",
  "attachments",
  "verification",
] as const;

export type ImportPhase = (typeof IMPORT_PHASES)[number];

export type MappingKind =
  | "project"
  | "milestones"
  | "boards"
  | "users"
  | "workItems"
  | "categories"
  | "stages"
  | "importanceLevels"
  | "tags"
  | "subtasks"
  | "attachments";

export type IdMappings = Record<MappingKind, Record<string, number>>;

export interface ImportOperationState {
  invitations: Record<string, true>;
  stages: Record<string, true>;
  assignments: Record<string, true>;
  parents: Record<string, true>;
  workItemTags: Record<string, true>;
  dependencies: Record<string, true>;
}

export interface ImportFailureRecord {
  phase: ImportPhase;
  operation: string;
  sourceId?: string;
  message: string;
  recoverable: boolean;
  occurredAt: string;
}

/**
 * Durable evidence that a create-project request was started without a
 * confirmed destination ID. A persisted pending attempt is also ambiguous:
 * the process may have stopped after the remote service accepted the request.
 */
export interface ProjectCreationAttempt {
  attemptId: string;
  projectName: string;
  startedAt: string;
  status: "pending" | "ambiguous";
  ambiguousAt?: string;
  lastError?: string;
}

export interface ImportState {
  schemaVersion: typeof IMPORT_STATE_SCHEMA_VERSION;
  toolVersion: string;
  zipHash: string;
  sourceProjectId: number;
  destinationProjectId?: number;
  destinationCreatedByImporter: boolean;
  projectCreationAttempt?: ProjectCreationAttempt;
  /** Full normalized source snapshot used by read-only verification without the ZIP. */
  sourceSnapshot?: ImportDataset;
  /** Import-affecting behavior that must remain stable across resumptions. */
  appendSourceMetadata?: boolean;
  mappings: IdMappings;
  operations: ImportOperationState;
  completedPhases: ImportPhase[];
  failures: ImportFailureRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface ImportStateStore {
  load(zipHash: string): Promise<ImportState | undefined>;
  save(state: ImportState): Promise<void>;
  pathForHash?(zipHash: string): string;
}

export function emptyMappings(): IdMappings {
  return {
    project: {},
    milestones: {},
    boards: {},
    users: {},
    workItems: {},
    categories: {},
    stages: {},
    importanceLevels: {},
    tags: {},
    subtasks: {},
    attachments: {},
  };
}

export function emptyOperations(): ImportOperationState {
  return {
    invitations: {},
    stages: {},
    assignments: {},
    parents: {},
    workItemTags: {},
    dependencies: {},
  };
}

export function createImportState(input: {
  zipHash: string;
  sourceProjectId: number;
  toolVersion: string;
  sourceSnapshot?: ImportDataset;
  appendSourceMetadata?: boolean;
  now?: Date;
}): ImportState {
  assertZipHash(input.zipHash);
  const timestamp = (input.now ?? new Date()).toISOString();
  return {
    schemaVersion: IMPORT_STATE_SCHEMA_VERSION,
    toolVersion: input.toolVersion,
    zipHash: input.zipHash.toLowerCase(),
    sourceProjectId: input.sourceProjectId,
    destinationCreatedByImporter: false,
    ...(input.sourceSnapshot === undefined
      ? {}
      : { sourceSnapshot: structuredClone(input.sourceSnapshot) }),
    appendSourceMetadata: input.appendSourceMetadata === true,
    mappings: emptyMappings(),
    operations: emptyOperations(),
    completedPhases: [],
    failures: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function importDatasetFromState(state: ImportState): ImportDataset {
  const snapshot = state.sourceSnapshot;
  if (snapshot === undefined) {
    throw new Error(
      "Import state does not contain a source snapshot; rerun once with the original ZIP to upgrade it",
    );
  }
  if (
    snapshot.zipHash.toLowerCase() !== state.zipHash.toLowerCase() ||
    snapshot.sourceProject.id !== state.sourceProjectId
  ) {
    throw new Error("Import-state source snapshot is inconsistent with its archive identity");
  }
  return structuredClone(snapshot);
}

export function assertZipHash(zipHash: string): void {
  if (!/^[a-f\d]{64}$/iu.test(zipHash)) {
    throw new Error("ZIP hash must be a 64-character SHA-256 hexadecimal string");
  }
}

export function assertStateCompatible(
  state: ImportState,
  expected: { zipHash: string; sourceProjectId: number },
): void {
  if (state.schemaVersion !== IMPORT_STATE_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported import-state schema ${String(state.schemaVersion)}; expected ${String(IMPORT_STATE_SCHEMA_VERSION)}`,
    );
  }
  if (state.zipHash.toLowerCase() !== expected.zipHash.toLowerCase()) {
    throw new Error("Import state belongs to a different ZIP archive");
  }
  if (state.sourceProjectId !== expected.sourceProjectId) {
    throw new Error("Import state belongs to a different source project");
  }
}
