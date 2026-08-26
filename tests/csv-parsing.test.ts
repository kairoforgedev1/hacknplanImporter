import { describe, expect, it } from "vitest";

import { parseExportDate } from "../src/csv/date.js";
import { EXPORT_FILE_HEADERS } from "../src/csv/file-specs.js";
import { parseExportCsv } from "../src/csv/parse.js";

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

describe("HacknPlan CSV parsing", () => {
  it("parses a valid project with a BOM, quoted commas, and multiline text", () => {
    const csv =
      '\uFEFFProjectId,Name,Description,Info,CostMetricId,CreationDate\r\n' +
      '240185,"Moderator, Madness","first line\r\nsecond line","Info, preserved",1,"7/20/2026 6:54:07 AM"\r\n';

    const result = parseExportCsv("project_data.csv", bytes(csv));

    expect(result.issues).toEqual([]);
    expect(result.headers[0]).toBe("ProjectId");
    expect(result.rows).toEqual([
      expect.objectContaining({
        projectId: 240185,
        name: "Moderator, Madness",
        description: "first line\r\nsecond line",
        info: "Info, preserved",
        costMetricId: 1,
      }),
    ]);
    expect(result.rows[0]?.creationDate).toEqual({
      raw: "7/20/2026 6:54:07 AM",
      normalized: "2026-07-20T06:54:07",
      timezone: "unspecified",
    });
  });

  it("accepts an empty data set when the CSV still has its required header", () => {
    const csv = `${EXPORT_FILE_HEADERS["subtasks_data.csv"].join(",")}\r\n`;

    const result = parseExportCsv("subtasks_data.csv", bytes(csv));

    expect(result.rows).toEqual([]);
    expect(result.issues).toEqual([]);
  });

  it("reports malformed quoted records without returning partial rows", () => {
    const csv =
      "ProjectId,Name,Description,Info,CostMetricId,CreationDate\r\n" +
      '240185,"unterminated,description,info,1,7/20/2026 6:54:07 AM\r\n';

    const result = parseExportCsv("project_data.csv", bytes(csv));

    expect(result.rows).toEqual([]);
    expect(result.issues).toEqual([
      expect.objectContaining({ severity: "error", code: "CSV_MALFORMED" }),
    ]);
  });

  it("rejects a row with the wrong column count", () => {
    const csv =
      "ProjectId,Name,Description,Info,CostMetricId,CreationDate\r\n" +
      "240185,Only two columns\r\n";

    const result = parseExportCsv("project_data.csv", bytes(csv));

    expect(result.rows).toEqual([]);
    expect(result.issues.some((issue) => issue.code === "CSV_MALFORMED")).toBe(true);
  });

  it("rejects a missing required column and warns about extras", () => {
    const csv =
      "ProjectId,Name,Description,CostMetricId,CreationDate,Unexpected\r\n" +
      "240185,Name,,,7/20/2026 6:54:07 AM,value\r\n";

    const result = parseExportCsv("project_data.csv", bytes(csv));

    expect(result.rows).toEqual([]);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "CSV_MISSING_HEADER", field: "Info" }),
        expect.objectContaining({ code: "CSV_EXTRA_HEADER", field: "Unexpected" }),
      ]),
    );
  });

  it("reports invalid numeric, boolean, and date fields with row context", () => {
    const csv =
      `${EXPORT_FILE_HEADERS["workitem_data.csv"].join(",")}\r\n` +
      "240185,nope,Title,,30,,1,2,,3,-4,zero,not-a-date,,,,maybe,\r\n";

    const result = parseExportCsv("workitem_data.csv", bytes(csv));

    expect(result.rows).toEqual([]);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "CSV_INVALID_FIELD", row: 2, field: "WorkItemId" }),
        expect.objectContaining({ code: "CSV_INVALID_FIELD", row: 2, field: "EstimatedCost" }),
        expect.objectContaining({ code: "CSV_INVALID_FIELD", row: 2, field: "FinalCost" }),
        expect.objectContaining({ code: "CSV_INVALID_FIELD", row: 2, field: "DueDate" }),
        expect.objectContaining({ code: "CSV_INVALID_FIELD", row: 2, field: "IsStory" }),
      ]),
    );
  });

  it("rejects invalid UTF-8", () => {
    const result = parseExportCsv("project_data.csv", Uint8Array.of(0xc3, 0x28));

    expect(result.issues).toEqual([
      expect.objectContaining({ code: "CSV_INVALID_UTF8" }),
    ]);
  });

  it("allows built-in negative category IDs but rejects reserved zero", () => {
    const header = EXPORT_FILE_HEADERS["categories_data.csv"].join(",");
    const accepted = parseExportCsv(
      "categories_data.csv",
      bytes(`${header}\r\n240185,-1,User story,7/20/2026 6:54:07 AM\r\n`),
    );
    const rejected = parseExportCsv(
      "categories_data.csv",
      bytes(`${header}\r\n240185,0,Invalid,7/20/2026 6:54:07 AM\r\n`),
    );

    expect(accepted.issues).toEqual([]);
    expect(accepted.rows[0]?.categoryId).toBe(-1);
    expect(rejected.rows).toEqual([]);
    expect(rejected.issues).toEqual([
      expect.objectContaining({ code: "CSV_INVALID_FIELD", field: "CategoryId" }),
    ]);
  });
});

describe("export date parsing", () => {
  it("keeps local HacknPlan timestamps timezone-less", () => {
    expect(parseExportDate("12/31/2026 11:59:58 PM")).toEqual({
      raw: "12/31/2026 11:59:58 PM",
      normalized: "2026-12-31T23:59:58",
      timezone: "unspecified",
    });
  });

  it("normalizes explicit offsets without accepting impossible calendar dates", () => {
    expect(parseExportDate("2026-08-25T12:34:56.123456+08:00")).toEqual({
      raw: "2026-08-25T12:34:56.123456+08:00",
      normalized: "2026-08-25T04:34:56.123Z",
      timezone: "explicit",
    });
    expect(parseExportDate("2026-02-30T12:00:00Z")).toBeNull();
    expect(parseExportDate("2026-08-25T12:00:00+25:00")).toBeNull();
  });

  it("distinguishes empty dates and rejects malformed local dates", () => {
    expect(parseExportDate("  ")).toEqual({ raw: "  ", normalized: null, timezone: "empty" });
    expect(parseExportDate("2/29/2025 1:00:00 AM")).toBeNull();
    expect(parseExportDate("2026-13-01")).toBeNull();
  });
});
