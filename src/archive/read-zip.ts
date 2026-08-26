import { Buffer } from "node:buffer";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import * as yauzl from "yauzl";
import type { Entry, ZipFile } from "yauzl";

export interface ArchiveLimits {
  readonly maxArchiveBytes: number;
  readonly maxEntries: number;
  readonly maxEntryUncompressedBytes: number;
  readonly maxTotalUncompressedBytes: number;
  readonly maxCompressionRatio: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = Object.freeze({
  maxArchiveBytes: 64 * 1024 * 1024,
  maxEntries: 128,
  maxEntryUncompressedBytes: 32 * 1024 * 1024,
  maxTotalUncompressedBytes: 128 * 1024 * 1024,
  maxCompressionRatio: 250,
});

export type ArchiveErrorCode =
  | "ARCHIVE_INVALID_LIMIT"
  | "ARCHIVE_OPEN_FAILED"
  | "ARCHIVE_TOO_LARGE"
  | "ARCHIVE_TOO_MANY_ENTRIES"
  | "ARCHIVE_ENTRY_TOO_LARGE"
  | "ARCHIVE_TOTAL_TOO_LARGE"
  | "ARCHIVE_SUSPICIOUS_COMPRESSION_RATIO"
  | "ARCHIVE_UNSAFE_PATH"
  | "ARCHIVE_DUPLICATE_ENTRY"
  | "ARCHIVE_ENCRYPTED_ENTRY"
  | "ARCHIVE_SYMLINK_ENTRY"
  | "ARCHIVE_ENTRY_READ_FAILED";

export class ArchiveError extends Error {
  readonly code: ArchiveErrorCode;

  constructor(code: ArchiveErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ArchiveError";
    this.code = code;
  }
}

export interface BufferedArchiveEntry {
  readonly name: string;
  readonly compressedBytes: number;
  readonly uncompressedBytes: number;
  readonly bytes: Uint8Array;
}

export interface BufferedArchive {
  readonly path: string;
  readonly entries: readonly BufferedArchiveEntry[];
  readonly byName: ReadonlyMap<string, BufferedArchiveEntry>;
}

export function resolveArchiveLimits(
  overrides: Partial<ArchiveLimits> | undefined,
): ArchiveLimits {
  const limits: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new ArchiveError(
        "ARCHIVE_INVALID_LIMIT",
        `${name} must be a finite number greater than zero`,
      );
    }
  }
  if (!Number.isSafeInteger(limits.maxArchiveBytes)) {
    throw new ArchiveError("ARCHIVE_INVALID_LIMIT", "maxArchiveBytes must be a safe integer");
  }
  if (!Number.isSafeInteger(limits.maxEntries)) {
    throw new ArchiveError("ARCHIVE_INVALID_LIMIT", "maxEntries must be a safe integer");
  }
  if (!Number.isSafeInteger(limits.maxEntryUncompressedBytes)) {
    throw new ArchiveError(
      "ARCHIVE_INVALID_LIMIT",
      "maxEntryUncompressedBytes must be a safe integer",
    );
  }
  if (!Number.isSafeInteger(limits.maxTotalUncompressedBytes)) {
    throw new ArchiveError(
      "ARCHIVE_INVALID_LIMIT",
      "maxTotalUncompressedBytes must be a safe integer",
    );
  }
  return limits;
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolvePromise, reject) => {
    yauzl.open(
      path,
      {
        autoClose: true,
        decodeStrings: true,
        lazyEntries: true,
        strictFileNames: true,
        validateEntrySizes: true,
      },
      (error, zipFile) => {
        if (error !== null) {
          reject(
            new ArchiveError(
              "ARCHIVE_OPEN_FAILED",
              `Unable to open ZIP archive: ${error.message}`,
              { cause: error },
            ),
          );
          return;
        }
        if (zipFile === undefined) {
          reject(new ArchiveError("ARCHIVE_OPEN_FAILED", "ZIP reader returned no archive"));
          return;
        }
        resolvePromise(zipFile);
      },
    );
  });
}

function isUnsafeEntryName(name: string): boolean {
  if (name === "" || name.includes("\0") || name.includes("\\")) {
    return true;
  }
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
    return true;
  }
  return name.split("/").some((component) => component === "..");
}

function isSymlink(entry: Entry): boolean {
  const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
  return (unixMode & 0o170000) === 0o120000;
}

function readEntryBytes(
  zipFile: ZipFile,
  entry: Entry,
  maximumBytes: number,
): Promise<Uint8Array> {
  return new Promise((resolvePromise, reject) => {
    zipFile.openReadStream(entry, (openError, stream) => {
      if (openError !== null) {
        reject(
          new ArchiveError(
            "ARCHIVE_ENTRY_READ_FAILED",
            `Unable to read ZIP entry ${JSON.stringify(entry.fileName)}: ${openError.message}`,
            { cause: openError },
          ),
        );
        return;
      }
      if (stream === undefined) {
        reject(
          new ArchiveError(
            "ARCHIVE_ENTRY_READ_FAILED",
            `ZIP reader returned no stream for ${JSON.stringify(entry.fileName)}`,
          ),
        );
        return;
      }
      const chunks: Buffer[] = [];
      let bytesRead = 0;
      stream.on("data", (chunk: Buffer | string) => {
        const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        bytesRead += buffer.length;
        if (bytesRead > maximumBytes) {
          stream.destroy(
            new ArchiveError(
              "ARCHIVE_ENTRY_TOO_LARGE",
              `ZIP entry ${JSON.stringify(entry.fileName)} exceeded the configured read limit`,
            ),
          );
          return;
        }
        chunks.push(buffer);
      });
      stream.once("error", (error: Error) => {
        reject(
          error instanceof ArchiveError
            ? error
            : new ArchiveError(
                "ARCHIVE_ENTRY_READ_FAILED",
                `Unable to read ZIP entry ${JSON.stringify(entry.fileName)}: ${error.message}`,
                { cause: error },
              ),
        );
      });
      stream.once("end", () => {
        if (bytesRead !== entry.uncompressedSize) {
          reject(
            new ArchiveError(
              "ARCHIVE_ENTRY_READ_FAILED",
              `ZIP entry ${JSON.stringify(entry.fileName)} declared ${entry.uncompressedSize} bytes but produced ${bytesRead}`,
            ),
          );
          return;
        }
        resolvePromise(Buffer.concat(chunks, bytesRead));
      });
    });
  });
}

export async function readZipArchive(
  archivePath: string,
  overrides?: Partial<ArchiveLimits>,
): Promise<BufferedArchive> {
  const limits = resolveArchiveLimits(overrides);
  const absolutePath = resolve(archivePath);
  let archiveStat;
  try {
    archiveStat = await stat(absolutePath);
  } catch (error) {
    throw new ArchiveError(
      "ARCHIVE_OPEN_FAILED",
      `Unable to inspect ZIP archive: ${error instanceof Error ? error.message : "unknown filesystem error"}`,
      error instanceof Error ? { cause: error } : undefined,
    );
  }
  if (!archiveStat.isFile()) {
    throw new ArchiveError("ARCHIVE_OPEN_FAILED", `${absolutePath} is not a regular file`);
  }
  if (archiveStat.size > limits.maxArchiveBytes) {
    throw new ArchiveError(
      "ARCHIVE_TOO_LARGE",
      `ZIP archive is ${archiveStat.size} bytes, exceeding the ${limits.maxArchiveBytes}-byte archive limit`,
    );
  }
  const zipFile = await openZip(absolutePath);

  return await new Promise<BufferedArchive>((resolvePromise, reject) => {
    const entries: BufferedArchiveEntry[] = [];
    const byName = new Map<string, BufferedArchiveEntry>();
    const seenCaseInsensitive = new Set<string>();
    let entryCount = 0;
    let totalUncompressedBytes = 0;
    let settled = false;

    const fail = (error: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        zipFile.close();
      } catch {
        // Preserve the original error.
      }
      if (error instanceof ArchiveError) {
        reject(error);
        return;
      }
      const message = error instanceof Error ? error.message : "unknown ZIP error";
      // yauzl's strict filename validation can reject these before emitting an
      // Entry, so preserve the importer's stable safety classification here.
      if (
        message.startsWith("invalid relative path:") ||
        message.startsWith("absolute path:") ||
        message.startsWith("invalid characters in fileName:")
      ) {
        reject(
          new ArchiveError(
            "ARCHIVE_UNSAFE_PATH",
            `ZIP archive contains an unsafe entry path: ${message}`,
            error instanceof Error ? { cause: error } : undefined,
          ),
        );
        return;
      }
      reject(
        new ArchiveError(
          "ARCHIVE_OPEN_FAILED",
          `Unable to process ZIP archive: ${message}`,
          error instanceof Error ? { cause: error } : undefined,
        ),
      );
    };

    zipFile.on("error", fail);
    zipFile.on("entry", (entry: Entry) => {
      void (async () => {
        entryCount += 1;
        if (entryCount > limits.maxEntries) {
          throw new ArchiveError(
            "ARCHIVE_TOO_MANY_ENTRIES",
            `ZIP archive contains more than ${limits.maxEntries} entries`,
          );
        }
        if (isUnsafeEntryName(entry.fileName)) {
          throw new ArchiveError(
            "ARCHIVE_UNSAFE_PATH",
            `ZIP archive contains unsafe entry path ${JSON.stringify(entry.fileName)}`,
          );
        }
        if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
          throw new ArchiveError(
            "ARCHIVE_ENCRYPTED_ENTRY",
            `Encrypted ZIP entry ${JSON.stringify(entry.fileName)} is not supported`,
          );
        }
        if (isSymlink(entry)) {
          throw new ArchiveError(
            "ARCHIVE_SYMLINK_ENTRY",
            `Symbolic-link ZIP entry ${JSON.stringify(entry.fileName)} is not supported`,
          );
        }

        const caseInsensitiveName = entry.fileName.toLocaleLowerCase("en-US");
        if (seenCaseInsensitive.has(caseInsensitiveName)) {
          throw new ArchiveError(
            "ARCHIVE_DUPLICATE_ENTRY",
            `ZIP archive contains duplicate entry ${JSON.stringify(entry.fileName)}`,
          );
        }
        seenCaseInsensitive.add(caseInsensitiveName);

        totalUncompressedBytes += entry.uncompressedSize;
        if (entry.uncompressedSize > limits.maxEntryUncompressedBytes) {
          throw new ArchiveError(
            "ARCHIVE_ENTRY_TOO_LARGE",
            `ZIP entry ${JSON.stringify(entry.fileName)} is ${entry.uncompressedSize} bytes, exceeding the ${limits.maxEntryUncompressedBytes}-byte limit`,
          );
        }
        if (totalUncompressedBytes > limits.maxTotalUncompressedBytes) {
          throw new ArchiveError(
            "ARCHIVE_TOTAL_TOO_LARGE",
            `ZIP entries exceed the ${limits.maxTotalUncompressedBytes}-byte total uncompressed limit`,
          );
        }
        if (
          entry.uncompressedSize > 0 &&
          (entry.compressedSize === 0 ||
            entry.uncompressedSize / entry.compressedSize > limits.maxCompressionRatio)
        ) {
          throw new ArchiveError(
            "ARCHIVE_SUSPICIOUS_COMPRESSION_RATIO",
            `ZIP entry ${JSON.stringify(entry.fileName)} exceeds the configured compression ratio`,
          );
        }

        if (entry.fileName.endsWith("/")) {
          zipFile.readEntry();
          return;
        }
        const bytes = await readEntryBytes(zipFile, entry, limits.maxEntryUncompressedBytes);
        const buffered: BufferedArchiveEntry = {
          name: entry.fileName,
          compressedBytes: entry.compressedSize,
          uncompressedBytes: entry.uncompressedSize,
          bytes,
        };
        entries.push(buffered);
        byName.set(entry.fileName, buffered);
        zipFile.readEntry();
      })().catch(fail);
    });
    zipFile.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      resolvePromise({ path: absolutePath, entries, byName });
    });
    zipFile.readEntry();
  });
}
