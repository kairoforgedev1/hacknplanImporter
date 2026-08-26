import { mkdtemp, readFile, rm, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ExecutionLockAlreadyHeldError,
  acquireExecutionLock,
  type ExecutionLockMetadata,
} from "../src/state/index.js";

const directories: string[] = [];
const HASH = "e".repeat(64);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("import execution lock", () => {
  it("creates an exclusive state-path lock with diagnostic metadata", async () => {
    const directory = await temporaryDirectory();
    const statePath = join(directory, "nested", "resume.json");
    const lock = await acquireExecutionLock(statePath, HASH);

    expect(lock.path).toBe(`${statePath}.execution.lock`);
    const metadata = JSON.parse(await readFile(lock.path, "utf8")) as ExecutionLockMetadata;
    expect(metadata).toEqual(lock.metadata);
    expect(metadata).toMatchObject({
      schemaVersion: 1,
      pid: process.pid,
      zipHash: HASH,
    });
    expect(metadata.token).toMatch(/^[0-9a-f-]{36}$/u);
    expect(Number.isNaN(Date.parse(metadata.createdAt))).toBe(false);

    if (process.platform !== "win32") {
      expect((await stat(dirname(lock.path))).mode & 0o777).toBe(0o700);
      expect((await stat(lock.path)).mode & 0o777).toBe(0o600);
    }

    await lock.release();
    await expect(stat(lock.path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a second holder without deleting or replacing the existing lock", async () => {
    const directory = await temporaryDirectory();
    const statePath = join(directory, "resume.json");
    const first = await acquireExecutionLock(statePath, HASH);
    const original = await readFile(first.path, "utf8");

    await expect(acquireExecutionLock(statePath, HASH)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ExecutionLockAlreadyHeldError &&
        error.code === "IMPORT_EXECUTION_LOCKED" &&
        error.message.includes("Confirm that no importer process is running"),
    );
    expect(await readFile(first.path, "utf8")).toBe(original);

    await first.release();
    const next = await acquireExecutionLock(statePath, HASH);
    await next.release();
  });

  it("does not let an old holder remove a replacement lock", async () => {
    const directory = await temporaryDirectory();
    const statePath = join(directory, "resume.json");
    const oldLock = await acquireExecutionLock(statePath, HASH);

    // Simulate an operator removing a confirmed-stale lock and a new process
    // acquiring the same path before the old holder tries to release it.
    await unlink(oldLock.path);
    const replacement = await acquireExecutionLock(statePath, HASH);

    await oldLock.release();
    const remaining = JSON.parse(await readFile(replacement.path, "utf8")) as ExecutionLockMetadata;
    expect(remaining.token).toBe(replacement.metadata.token);

    await replacement.release();
  });
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "hacknplan-execution-lock-test-"));
  directories.push(directory);
  return directory;
}
