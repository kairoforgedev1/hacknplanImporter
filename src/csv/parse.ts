import { parse } from "csv-parse/sync";

import type {
  ExportFileName,
  ExportRowsByFile,
} from "../models/export.js";
import type { PreflightIssue } from "../models/preflight.js";
import { EXPORT_FILE_HEADERS } from "./file-specs.js";
import { parseTypedRow } from "./row-schemas.js";

export interface CsvParseResult<F extends ExportFileName> {
  readonly fileName: F;
  readonly headers: readonly string[];
  readonly rows: readonly ExportRowsByFile[F][];
  readonly issues: readonly PreflightIssue[];
}

function decodeUtf8(fileName: ExportFileName, bytes: Uint8Array): string | PreflightIssue {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return {
      severity: "error",
      code: "CSV_INVALID_UTF8",
      message: `${fileName} is not valid UTF-8`,
      file: fileName,
    };
  }
}

function issueFromError(fileName: ExportFileName, error: unknown): PreflightIssue {
  return {
    severity: "error",
    code: "CSV_MALFORMED",
    message: `${fileName} could not be parsed: ${error instanceof Error ? error.message : "unknown CSV error"}`,
    file: fileName,
  };
}

export function parseExportCsv<F extends ExportFileName>(
  fileName: F,
  bytes: Uint8Array,
): CsvParseResult<F> {
  const issues: PreflightIssue[] = [];
  const decoded = decodeUtf8(fileName, bytes);
  if (typeof decoded !== "string") {
    return { fileName, headers: [], rows: [], issues: [decoded] };
  }

  let records: string[][];
  try {
    records = parse(decoded, {
      bom: true,
      columns: false,
      relax_column_count: false,
      skip_empty_lines: true,
    }) as string[][];
  } catch (error) {
    return { fileName, headers: [], rows: [], issues: [issueFromError(fileName, error)] };
  }

  const headerRecord = records[0];
  if (headerRecord === undefined) {
    return {
      fileName,
      headers: [],
      rows: [],
      issues: [
        {
          severity: "error",
          code: "CSV_MISSING_HEADER_ROW",
          message: `${fileName} is empty and has no header row`,
          file: fileName,
          row: 1,
        },
      ],
    };
  }

  const headers = headerRecord.map((header, index) =>
    index === 0 ? header.replace(/^\uFEFF/, "") : header,
  );
  const seenHeaders = new Map<string, string>();
  for (const header of headers) {
    const key = header.toLocaleLowerCase("en-US");
    const previous = seenHeaders.get(key);
    if (previous !== undefined) {
      issues.push({
        severity: "error",
        code: "CSV_DUPLICATE_HEADER",
        message: `${fileName} contains duplicate header ${JSON.stringify(header)}`,
        file: fileName,
        row: 1,
        field: header,
      });
    } else {
      seenHeaders.set(key, header);
    }
  }

  const expectedHeaders: readonly string[] = EXPORT_FILE_HEADERS[fileName];
  const headerSet = new Set(headers);
  for (const expected of expectedHeaders) {
    if (!headerSet.has(expected)) {
      issues.push({
        severity: "error",
        code: "CSV_MISSING_HEADER",
        message: `${fileName} is missing required header ${expected}`,
        file: fileName,
        row: 1,
        field: expected,
      });
    }
  }
  const expectedSet = new Set<string>(expectedHeaders);
  for (const header of headers) {
    if (!expectedSet.has(header)) {
      issues.push({
        severity: "warning",
        code: "CSV_EXTRA_HEADER",
        message: `${fileName} contains unrecognized header ${JSON.stringify(header)}; it will be ignored`,
        file: fileName,
        row: 1,
        field: header,
      });
    }
  }

  if (issues.some((issue) => issue.severity === "error")) {
    return { fileName, headers, rows: [], issues };
  }

  const rows: ExportRowsByFile[F][] = [];
  for (let index = 1; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) {
      continue;
    }
    const raw: Record<string, string> = {};
    for (let column = 0; column < headers.length; column += 1) {
      const header = headers[column];
      if (header !== undefined) {
        raw[header] = record[column] ?? "";
      }
    }
    const parsed = parseTypedRow(fileName, raw);
    if (parsed.success) {
      rows.push(parsed.data);
      continue;
    }
    for (const schemaIssue of parsed.issues) {
      const firstPath = schemaIssue.path[0];
      const field = typeof firstPath === "string" ? firstPath : undefined;
      issues.push({
        severity: "error",
        code: "CSV_INVALID_FIELD",
        message: `${fileName} row ${index + 1}${field === undefined ? "" : ` field ${field}`} is invalid: ${schemaIssue.message}`,
        file: fileName,
        row: index + 1,
        ...(field === undefined ? {} : { field, value: raw[field] ?? null }),
      });
    }
  }

  return { fileName, headers, rows, issues };
}
