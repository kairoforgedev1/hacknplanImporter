import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/cli/main.js";
import { loadExport } from "../src/archive/index.js";
import { createEditManifest } from "../src/planning/index.js";
import {
  JsonFileImportStateStore,
  acquireExecutionLock,
} from "../src/state/index.js";
import { makeValidExportArchiveEntries } from "./helpers/export-fixture.js";
import { writeTemporaryZip, type TemporaryZipFixture } from "./helpers/zip-fixture.js";

const zipFixtures: TemporaryZipFixture[] = [];
const directories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(zipFixtures.splice(0).map(async (fixture) => fixture.cleanup()));
  await Promise.all(
    directories.splice(0).map(async (directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("CLI integration safety", () => {
  it("performs a complete offline dry run without creating import state", async () => {
    const zip = await writeTemporaryZip(makeValidExportArchiveEntries());
    zipFixtures.push(zip);
    const directory = await mkdtemp(join(tmpdir(), "hacknplan-cli-test-"));
    directories.push(directory);
    const reports = join(directory, "reports");
    const state = join(directory, "state");
    const userMapping = join(directory, "manual-users.json");
    const output: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...values) => {
      output.push(values.map(String).join(" "));
    });
    vi.spyOn(console, "warn").mockImplementation((...values) => {
      output.push(values.map(String).join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...values) => {
      output.push(values.map(String).join(" "));
    });

    const exitCode = await runCli(
      [
        "--zip",
        zip.path,
        "--report-dir",
        reports,
        "--state-dir",
        state,
        "--user-mapping",
        userMapping,
      ],
      { environment: {} },
    );

    expect(exitCode).toBe(0);
    expect(output.join("\n")).toContain(
      "DRY RUN — NO HACKNPLAN DATA WILL BE MODIFIED",
    );
    expect(output.join("\n")).toContain("zero remote mutation calls were made");
    const importResult = JSON.parse(
      await readFile(join(reports, "import-result.json"), "utf8"),
    ) as {
      mutationCalls?: unknown;
      mode?: unknown;
      classifications?: { subject?: unknown; status?: unknown }[];
    };
    expect(importResult).toMatchObject({ mode: "dry-run", mutationCalls: 0 });
    expect(importResult.classifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subject: "work logs",
          status: "NOT PRESENT IN EXPORT",
        }),
        expect.objectContaining({
          subject: "exact board card ordering",
          status: "NOT PRESENT IN EXPORT",
        }),
      ]),
    );
    const finalSummary = await readFile(join(reports, "final-summary.md"), "utf8");
    expect(finalSummary).toContain("work logs: NOT PRESENT IN EXPORT");
    const preflightReport = JSON.parse(
      await readFile(join(reports, "preflight-report.json"), "utf8"),
    ) as { archive?: { entries?: unknown[] } };
    expect(preflightReport.archive?.entries).toHaveLength(15);
    await expect(access(join(reports, "import-plan.json"))).resolves.toBeUndefined();
    await expect(access(userMapping)).resolves.toBeUndefined();
    await expect(access(state)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("applies a ZIP-bound UI edit manifest before generating the plan", async () => {
    const zip = await writeTemporaryZip(makeValidExportArchiveEntries());
    zipFixtures.push(zip);
    const directory = await mkdtemp(join(tmpdir(), "hacknplan-cli-edit-test-"));
    directories.push(directory);
    const reports = join(directory, "reports");
    const manifestPath = join(directory, "edit-manifest.json");
    const loaded = await loadExport(zip.path);
    const originalManifest = createEditManifest({
      model: loaded.model,
      zipHash: loaded.zipHash,
    });
    const manifest = {
      ...originalManifest,
      workItems: originalManifest.workItems.map((workItem, index) =>
        index === 0 ? { ...workItem, title: "Edited safely in the UI" } : workItem,
      ),
    };
    await writeFile(manifestPath, `${JSON.stringify(manifest)}\n`, "utf8");

    const exitCode = await runCli(
      [
        "--zip",
        zip.path,
        "--edit-manifest",
        manifestPath,
        "--report-dir",
        reports,
        "--user-mapping",
        join(directory, "users.json"),
      ],
      { environment: {} },
    );

    expect(exitCode).toBe(0);
    const plan = JSON.parse(
      await readFile(join(reports, "import-plan.json"), "utf8"),
    ) as {
      dataset?: { workItems?: { title?: string }[] };
      warnings?: { code?: string }[];
    };
    expect(plan.dataset?.workItems?.[0]?.title).toBe("Edited safely in the UI");
    expect(plan.warnings).toContainEqual(
      expect.objectContaining({ code: "EDIT_MANIFEST_APPLIED" }),
    );
  });

  it("uses trusted in-memory user mappings instead of rereading a mutable UI file", async () => {
    const zip = await writeTemporaryZip(makeValidExportArchiveEntries());
    zipFixtures.push(zip);
    const directory = await mkdtemp(join(tmpdir(), "hacknplan-cli-runtime-users-test-"));
    directories.push(directory);
    const reports = join(directory, "reports");
    const userMapping = join(directory, "user-mapping.json");
    await writeFile(userMapping, "{malformed-on-disk", "utf8");

    const exitCode = await runCli(
      [
        "--zip",
        zip.path,
        "--report-dir",
        reports,
        "--user-mapping",
        userMapping,
      ],
      {
        environment: {},
        manualUserMappings: {
          "30": {
            resolvedEmail: "frozen@example.test",
            destinationUserId: null,
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    const writtenMapping = JSON.parse(await readFile(userMapping, "utf8")) as Record<
      string,
      Record<string, unknown>
    >;
    expect(writtenMapping["30"]).toEqual(
      expect.objectContaining({ resolvedEmail: "frozen@example.test" }),
    );
  });

  it("blocks a competing execute before reading potentially stale resume state", async () => {
    const zip = await writeTemporaryZip(makeValidExportArchiveEntries());
    zipFixtures.push(zip);
    const directory = await mkdtemp(join(tmpdir(), "hacknplan-cli-lock-test-"));
    directories.push(directory);
    const reports = join(directory, "reports");
    const statePath = join(directory, "resume.json");
    const loaded = await loadExport(zip.path);
    const heldLock = await acquireExecutionLock(statePath, loaded.zipHash);
    const loadSpy = vi.spyOn(JsonFileImportStateStore.prototype, "load");

    try {
      const exitCode = await runCli(
        [
          "--zip",
          zip.path,
          "--execute",
          "--create-project",
          "--state",
          statePath,
          "--report-dir",
          reports,
        ],
        { environment: {} },
      );

      expect(exitCode).toBe(1);
      expect(loadSpy).not.toHaveBeenCalled();
      const importResult = JSON.parse(
        await readFile(join(reports, "import-result.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(importResult).toMatchObject({
        mode: "execute",
        status: "EXECUTION_BLOCKED",
        zipHash: loaded.zipHash,
        sourceProjectId: loaded.model.projects[0]?.projectId,
        destinationProjectId: null,
        completedPhases: [],
        destructiveCleanupAttempted: false,
      });
      expect(importResult["error"]).toContain("Another import execution");
    } finally {
      await heldLock.release();
    }
  });

  it("keeps dry runs lock-free even when the selected state path is executing elsewhere", async () => {
    const zip = await writeTemporaryZip(makeValidExportArchiveEntries());
    zipFixtures.push(zip);
    const directory = await mkdtemp(join(tmpdir(), "hacknplan-cli-dry-lock-test-"));
    directories.push(directory);
    const statePath = join(directory, "resume.json");
    const loaded = await loadExport(zip.path);
    const heldLock = await acquireExecutionLock(statePath, loaded.zipHash);

    try {
      const exitCode = await runCli(
        [
          "--zip",
          zip.path,
          "--state",
          statePath,
          "--report-dir",
          join(directory, "reports"),
        ],
        { environment: {} },
      );
      expect(exitCode).toBe(0);
    } finally {
      await heldLock.release();
    }
  });

  it("reports a failed preflight as the single blocker instead of cascading into cost metric", async () => {
    const zip = await writeTemporaryZip(makeValidExportArchiveEntries());
    zipFixtures.push(zip);
    const directory = await mkdtemp(join(tmpdir(), "hacknplan-cli-preflight-test-"));
    directories.push(directory);
    const reports = join(directory, "reports");
    for (const method of ["log", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation(() => undefined);
    }
    // A DNS failure is what `fetch failed` most often hides; the plan must name
    // it rather than also claiming the cost metric is unresolved, which is
    // merely unknowable while the source project cannot be read at all.
    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND api.hacknplan.com"), {
      code: "ENOTFOUND",
    });
    vi.stubGlobal("fetch", () =>
      Promise.reject(Object.assign(new TypeError("fetch failed"), { cause })),
    );

    const exitCode = await runCli(
      [
        "--zip",
        zip.path,
        "--create-project",
        "--report-dir",
        reports,
        "--state-dir",
        join(directory, "state"),
      ],
      { environment: { HACKNPLAN_API_KEY: "hp_offline_key" } },
    );

    expect(exitCode).toBe(1);
    const plan = JSON.parse(
      await readFile(join(reports, "import-plan.json"), "utf8"),
    ) as { errors: Array<{ code: string; message: string }> };
    expect(plan.errors.map((error) => error.code)).toEqual(["LIVE_API_PREFLIGHT_FAILED"]);
    expect(plan.errors[0]?.message).toContain("ENOTFOUND");
    // The real client exhausts its backoff before giving up, so this test has
    // to outlast the retry policy rather than the default 5s budget.
  }, 30_000);
});
