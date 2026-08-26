import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import type { PreflightResult } from "../models/preflight.js";
import type { ImportPlan } from "../planning/build-import-plan.js";
import type { AttachmentPlaceholderReport } from "../planning/placeholders.js";

const SENSITIVE_KEY = /(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|secret)/i;
const API_KEY_VALUE = /\bApiKey\s+[^\s,;]+/gi;

export interface JsonReportOptions {
  readonly redactSensitiveValues?: boolean;
  readonly spaces?: number;
}

function sanitize(
  value: unknown,
  redact: boolean,
  seen: WeakSet<object>,
  key?: string,
): unknown {
  if (redact && key !== undefined && SENSITIVE_KEY.test(key)) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    return redact ? value.replace(API_KEY_VALUE, "ApiKey [REDACTED]") : value;
  }
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    return undefined;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    throw new TypeError("Cannot serialize a circular report value");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => sanitize(item, redact, seen) ?? null);
    }
    if (value instanceof Map) {
      const result: Record<string, unknown> = {};
      const entries = [...value.entries()].sort(([left], [right]) =>
        String(left).localeCompare(String(right), "en-US"),
      );
      for (const [mapKey, mapValue] of entries) {
        const stringKey = String(mapKey);
        const sanitized = sanitize(mapValue, redact, seen, stringKey);
        if (sanitized !== undefined) {
          result[stringKey] = sanitized;
        }
      }
      return result;
    }
    if (value instanceof Set) {
      return [...value].map((item) => sanitize(item, redact, seen) ?? null);
    }
    const record = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const property of Object.keys(record).sort((left, right) => left.localeCompare(right, "en-US"))) {
      const sanitized = sanitize(record[property], redact, seen, property);
      if (sanitized !== undefined) {
        result[property] = sanitized;
      }
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

export function stableJsonStringify(value: unknown, options: JsonReportOptions = {}): string {
  const spaces = options.spaces ?? 2;
  if (!Number.isSafeInteger(spaces) || spaces < 0 || spaces > 10) {
    throw new TypeError("JSON indentation must be an integer from 0 through 10");
  }
  const sanitized = sanitize(
    value,
    options.redactSensitiveValues !== false,
    new WeakSet<object>(),
  );
  const serialized = JSON.stringify(sanitized, null, spaces);
  if (serialized === undefined) {
    throw new TypeError("Report root value is not JSON-serializable");
  }
  return `${serialized}\n`;
}

async function replaceAtomically(temporaryPath: string, destinationPath: string): Promise<void> {
  try {
    await rename(temporaryPath, destinationPath);
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST" && code !== "EPERM") {
      throw error;
    }
  }

  // Windows may not replace an existing file with rename. Keep a recoverable backup
  // until the new complete file has been moved into place.
  const backupPath = `${destinationPath}.previous-${randomUUID()}`;
  await rename(destinationPath, backupPath);
  try {
    await rename(temporaryPath, destinationPath);
  } catch (error) {
    await rename(backupPath, destinationPath);
    throw error;
  }
  await unlink(backupPath);
}

export async function writeJsonReport(
  reportPath: string,
  value: unknown,
  options: JsonReportOptions = {},
): Promise<string> {
  const destinationPath = resolve(reportPath);
  const directory = dirname(destinationPath);
  await mkdir(directory, { recursive: true });
  const temporaryPath = join(
    directory,
    `.${basename(destinationPath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  const content = stableJsonStringify(value, options);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(content, { encoding: "utf8" });
    await handle.sync();
    await handle.close();
    handle = undefined;
    await replaceAtomically(temporaryPath, destinationPath);
  } catch (error) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  return destinationPath;
}

export function writePreflightReport(
  reportDirectory: string,
  result: PreflightResult,
): Promise<string> {
  return writeJsonReport(join(reportDirectory, "preflight-report.json"), result);
}

export function writeImportPlanReport(
  reportDirectory: string,
  plan: ImportPlan,
): Promise<string> {
  return writeJsonReport(join(reportDirectory, "import-plan.json"), plan);
}

export function writeAttachmentPlaceholderReport(
  reportDirectory: string,
  report: AttachmentPlaceholderReport,
): Promise<string> {
  return writeJsonReport(join(reportDirectory, "attachment-placeholders.json"), report);
}
