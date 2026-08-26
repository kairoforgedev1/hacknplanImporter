import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import { parseExportCsv } from "../csv/parse.js";
import {
  REQUIRED_EXPORT_FILES,
  type HacknPlanExport,
} from "../models/export.js";
import type {
  ArchiveMetadata,
  PreflightIssue,
  PreflightResult,
} from "../models/preflight.js";
import { validateExport } from "../validation/validate-export.js";
import {
  ArchiveError,
  readZipArchive,
  resolveArchiveLimits,
  type ArchiveLimits,
  type BufferedArchiveEntry,
} from "./read-zip.js";

export interface LoadExportOptions {
  readonly limits?: Partial<ArchiveLimits>;
}

export interface LoadedExport {
  readonly model: HacknPlanExport;
  readonly preflight: PreflightResult;
  /** Lowercase hexadecimal SHA-256 of the complete source ZIP. */
  readonly zipHash: string;
  readonly archive: ArchiveMetadata;
}

async function hashArchive(path: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

function missingFileIssue(file: string): PreflightIssue {
  return {
    severity: "error",
    code: "ARCHIVE_MISSING_REQUIRED_FILE",
    message: `ZIP archive is missing required file ${file}`,
    file,
  };
}

function parseEntry<F extends (typeof REQUIRED_EXPORT_FILES)[number]>(
  fileName: F,
  entry: BufferedArchiveEntry | undefined,
  issues: PreflightIssue[],
) {
  if (entry === undefined) {
    issues.push(missingFileIssue(fileName));
    return [] as const;
  }
  const parsed = parseExportCsv(fileName, entry.bytes);
  issues.push(...parsed.issues);
  return parsed.rows;
}

export async function loadExport(
  zipPath: string,
  options: LoadExportOptions = {},
): Promise<LoadedExport> {
  const absolutePath = resolve(zipPath);
  const limits = resolveArchiveLimits(options.limits);
  let before;
  try {
    before = await stat(absolutePath);
  } catch (error) {
    throw new ArchiveError(
      "ARCHIVE_OPEN_FAILED",
      `Unable to inspect ZIP archive: ${error instanceof Error ? error.message : "unknown filesystem error"}`,
      error instanceof Error ? { cause: error } : undefined,
    );
  }
  if (!before.isFile()) {
    throw new ArchiveError("ARCHIVE_OPEN_FAILED", `${absolutePath} is not a regular file`);
  }
  const maximumArchiveBytes = limits.maxArchiveBytes;
  if (before.size > maximumArchiveBytes) {
    throw new ArchiveError(
      "ARCHIVE_TOO_LARGE",
      `ZIP archive is ${before.size} bytes, exceeding the ${maximumArchiveBytes}-byte archive limit`,
    );
  }

  const zipHash = await hashArchive(absolutePath);
  const bufferedArchive = await readZipArchive(absolutePath, limits);
  let after;
  try {
    after = await stat(absolutePath);
  } catch (error) {
    throw new ArchiveError(
      "ARCHIVE_OPEN_FAILED",
      "ZIP archive became unavailable while it was being read",
      error instanceof Error ? { cause: error } : undefined,
    );
  }
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    throw new ArchiveError(
      "ARCHIVE_OPEN_FAILED",
      "ZIP archive changed while it was being read; retry with an unchanged source file",
    );
  }

  const issues: PreflightIssue[] = [];
  const required = new Set<string>(REQUIRED_EXPORT_FILES);
  for (const entry of bufferedArchive.entries) {
    if (!required.has(entry.name)) {
      issues.push({
        severity: "warning",
        code: "ARCHIVE_UNKNOWN_ENTRY",
        message: `ZIP entry ${JSON.stringify(entry.name)} is not part of the supported HacknPlan export and will be ignored`,
        file: entry.name,
      });
    }
  }

  const model: HacknPlanExport = {
    projects: parseEntry("project_data.csv", bufferedArchive.byName.get("project_data.csv"), issues),
    boards: parseEntry("boards_data.csv", bufferedArchive.byName.get("boards_data.csv"), issues),
    milestones: parseEntry(
      "milestones_data.csv",
      bufferedArchive.byName.get("milestones_data.csv"),
      issues,
    ),
    projectUsers: parseEntry(
      "project_users_data.csv",
      bufferedArchive.byName.get("project_users_data.csv"),
      issues,
    ),
    workItems: parseEntry(
      "workitem_data.csv",
      bufferedArchive.byName.get("workitem_data.csv"),
      issues,
    ),
    subtasks: parseEntry(
      "subtasks_data.csv",
      bufferedArchive.byName.get("subtasks_data.csv"),
      issues,
    ),
    workItemUsers: parseEntry(
      "workitem_users_data.csv",
      bufferedArchive.byName.get("workitem_users_data.csv"),
      issues,
    ),
    workItemDependencies: parseEntry(
      "workitem_dependencies_data.csv",
      bufferedArchive.byName.get("workitem_dependencies_data.csv"),
      issues,
    ),
    workItemTags: parseEntry(
      "workitem_tags_data.csv",
      bufferedArchive.byName.get("workitem_tags_data.csv"),
      issues,
    ),
    workItemWorklogs: parseEntry(
      "workitem_worklogs_data.csv",
      bufferedArchive.byName.get("workitem_worklogs_data.csv"),
      issues,
    ),
    categories: parseEntry(
      "categories_data.csv",
      bufferedArchive.byName.get("categories_data.csv"),
      issues,
    ),
    tags: parseEntry("tags_data.csv", bufferedArchive.byName.get("tags_data.csv"), issues),
    designElementTypes: parseEntry(
      "design_element_types_data.csv",
      bufferedArchive.byName.get("design_element_types_data.csv"),
      issues,
    ),
    stages: parseEntry("stages_data.csv", bufferedArchive.byName.get("stages_data.csv"), issues),
    importanceLevels: parseEntry(
      "importance_levels_data.csv",
      bufferedArchive.byName.get("importance_levels_data.csv"),
      issues,
    ),
  };
  const preflight = validateExport(model, issues);
  const archive: ArchiveMetadata = {
    path: absolutePath,
    sizeBytes: before.size,
    sha256: zipHash,
    entries: bufferedArchive.entries
      .map((entry) => ({
        name: entry.name,
        compressedBytes: entry.compressedBytes,
        uncompressedBytes: entry.uncompressedBytes,
      }))
      .sort((left, right) => left.name.localeCompare(right.name, "en-US")),
  };
  return { model, preflight, zipHash, archive };
}
