import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import {
  IMPORT_PHASES,
  IMPORT_STATE_SCHEMA_VERSION,
  assertZipHash,
  type ImportState,
  type ImportStateStore,
} from "./types.js";

export class JsonImportStateStore implements ImportStateStore {
  readonly directory: string;

  constructor(directory = ".import-state") {
    this.directory = resolve(directory);
  }

  pathForHash(zipHash: string): string {
    assertZipHash(zipHash);
    return join(this.directory, `${zipHash.toLowerCase()}.json`);
  }

  async load(zipHash: string): Promise<ImportState | undefined> {
    const path = this.pathForHash(zipHash);
    const state = await readState(path);
    if (state !== undefined) assertRequestedHash(state, zipHash);
    return state;
  }

  async save(state: ImportState): Promise<void> {
    const destination = this.pathForHash(state.zipHash);
    await saveState(destination, state);
  }
}

/** Atomic state store for the CLI's explicit `--state <path>` form. */
export class JsonFileImportStateStore implements ImportStateStore {
  readonly path: string;

  constructor(path: string) {
    if (path.trim() === "") throw new Error("Import-state path cannot be blank");
    this.path = resolve(path);
  }

  pathForHash(zipHash: string): string {
    assertZipHash(zipHash);
    return this.path;
  }

  async load(zipHash: string): Promise<ImportState | undefined> {
    assertZipHash(zipHash);
    const state = await readState(this.path);
    if (state !== undefined) assertRequestedHash(state, zipHash);
    return state;
  }

  async save(state: ImportState): Promise<void> {
    const existing = await readState(this.path);
    if (existing !== undefined && existing.zipHash.toLowerCase() !== state.zipHash.toLowerCase()) {
      throw new Error("Refusing to overwrite an explicit import-state file for a different ZIP archive");
    }
    await saveState(this.path, state);
  }
}

/** Loads and validates one explicit state file when its archive hash is not known yet. */
export async function readImportStateFile(path: string): Promise<ImportState> {
  if (path.trim() === "") throw new Error("Import-state path cannot be blank");
  const resolvedPath = resolve(path);
  const state = await readState(resolvedPath);
  if (state === undefined) {
    throw new Error(`Import-state file was not found: ${resolvedPath}`);
  }
  return state;
}

export class MemoryImportStateStore implements ImportStateStore {
  readonly states = new Map<string, ImportState>();

  async load(zipHash: string): Promise<ImportState | undefined> {
    const state = this.states.get(zipHash.toLowerCase());
    return state === undefined ? undefined : structuredClone(state);
  }

  async save(state: ImportState): Promise<void> {
    state.updatedAt = new Date().toISOString();
    this.states.set(state.zipHash.toLowerCase(), structuredClone(state));
  }
}

function assertImportStateShape(value: unknown): asserts value is ImportState {
  if (!isRecord(value)) {
    throw new Error("Import-state file does not contain an object");
  }
  const candidate = value as Partial<ImportState>;
  if (
    candidate.schemaVersion !== IMPORT_STATE_SCHEMA_VERSION ||
    typeof candidate.zipHash !== "string" ||
    typeof candidate.toolVersion !== "string" ||
    !isPositiveSafeInteger(candidate.sourceProjectId) ||
    typeof candidate.destinationCreatedByImporter !== "boolean" ||
    !isRecord(candidate.mappings) ||
    !isRecord(candidate.operations) ||
    !Array.isArray(candidate.failures) ||
    typeof candidate.createdAt !== "string" ||
    typeof candidate.updatedAt !== "string" ||
    !Array.isArray(candidate.completedPhases)
  ) {
    throw new Error("Import-state file is malformed or has an unsupported schema");
  }
  assertZipHash(candidate.zipHash);
  if (
    candidate.destinationProjectId !== undefined &&
    !isPositiveSafeInteger(candidate.destinationProjectId)
  ) {
    throw new Error("Import-state destination project ID is invalid");
  }
  if (candidate.projectCreationAttempt !== undefined) {
    const attempt = candidate.projectCreationAttempt;
    if (
      !isRecord(attempt) ||
      typeof attempt["attemptId"] !== "string" ||
      attempt["attemptId"].trim() === "" ||
      typeof attempt["projectName"] !== "string" ||
      attempt["projectName"].trim() === "" ||
      typeof attempt["startedAt"] !== "string" ||
      (attempt["status"] !== "pending" && attempt["status"] !== "ambiguous") ||
      (attempt["ambiguousAt"] !== undefined && typeof attempt["ambiguousAt"] !== "string") ||
      (attempt["lastError"] !== undefined && typeof attempt["lastError"] !== "string")
    ) {
      throw new Error("Import-state project-creation attempt is malformed");
    }
    if (candidate.destinationProjectId !== undefined) {
      throw new Error(
        "Import-state cannot contain both a destination project ID and an unresolved project-creation attempt",
      );
    }
  }
  for (const kind of [
    "project",
    "milestones",
    "boards",
    "users",
    "workItems",
    "categories",
    "stages",
    "importanceLevels",
    "tags",
    "subtasks",
    "attachments",
  ] as const) {
    const mapping = candidate.mappings[kind];
    const validMappingId = kind === "categories" ? isNonzeroSafeInteger : isPositiveSafeInteger;
    if (!isRecord(mapping) || Object.values(mapping).some((id) => !validMappingId(id))) {
      throw new Error(`Import-state ${kind} mappings are malformed`);
    }
  }
  for (const operation of [
    "invitations",
    "stages",
    "assignments",
    "parents",
    "workItemTags",
    "dependencies",
  ] as const) {
    const values = candidate.operations[operation];
    if (!isRecord(values) || Object.values(values).some((completed) => completed !== true)) {
      throw new Error(`Import-state ${operation} operations are malformed`);
    }
  }
  const completedPhases = candidate.completedPhases;
  if (
    completedPhases.some(
      (phase) => typeof phase !== "string" || !IMPORT_PHASES.includes(phase as never),
    ) ||
    new Set(completedPhases).size !== completedPhases.length
  ) {
    throw new Error("Import-state completed phases are malformed");
  }
  if (
    candidate.failures.some(
      (failure) =>
        !isRecord(failure) ||
        typeof failure["phase"] !== "string" ||
        !IMPORT_PHASES.includes(failure["phase"] as never) ||
        typeof failure["operation"] !== "string" ||
        (failure["sourceId"] !== undefined && typeof failure["sourceId"] !== "string") ||
        typeof failure["message"] !== "string" ||
        typeof failure["recoverable"] !== "boolean" ||
        typeof failure["occurredAt"] !== "string",
    )
  ) {
    throw new Error("Import-state failure records are malformed");
  }
  if (
    candidate.appendSourceMetadata !== undefined &&
    typeof candidate.appendSourceMetadata !== "boolean"
  ) {
    throw new Error("Import-state append-source-metadata setting is malformed");
  }
  if (
    candidate.sourceSnapshot !== undefined &&
    (!isRecord(candidate.sourceSnapshot) ||
      typeof candidate.sourceSnapshot.zipHash !== "string" ||
      !isRecord(candidate.sourceSnapshot.sourceProject) ||
      candidate.sourceSnapshot.sourceProject.id !== candidate.sourceProjectId ||
      candidate.sourceSnapshot.zipHash.toLowerCase() !== candidate.zipHash.toLowerCase() ||
      ([
        "milestones",
        "boards",
        "users",
        "categories",
        "stages",
        "importanceLevels",
        "workItems",
        "assignments",
        "subtasks",
        "tags",
        "workItemTags",
        "dependencies",
        "attachmentPlaceholders",
      ] as const).some((key) => !Array.isArray(candidate.sourceSnapshot?.[key])))
  ) {
    throw new Error("Import-state source snapshot is malformed or inconsistent");
  }
  const sourceFeatureCounts = candidate.sourceSnapshot?.sourceFeatureCounts;
  if (
    sourceFeatureCounts !== undefined &&
    (!isRecord(sourceFeatureCounts) ||
      !isNonnegativeSafeInteger(sourceFeatureCounts["worklogs"]) ||
      !isNonnegativeSafeInteger(sourceFeatureCounts["designElementTypes"]))
  ) {
    throw new Error("Import-state source feature counts are malformed");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonzeroSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value !== 0;
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function readState(path: string): Promise<ImportState | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  assertImportStateShape(parsed);
  return parsed;
}

function assertRequestedHash(state: ImportState, zipHash: string): void {
  if (state.zipHash.toLowerCase() !== zipHash.toLowerCase()) {
    throw new Error("Import state belongs to a different ZIP archive");
  }
}

async function saveState(destination: string, state: ImportState): Promise<void> {
  assertZipHash(state.zipHash);
  state.updatedAt = new Date().toISOString();
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });

  const temporary = join(
    dirname(destination),
    `.${state.zipHash.toLowerCase()}.${process.pid}.${randomUUID()}.tmp`,
  );
  const handle = await open(temporary, "wx", 0o600);
  let renamed = false;
  try {
    await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    await replaceStateAtomically(temporary, destination);
    renamed = true;
  } finally {
    try {
      await handle.close();
    } catch {
      // It was already closed before rename.
    }
    if (!renamed) {
      try {
        await unlink(temporary);
      } catch (error: unknown) {
        if (!isNodeError(error) || error.code !== "ENOENT") throw error;
      }
    }
  }
}

async function replaceStateAtomically(
  temporaryPath: string,
  destinationPath: string,
): Promise<void> {
  try {
    await rename(temporaryPath, destinationPath);
    return;
  } catch (error: unknown) {
    const code = isNodeError(error) ? error.code : undefined;
    if (code !== "EEXIST" && code !== "EPERM") throw error;
  }

  // Windows may refuse to replace an existing file. Preserve the complete old
  // state until the complete new state has reached its final path.
  const backupPath = `${destinationPath}.previous-${randomUUID()}`;
  await rename(destinationPath, backupPath);
  try {
    await rename(temporaryPath, destinationPath);
  } catch (error: unknown) {
    await rename(backupPath, destinationPath);
    throw error;
  }
  await unlink(backupPath);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
