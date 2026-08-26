import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readUserMappingFile } from "../src/cli/live-preflight.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function mappingFile(value: unknown): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "hacknplan-user-map-test-"));
  directories.push(directory);
  const path = join(directory, "users.json");
  await writeFile(path, `${JSON.stringify(value)}\n`, "utf8");
  return path;
}

describe("manual user mappings", () => {
  it("accepts the keyed editable report shape without inventing values", async () => {
    const path = await mappingFile({
      "30": {
        sourceUsername: "owner",
        sourceFullName: "Project Owner",
        resolvedEmail: "Owner@Example.invalid",
        destinationUserId: 300,
        status: "mapped",
      },
      "31": {
        sourceUsername: "unresolved",
        resolvedEmail: null,
        destinationUserId: null,
      },
    });

    await expect(readUserMappingFile(path)).resolves.toEqual({
      "30": {
        sourceUsername: "owner",
        sourceFullName: "Project Owner",
        resolvedEmail: "owner@example.invalid",
        destinationUserId: 300,
      },
      "31": {
        sourceUsername: "unresolved",
        resolvedEmail: null,
        destinationUserId: null,
      },
    });
  });

  it("accepts the legacy array report shape and rejects invalid emails", async () => {
    const arrayPath = await mappingFile([
      {
        sourceUserId: 30,
        sourceUsername: "owner",
        resolvedEmail: null,
        destinationUserId: null,
      },
    ]);
    const invalidPath = await mappingFile({
      "30": { resolvedEmail: "not-an-email", destinationUserId: null },
    });

    await expect(readUserMappingFile(arrayPath)).resolves.toEqual({
      "30": {
        sourceUsername: "owner",
        resolvedEmail: null,
        destinationUserId: null,
      },
    });
    await expect(readUserMappingFile(invalidPath)).rejects.toThrow(/invalid email/);
  });
});

