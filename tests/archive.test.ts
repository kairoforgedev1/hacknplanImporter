import { createHash } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { loadExport } from "../src/archive/load-export.js";
import { readZipArchive } from "../src/archive/read-zip.js";
import { makeValidExportArchiveEntries } from "./helpers/export-fixture.js";
import {
  createZipFixture,
  writeTemporaryZip,
  type TemporaryZipFixture,
  type ZipFixtureEntry,
} from "./helpers/zip-fixture.js";

const temporaryFixtures: TemporaryZipFixture[] = [];

async function fixture(entries: readonly ZipFixtureEntry[]): Promise<TemporaryZipFixture> {
  const value = await writeTemporaryZip(entries);
  temporaryFixtures.push(value);
  return value;
}

afterEach(async () => {
  await Promise.all(temporaryFixtures.splice(0).map(async (item) => item.cleanup()));
});

describe("safe ZIP reading", () => {
  it("buffers regular files without extracting them", async () => {
    const zip = await fixture([
      { name: "first.csv", data: "one" },
      { name: "folder/second.csv", data: "two" },
      { name: "empty-directory/" },
    ]);

    const archive = await readZipArchive(zip.path);

    expect(archive.entries.map((entry) => entry.name)).toEqual([
      "first.csv",
      "folder/second.csv",
    ]);
    expect(Buffer.from(archive.byName.get("first.csv")?.bytes ?? []).toString("utf8")).toBe(
      "one",
    );
  });

  it.each([
    ["../outside.csv"],
    ["nested/../../outside.csv"],
    ["/absolute.csv"],
    ["C:/drive.csv"],
    ["folder\\windows.csv"],
  ])("rejects unsafe entry path %s", async (name) => {
    const zip = await fixture([{ name, data: "unsafe" }]);

    await expect(readZipArchive(zip.path)).rejects.toMatchObject({
      code: "ARCHIVE_UNSAFE_PATH",
    });
  });

  it("rejects duplicate names case-insensitively", async () => {
    const zip = await fixture([
      { name: "Data.csv", data: "one" },
      { name: "data.csv", data: "two" },
    ]);

    await expect(readZipArchive(zip.path)).rejects.toMatchObject({
      code: "ARCHIVE_DUPLICATE_ENTRY",
    });
  });

  it("enforces entry-count, per-entry, and total uncompressed limits", async () => {
    const zip = await fixture([
      { name: "one.csv", data: "1234" },
      { name: "two.csv", data: "5678" },
    ]);

    await expect(readZipArchive(zip.path, { maxEntries: 1 })).rejects.toMatchObject({
      code: "ARCHIVE_TOO_MANY_ENTRIES",
    });
    await expect(
      readZipArchive(zip.path, { maxEntryUncompressedBytes: 3 }),
    ).rejects.toMatchObject({ code: "ARCHIVE_ENTRY_TOO_LARGE" });
    await expect(
      readZipArchive(zip.path, { maxTotalUncompressedBytes: 7 }),
    ).rejects.toMatchObject({ code: "ARCHIVE_TOTAL_TOO_LARGE" });
  });

  it("rejects suspicious compression ratios", async () => {
    const zip = await fixture([
      { name: "compressed.csv", data: "A".repeat(16_384), compression: "deflate" },
    ]);

    await expect(readZipArchive(zip.path, { maxCompressionRatio: 5 })).rejects.toMatchObject({
      code: "ARCHIVE_SUSPICIOUS_COMPRESSION_RATIO",
    });
  });

  it("rejects encrypted and symbolic-link entries", async () => {
    const encrypted = await fixture([
      { name: "encrypted.csv", data: "ciphertext", generalPurposeBitFlag: 0x1 },
    ]);
    const symlink = await fixture([
      {
        name: "link.csv",
        data: "target.csv",
        versionMadeBy: 0x0314,
        externalFileAttributes: (0o120777 << 16) >>> 0,
      },
    ]);

    await expect(readZipArchive(encrypted.path)).rejects.toMatchObject({
      code: "ARCHIVE_ENCRYPTED_ENTRY",
    });
    await expect(readZipArchive(symlink.path)).rejects.toMatchObject({
      code: "ARCHIVE_SYMLINK_ENTRY",
    });
  });

  it("validates configured limits", async () => {
    const zip = await fixture([{ name: "file.csv", data: "content" }]);

    await expect(readZipArchive(zip.path, { maxEntries: 0 })).rejects.toMatchObject({
      code: "ARCHIVE_INVALID_LIMIT",
    });
    await expect(
      readZipArchive(zip.path, { maxEntryUncompressedBytes: 1.5 }),
    ).rejects.toMatchObject({ code: "ARCHIVE_INVALID_LIMIT" });
    await expect(readZipArchive(zip.path, { maxArchiveBytes: 10 })).rejects.toMatchObject({
      code: "ARCHIVE_TOO_LARGE",
    });
  });

  it("normalizes filesystem failures as archive-open errors", async () => {
    await expect(readZipArchive("definitely-does-not-exist.zip")).rejects.toMatchObject({
      code: "ARCHIVE_OPEN_FAILED",
    });
  });
});

describe("export archive loading", () => {
  it("loads, hashes, parses, and validates a complete export", async () => {
    const entries = makeValidExportArchiveEntries();
    const zip = await fixture(entries);
    const expectedHash = createHash("sha256").update(createZipFixture(entries)).digest("hex");

    const loaded = await loadExport(zip.path);

    expect(loaded.zipHash).toBe(expectedHash);
    expect(loaded.archive.sha256).toBe(expectedHash);
    expect(loaded.archive.entries).toHaveLength(15);
    expect(loaded.preflight.ok).toBe(true);
    expect(loaded.preflight.counts).toEqual(
      expect.objectContaining({
        projects: 1,
        boards: 1,
        milestones: 1,
        projectUsers: 1,
        workItems: 1,
        subtasks: 0,
      }),
    );
    expect(loaded.model.projects[0]?.name).toBe("Moderator Madness");
  });

  it("reports unknown and missing entries without silently accepting them", async () => {
    const entries = makeValidExportArchiveEntries().filter(
      (entry) => entry.name !== "boards_data.csv",
    );
    const zip = await fixture([...entries, { name: "notes.txt", data: "not export data" }]);

    const loaded = await loadExport(zip.path);

    expect(loaded.preflight.ok).toBe(false);
    expect(loaded.preflight.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "ARCHIVE_MISSING_REQUIRED_FILE",
          file: "boards_data.csv",
        }),
        expect.objectContaining({ code: "ARCHIVE_UNKNOWN_ENTRY", file: "notes.txt" }),
        expect.objectContaining({ code: "DANGLING_REFERENCE", field: "BoardId" }),
      ]),
    );
  });

  it("refuses an archive over the configured byte limit before parsing", async () => {
    const zip = await fixture(makeValidExportArchiveEntries());

    await expect(loadExport(zip.path, { limits: { maxArchiveBytes: 100 } })).rejects.toMatchObject(
      { code: "ARCHIVE_TOO_LARGE" },
    );
  });
});
