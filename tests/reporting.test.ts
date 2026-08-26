import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildImportPlan } from "../src/planning/build-import-plan.js";
import {
  stableJsonStringify,
  writeAttachmentPlaceholderReport,
  writeImportPlanReport,
  writeJsonReport,
  writePreflightReport,
} from "../src/reporting/json-report.js";
import { validateExport } from "../src/validation/validate-export.js";
import { makeValidExport } from "./helpers/export-fixture.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "hacknplan-report-test-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe("stable JSON reports", () => {
  it("sorts object and map keys while handling dates, sets, bigint, and non-finite values", () => {
    const report = stableJsonStringify(
      {
        z: Number.POSITIVE_INFINITY,
        a: new Map([
          ["b", 2],
          ["a", 1],
        ]),
        date: new Date("2026-08-25T00:00:00Z"),
        set: new Set(["first", "second"]),
        bigint: 123n,
      },
      { spaces: 0 },
    );

    expect(report).toBe(
      '{"a":{"a":1,"b":2},"bigint":"123","date":"2026-08-25T00:00:00.000Z","set":["first","second"],"z":null}\n',
    );
  });

  it("redacts sensitive property values and inline Authorization values", () => {
    const report = stableJsonStringify({
      authorization: "ApiKey should-never-appear",
      nested: {
        api_key: "another-secret",
        message: "Request used ApiKey third-secret; it failed",
      },
    });

    expect(report).not.toContain("should-never-appear");
    expect(report).not.toContain("another-secret");
    expect(report).not.toContain("third-secret");
    expect(report).toContain("[REDACTED]");
  });

  it("can disable redaction only when explicitly requested", () => {
    expect(
      stableJsonStringify(
        { authorization: "ApiKey test-only-value" },
        { redactSensitiveValues: false, spaces: 0 },
      ),
    ).toContain("test-only-value");
  });

  it("rejects circular or non-serializable root values and invalid indentation", () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;

    expect(() => stableJsonStringify(circular)).toThrow(/circular/);
    expect(() => stableJsonStringify(undefined)).toThrow(/not JSON-serializable/);
    expect(() => stableJsonStringify(Symbol("root"))).toThrow(/not JSON-serializable/);
    expect(() => stableJsonStringify({}, { spaces: 11 })).toThrow(/indentation/);
  });
});

describe("atomic report writing", () => {
  it("creates parent directories and replaces an existing complete report", async () => {
    const directory = await temporaryDirectory();
    const reportPath = join(directory, "nested", "report.json");

    const first = await writeJsonReport(reportPath, { version: 1 });
    const second = await writeJsonReport(reportPath, { version: 2 });

    expect(first).toBe(reportPath);
    expect(second).toBe(reportPath);
    expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual({ version: 2 });
    expect((await stat(reportPath)).isFile()).toBe(true);
  });

  it("writes the required named preflight, plan, and placeholder reports", async () => {
    const directory = await temporaryDirectory();
    const model = makeValidExport();
    const preflight = validateExport(model);
    const plan = buildImportPlan(model, {
      zipHash: "b".repeat(64),
      target: { mode: "create" },
    });

    const paths = await Promise.all([
      writePreflightReport(directory, preflight),
      writeImportPlanReport(directory, plan),
      writeAttachmentPlaceholderReport(directory, plan.attachmentPlaceholders),
    ]);

    expect(paths.map((path) => path.split(/[\\/]/).at(-1))).toEqual([
      "preflight-report.json",
      "import-plan.json",
      "attachment-placeholders.json",
    ]);
    for (const path of paths) {
      const content = await readFile(path, "utf8");
      expect(() => JSON.parse(content)).not.toThrow();
    }
  });
});
