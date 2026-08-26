import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, unlink, type FileHandle } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { assertZipHash } from "./types.js";

export interface ExecutionLockMetadata {
  readonly schemaVersion: 1;
  readonly token: string;
  readonly pid: number;
  readonly createdAt: string;
  readonly zipHash: string;
}

export interface ExecutionLock {
  readonly path: string;
  readonly metadata: ExecutionLockMetadata;
  release(): Promise<void>;
}

export class ExecutionLockAlreadyHeldError extends Error {
  readonly code = "IMPORT_EXECUTION_LOCKED" as const;

  constructor(lockPath: string) {
    super(
      `Another import execution is already using this resume-state path. ` +
        `Confirm that no importer process is running before manually removing the lock: ${lockPath}`,
    );
    this.name = "ExecutionLockAlreadyHeldError";
  }
}

/**
 * Exclusively locks the state file used by one live import. Locks are never
 * treated as stale automatically because an import can legitimately take a
 * long time and deleting a live lock could allow duplicate remote mutations.
 */
export async function acquireExecutionLock(
  statePath: string,
  zipHash: string,
): Promise<ExecutionLock> {
  if (statePath.trim() === "") throw new Error("Import-state path cannot be blank");
  assertZipHash(zipHash);

  const lockPath = `${resolve(statePath)}.execution.lock`;
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });

  let handle: FileHandle;
  try {
    handle = await open(lockPath, "wx", 0o600);
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === "EEXIST") {
      throw new ExecutionLockAlreadyHeldError(lockPath);
    }
    throw error;
  }

  const metadata: ExecutionLockMetadata = {
    schemaVersion: 1,
    token: randomUUID(),
    pid: process.pid,
    createdAt: new Date().toISOString(),
    zipHash: zipHash.toLowerCase(),
  };
  let initialized = false;
  try {
    await handle.writeFile(`${JSON.stringify(metadata, null, 2)}\n`, "utf8");
    await handle.sync();
    initialized = true;
  } finally {
    await handle.close();
    if (!initialized) {
      await removeLockIfOwned(lockPath, metadata.token);
    }
  }

  let released = false;
  return {
    path: lockPath,
    metadata,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      await removeLockIfOwned(lockPath, metadata.token);
    },
  };
}

async function removeLockIfOwned(lockPath: string, token: string): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(lockPath, "utf8");
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === "ENOENT") return;
    throw error;
  }

  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    // A malformed or externally replaced lock is not known to be ours.
    return;
  }
  if (!isRecord(value) || value["token"] !== token) return;

  try {
    await unlink(lockPath);
  } catch (error: unknown) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
