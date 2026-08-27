import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createUiServer,
  type UiExecutionRunner,
  type UiServerController,
} from "../src/ui/server.js";
import type { ImportDataset } from "../src/importer/index.js";
import { createImportState } from "../src/state/index.js";
import { makeValidExportArchiveEntries } from "./helpers/export-fixture.js";
import { createZipFixture } from "./helpers/zip-fixture.js";

const temporaryDirectories: string[] = [];
const servers: UiServerController[] = [];

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map(async (server) => server.close()));
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function runningServer(options: {
  readonly environment?: NodeJS.ProcessEnv;
  readonly executionRunner?: UiExecutionRunner;
} = {}) {
  const reportDirectory = await temporaryDirectory("hacknplan-ui-reports-");
  const stateDirectory = await temporaryDirectory("hacknplan-ui-state-");
  const staticDirectory = await temporaryDirectory("hacknplan-ui-static-");
  await writeFile(join(staticDirectory, "index.html"), "<!doctype html><title>Local UI</title>");
  const controller = createUiServer({
    port: 0,
    reportDirectory,
    stateDirectory,
    staticDirectory,
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    ...(options.executionRunner === undefined
      ? {}
      : { executionRunner: options.executionRunner }),
  });
  servers.push(controller);
  const address = await controller.listen();
  return { controller, address, reportDirectory, stateDirectory };
}

async function rawGet(
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<{ readonly status: number; readonly body: unknown }> {
  return await new Promise((resolvePromise, reject) => {
    const request = httpRequest(url, { method: "GET", headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => {
        try {
          resolvePromise({
            status: response.statusCode ?? 0,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown,
          });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.once("error", reject);
    request.end();
  });
}

function optionValue(argv: readonly string[], name: string): string {
  const index = argv.indexOf(name);
  const value = index === -1 ? undefined : argv[index + 1];
  if (value === undefined) throw new Error(`Missing ${name} in execution arguments`);
  return value;
}

interface TestArchiveResponse {
  readonly sessionId: string;
  readonly zipHash: string;
  readonly project: {
    readonly id: number;
    readonly name: string;
    readonly description: string;
    readonly info: string;
  };
  readonly costMetric: {
    readonly id: number | null;
    readonly name: string | null;
  };
  readonly milestones: Array<Record<string, unknown>>;
  readonly boards: Array<Record<string, unknown>>;
  readonly users: Array<Record<string, unknown>>;
  readonly workItems: Array<Record<string, unknown>>;
}

interface TestPlanResponse {
  readonly planRevision: string;
  readonly manifestPath: string;
  readonly reportDirectory: string;
  readonly execution: {
    readonly action: "create-project" | "resume-project";
    readonly projectName: string;
    readonly destinationProjectId: number | null;
    readonly planRevision: string;
    readonly actionToken: string;
    readonly apiKeyConfigured: boolean;
    readonly inviteUsers: boolean;
    readonly selectedPeople: number;
    readonly includeAssignments: boolean;
    readonly costMetric: string | null;
    readonly executeUrl: string;
  };
}

async function uploadFixture(baseUrl: string): Promise<TestArchiveResponse> {
  const response = await fetch(`${baseUrl}/api/archive`, {
    method: "POST",
    headers: { "Content-Type": "application/zip" },
    body: new Uint8Array(createZipFixture(makeValidExportArchiveEntries())),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as TestArchiveResponse;
}

async function generateFixturePlan(
  baseUrl: string,
  archived: TestArchiveResponse,
  projectName = "Moderator Madness copy",
  costMetric?: string,
  inviteUsers = false,
): Promise<TestPlanResponse> {
  const response = await fetch(`${baseUrl}/api/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fixturePlanBody(archived, projectName, costMetric, inviteUsers)),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as TestPlanResponse;
}

function fixturePlanBody(
  archived: TestArchiveResponse,
  projectName: string,
  costMetric?: string,
  inviteUsers = false,
): object {
  return {
    sessionId: archived.sessionId,
    project: {
      name: projectName,
      description: archived.project.description,
      info: archived.project.info,
    },
    milestones: archived.milestones.map((milestone) => ({
      ...milestone,
      name: `${String(milestone["name"])} renamed`,
    })),
    boards: archived.boards.map((board) => ({
      ...board,
      name: `${String(board["name"])} renamed`,
    })),
    users: archived.users.map((user) => ({
      id: user["id"],
      included: true,
    })),
    workItems: archived.workItems,
    inviteUsers,
    includeAssignments: false,
    ...(costMetric === undefined ? {} : { costMetric }),
  };
}

async function planDataset(plan: TestPlanResponse): Promise<ImportDataset> {
  const report = JSON.parse(
    await readFile(join(plan.reportDirectory, "import-plan.json"), "utf8"),
  ) as { readonly dataset?: ImportDataset };
  if (report.dataset === undefined) throw new Error("Plan report did not contain a dataset");
  return structuredClone(report.dataset);
}

async function writeProgressedCreateState(input: {
  readonly path: string;
  readonly dataset: ImportDataset;
  readonly destinationProjectId: number;
}): Promise<void> {
  const state = createImportState({
    zipHash: input.dataset.zipHash,
    sourceProjectId: input.dataset.sourceProject.id,
    toolVersion: "legacy-ui-test",
    sourceSnapshot: input.dataset,
  });
  state.destinationProjectId = input.destinationProjectId;
  state.destinationCreatedByImporter = true;
  state.mappings.project[String(input.dataset.sourceProject.id)] =
    input.destinationProjectId;
  state.completedPhases.push("target");
  await writeFile(input.path, `${JSON.stringify(state, null, 2)}\n`);
}

function executeBody(
  archived: TestArchiveResponse,
  plan: TestPlanResponse,
): object {
  if (
    plan.execution.action === "resume-project" &&
    plan.execution.destinationProjectId === null
  ) {
    throw new Error("Resume plan did not identify its destination project");
  }
  return {
    sessionId: archived.sessionId,
    planRevision: plan.planRevision,
    executionToken: plan.execution.actionToken,
    confirmation:
      plan.execution.action === "resume-project"
        ? {
            resumeProject: true,
            projectName: plan.execution.projectName,
            destinationProjectId: plan.execution.destinationProjectId,
          }
        : {
            createProject: true,
            projectName: plan.execution.projectName,
          },
  };
}

async function waitForTerminalJob(statusUrl: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await fetch(statusUrl);
    expect(response.status).toBe(200);
    const job = (await response.json()) as Record<string, unknown>;
    if (["succeeded", "failed", "blocked"].includes(String(job["status"]))) {
      return job;
    }
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5));
  }
  throw new Error("Execution job did not finish in time");
}

describe("local UI backend", () => {
  it("binds loopback, serves health/static content, and advertises local execution safely", async () => {
    const { address } = await runningServer();

    expect(address.host).toBe("127.0.0.1");
    expect(address.url).toBe(`http://127.0.0.1:${String(address.port)}`);
    const health = await fetch(`${address.url}/api/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(await health.json()).toEqual({
      status: "ok",
      mode: "local-create-project",
      executeEndpoint: true,
      apiKeyConfigured: false,
    });
    const page = await fetch(address.url);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Local UI");
    const execute = await fetch(`${address.url}/api/execute`, { method: "POST" });
    expect(execute.status).toBe(415);
  });

  it("uploads a raw ZIP, validates edits, writes normal reports/manifest, and downloads a plan", async () => {
    const { address, reportDirectory } = await runningServer();
    const zip = createZipFixture(makeValidExportArchiveEntries());

    const upload = await fetch(`${address.url}/api/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: new Uint8Array(zip),
    });
    expect(upload.status).toBe(200);
    const archived = (await upload.json()) as {
      sessionId: string;
      project: { id: number; name: string };
      counts: { workItems: number };
      costMetric: { id: number | null; name: string | null };
      milestones: Array<Record<string, unknown>>;
      boards: unknown[];
      users: Array<Record<string, unknown>>;
      workItems: Array<Record<string, unknown>>;
    };
    expect(archived.project).toEqual({
      id: 240185,
      name: "Moderator Madness",
      description: "",
      info: "",
    });
    expect(archived.counts.workItems).toBe(1);
    expect(archived.costMetric).toEqual({ id: 1, name: "hours" });
    expect(archived.milestones).toEqual([
      expect.objectContaining({ id: 20, name: "Release" }),
    ]);
    expect(archived.users).toEqual([
      expect.objectContaining({ id: 30, username: "owner", included: false }),
    ]);

    const editedWorkItems = archived.workItems.map((item) => ({
      ...item,
      title: "Edited through local UI",
      estimatedCost: 2,
    }));
    const planned = await fetch(`${address.url}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: archived.sessionId,
        milestones: archived.milestones.map((milestone) => ({
          id: milestone["id"],
          name: "Edited milestone through local UI",
        })),
        boards: archived.boards,
        users: archived.users.map((user) => ({ id: user["id"], included: false })),
        workItems: editedWorkItems,
        inviteUsers: false,
        includeAssignments: false,
      }),
    });
    expect(planned.status).toBe(200);
    const planResponse = (await planned.json()) as {
      planRevision: string;
      planDownloadUrl: string;
      manifestDownloadUrl: string;
      manifestPath: string;
      reportDirectory: string;
      summary: { counts: { workItems: { retained: number } } };
    };
    expect(planResponse.summary.counts.workItems.retained).toBe(1);
    const sessionReportDirectory = join(
      reportDirectory,
      "ui-sessions",
      archived.sessionId,
      "revisions",
      planResponse.planRevision,
    );
    expect(planResponse.reportDirectory).toBe(sessionReportDirectory);
    expect(planResponse.manifestPath).toBe(
      join(sessionReportDirectory, "edit-manifest.json"),
    );

    const manifest = JSON.parse(
      await readFile(join(sessionReportDirectory, "edit-manifest.json"), "utf8"),
    ) as {
      schemaVersion: number;
      zipHash: string;
      milestones: Array<{ name: string }>;
      users: Array<{ included: boolean }>;
      includeAssignments: boolean;
      workItems: Array<{ title: string }>;
    };
    expect(manifest.schemaVersion).toBe(4);
    expect(manifest.zipHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(manifest.workItems[0]?.title).toBe("Edited through local UI");
    expect(manifest.milestones[0]?.name).toBe("Edited milestone through local UI");
    expect(manifest.users[0]?.included).toBe(false);
    expect(manifest.includeAssignments).toBe(false);
    for (const file of [
      "preflight-report.json",
      "import-plan.json",
      "import-result.json",
      "final-summary.md",
    ]) {
      expect(await readFile(join(sessionReportDirectory, file), "utf8")).not.toBe("");
    }

    const download = await fetch(`${address.url}${planResponse.planDownloadUrl}`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain("attachment");
    const plan = (await download.json()) as {
      dataset: { users: unknown[]; workItems: Array<{ title: string }> };
    };
    expect(plan.dataset.workItems[0]?.title).toBe("Edited through local UI");
    expect(plan.dataset.users).toEqual([]);

    const manifestDownload = await fetch(
      `${address.url}${planResponse.manifestDownloadUrl}`,
    );
    expect(manifestDownload.status).toBe(200);
    expect(manifestDownload.headers.get("content-disposition")).toContain("attachment");
    expect(await manifestDownload.json()).toEqual(
      expect.objectContaining({
        schemaVersion: 4,
        zipHash: manifest.zipHash,
      }),
    );
  });

  it("keeps report bundles and downloads isolated between sessions", async () => {
    const { address, reportDirectory } = await runningServer();
    const upload = async () => {
      const response = await fetch(`${address.url}/api/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: new Uint8Array(createZipFixture(makeValidExportArchiveEntries())),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as {
        sessionId: string;
        boards: unknown[];
        workItems: Array<Record<string, unknown>>;
      };
    };
    const first = await upload();
    const second = await upload();
    const generate = async (
      archive: Awaited<ReturnType<typeof upload>>,
      title: string,
    ) => {
      const response = await fetch(`${address.url}/api/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: archive.sessionId,
          boards: archive.boards,
          workItems: archive.workItems.map((item) => ({ ...item, title })),
        }),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as {
        planRevision: string;
        planDownloadUrl: string;
        reportDirectory: string;
      };
    };
    const firstPlan = await generate(first, "First session title");
    const secondPlan = await generate(second, "Second session title");

    expect(firstPlan.reportDirectory).toBe(
      join(
        reportDirectory,
        "ui-sessions",
        first.sessionId,
        "revisions",
        firstPlan.planRevision,
      ),
    );
    expect(secondPlan.reportDirectory).toBe(
      join(
        reportDirectory,
        "ui-sessions",
        second.sessionId,
        "revisions",
        secondPlan.planRevision,
      ),
    );
    expect(firstPlan.reportDirectory).not.toBe(secondPlan.reportDirectory);

    const firstDownload = (await (
      await fetch(`${address.url}${firstPlan.planDownloadUrl}`)
    ).json()) as { dataset: { workItems: Array<{ title: string }> } };
    const secondDownload = (await (
      await fetch(`${address.url}${secondPlan.planDownloadUrl}`)
    ).json()) as { dataset: { workItems: Array<{ title: string }> } };
    expect(firstDownload.dataset.workItems[0]?.title).toBe("First session title");
    expect(secondDownload.dataset.workItems[0]?.title).toBe("Second session title");
  });

  it("executes a confirmed immutable plan through the CLI runner and returns sanitized progress", async () => {
    const apiKey = "test-api-key-that-must-not-leak";
    let retainedZipPath = "";
    const runner = vi.fn(async (argv: readonly string[], runtime = {}) => {
      retainedZipPath = optionValue(argv, "--zip");
      expect((await readFile(retainedZipPath)).length).toBeGreaterThan(0);
      expect(JSON.stringify(runtime.manualUserMappings)).not.toContain("999999");
      runtime.onProgress?.({
        level: "info",
        message: `Authenticated with ${apiKey}`,
      });
      runtime.onProgress?.({
        level: "progress",
        section: "Work items",
        current: 1,
        total: 1,
        message: "created source 1",
      });
      const executionReportDirectory = optionValue(argv, "--report-dir");
      await writeFile(
        join(executionReportDirectory, "import-result.json"),
        `${JSON.stringify({
          mode: "execute",
          status: "EXECUTION_COMPLETED",
          destinationProjectId: 987654,
          created: { project: 1, boards: 1, workItems: 1 },
          reused: { project: 0, boards: 1, workItems: 0 },
          skipped: { users: 1 },
          completedPhases: ["target", "boards", "work-items", "verification"],
        })}\n`,
      );
      return 0;
    });
    const { address, controller, stateDirectory } = await runningServer({
      environment: { HACKNPLAN_API_KEY: apiKey },
      executionRunner: runner,
    });
    const archived = await uploadFixture(address.url);
    const plan = await generateFixturePlan(
      address.url,
      archived,
      "Renamed project",
      undefined,
      true,
    );
    expect(plan.execution).toEqual(
      expect.objectContaining({
        action: "create-project",
        projectName: "Renamed project",
        planRevision: plan.planRevision,
        apiKeyConfigured: true,
        inviteUsers: true,
        selectedPeople: 1,
        includeAssignments: false,
        executeUrl: "/api/execute",
      }),
    );
    expect(plan.planRevision).toMatch(/^[a-f0-9]{64}$/u);
    expect(plan.execution.actionToken).not.toBe("");

    // The downloadable report is intentionally not trusted at execution
    // time. Simulate a local edit after review; the runner must still receive
    // the canonical in-memory manifest bound to the confirmed revision.
    await writeFile(plan.manifestPath, `${JSON.stringify({ tampered: true })}\n`);
    await writeFile(
      join(plan.reportDirectory, "user-mapping.json"),
      `${JSON.stringify({ 1: { destinationUserId: 999_999 } })}\n`,
    );

    const started = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(executeBody(archived, plan)),
    });
    expect(started.status).toBe(202);
    const accepted = (await started.json()) as { jobId: string; statusUrl: string };
    const job = await waitForTerminalJob(`${address.url}${accepted.statusUrl}`);
    expect(job["status"]).toBe("succeeded");
    expect(JSON.stringify(job)).not.toContain(apiKey);
    expect(job["progress"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ level: "info", message: "Authenticated with [REDACTED]" }),
        expect.objectContaining({
          level: "progress",
          section: "Work items",
          current: 1,
          total: 1,
        }),
      ]),
    );
    expect(job["result"]).toEqual(
      expect.objectContaining({
        exitCode: 0,
        destinationProjectId: 987654,
        importStatus: "EXECUTION_COMPLETED",
        resumable: true,
        created: expect.objectContaining({ project: 1, workItems: 1 }),
      }),
    );

    expect(runner).toHaveBeenCalledTimes(1);
    const runnerArgv = runner.mock.calls[0]?.[0] ?? [];
    expect(optionValue(runnerArgv, "--zip")).toBe(retainedZipPath);
    const executionReportDirectory = String(job["reportDirectory"]);
    expect(executionReportDirectory.startsWith(`${join(plan.reportDirectory, "executions")}${sep}`)).toBe(true);
    expect(optionValue(runnerArgv, "--report-dir")).toBe(executionReportDirectory);
    const executionManifestPath = optionValue(runnerArgv, "--edit-manifest");
    expect(executionManifestPath).toBe(
      join(executionReportDirectory, "edit-manifest.json"),
    );
    expect(
      JSON.parse(await readFile(executionManifestPath, "utf8")),
    ).toEqual(
      expect.objectContaining({
        schemaVersion: 4,
        project: expect.objectContaining({ name: "Renamed project" }),
        milestones: [expect.objectContaining({ name: "Release renamed" })],
        boards: [expect.objectContaining({ name: "Main board renamed" })],
        users: [expect.objectContaining({ id: 30, included: true })],
        includeAssignments: false,
      }),
    );
    const executionUserMappingPath = optionValue(runnerArgv, "--user-mapping");
    expect(executionUserMappingPath).toBe(
      join(executionReportDirectory, "user-mapping.json"),
    );
    expect(await readFile(executionUserMappingPath, "utf8")).not.toContain("999999");
    expect(optionValue(runnerArgv, "--project-name")).toBe("Renamed project");
    expect(optionValue(runnerArgv, "--state")).toBe(
      join(stateDirectory, `${archived.zipHash}-${plan.planRevision}.json`),
    );
    expect(runnerArgv).toContain("--create-project");
    expect(runnerArgv).toContain("--execute");
    expect(runnerArgv).toContain("--invite-users");
    expect(runnerArgv.join(" ")).not.toContain(apiKey);

    const duplicate = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(executeBody(archived, plan)),
    });
    expect(duplicate.status).toBe(202);
    expect(await duplicate.json()).toEqual(accepted);
    expect(runner).toHaveBeenCalledTimes(1);

    const regenerate = await fetch(`${address.url}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: archived.sessionId,
        project: archived.project,
        boards: archived.boards,
        workItems: archived.workItems,
      }),
    });
    expect(regenerate.status).toBe(409);
    expect(await regenerate.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "PLAN_FROZEN_AFTER_EXECUTION" }),
      }),
    );

    await controller.close();
    await expect(readFile(retainedZipPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(join(plan.reportDirectory, "import-plan.json"), "utf8"),
    ).resolves.not.toBe("");
  });

  it("reuses one compatible legacy revision state and confirms the existing destination", async () => {
    const usedStatePaths: string[] = [];
    const runner = vi.fn<UiExecutionRunner>(async (argv) => {
      usedStatePaths.push(optionValue(argv, "--state"));
      const executionReportDirectory = optionValue(argv, "--report-dir");
      await writeFile(
        join(executionReportDirectory, "import-result.json"),
        `${JSON.stringify({
          mode: "execute",
          status: "EXECUTION_COMPLETED",
          destinationProjectId: 241_744,
          completedPhases: ["target", "verification"],
        })}\n`,
      );
      return 0;
    });
    const { address, stateDirectory } = await runningServer({
      environment: { HACKNPLAN_API_KEY: "configured-test-key" },
      executionRunner: runner,
    });
    const firstArchive = await uploadFixture(address.url);
    const firstPlan = await generateFixturePlan(
      address.url,
      firstArchive,
      "Legacy resumable project",
    );
    const dataset = await planDataset(firstPlan);
    dataset.users[0]!.resolvedEmail = "live-enriched@example.test";
    const legacyRevision =
      firstPlan.planRevision === "b".repeat(64) ? "c".repeat(64) : "b".repeat(64);
    const legacyStatePath = join(
      stateDirectory,
      `${firstArchive.zipHash}-${legacyRevision}.json`,
    );
    await writeProgressedCreateState({
      path: legacyStatePath,
      dataset,
      destinationProjectId: 241_744,
    });

    // A fresh upload session represents reopening the UI after an upgrade.
    const reopenedArchive = await uploadFixture(address.url);
    const resumedPlan = await generateFixturePlan(
      address.url,
      reopenedArchive,
      "Legacy resumable project",
    );
    expect(resumedPlan.execution).toEqual(
      expect.objectContaining({
        action: "resume-project",
        destinationProjectId: 241_744,
        projectName: "Legacy resumable project",
      }),
    );

    const wrongAction = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: reopenedArchive.sessionId,
        planRevision: resumedPlan.planRevision,
        executionToken: resumedPlan.execution.actionToken,
        confirmation: {
          createProject: true,
          projectName: resumedPlan.execution.projectName,
        },
      }),
    });
    expect(wrongAction.status).toBe(400);
    expect(await wrongAction.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "PROJECT_NAME_CONFIRMATION_MISMATCH" }),
      }),
    );
    expect(runner).not.toHaveBeenCalled();

    const started = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(executeBody(reopenedArchive, resumedPlan)),
    });
    expect(started.status).toBe(202);
    const accepted = (await started.json()) as { readonly statusUrl: string };
    const terminal = await waitForTerminalJob(`${address.url}${accepted.statusUrl}`);
    expect(terminal).toEqual(
      expect.objectContaining({
        action: "resume-project",
        destinationProjectId: 241_744,
        status: "succeeded",
      }),
    );
    expect(usedStatePaths).toEqual([legacyStatePath]);
    expect(runner.mock.calls[0]?.[0]).toContain("--create-project");
  });

  it("fails closed when multiple progressed legacy states match the same plan", async () => {
    const runner = vi.fn<UiExecutionRunner>();
    const { address, stateDirectory } = await runningServer({ executionRunner: runner });
    const firstArchive = await uploadFixture(address.url);
    const firstPlan = await generateFixturePlan(
      address.url,
      firstArchive,
      "Ambiguous legacy project",
    );
    const dataset = await planDataset(firstPlan);
    await writeProgressedCreateState({
      path: join(stateDirectory, `${firstArchive.zipHash}-${"c".repeat(64)}.json`),
      dataset,
      destinationProjectId: 241_744,
    });
    await writeProgressedCreateState({
      path: join(stateDirectory, `${firstArchive.zipHash}-${"d".repeat(64)}.json`),
      dataset,
      destinationProjectId: 241_745,
    });

    const reopenedArchive = await uploadFixture(address.url);
    const response = await fetch(`${address.url}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        fixturePlanBody(reopenedArchive, "Ambiguous legacy project"),
      ),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "COMPATIBLE_RESUME_STATE_AMBIGUOUS",
        }),
      }),
    );
    expect(runner).not.toHaveBeenCalled();
  });

  it("does not treat a snapshot-only legacy state as resumable progress", async () => {
    const { address, stateDirectory } = await runningServer();
    const firstArchive = await uploadFixture(address.url);
    const firstPlan = await generateFixturePlan(
      address.url,
      firstArchive,
      "No legacy progress",
    );
    const dataset = await planDataset(firstPlan);
    const emptyState = createImportState({
      zipHash: dataset.zipHash,
      sourceProjectId: dataset.sourceProject.id,
      toolVersion: "legacy-ui-test",
      sourceSnapshot: dataset,
    });
    await writeFile(
      join(stateDirectory, `${firstArchive.zipHash}-${"e".repeat(64)}.json`),
      `${JSON.stringify(emptyState, null, 2)}\n`,
    );

    const reopenedArchive = await uploadFixture(address.url);
    const plan = await generateFixturePlan(
      address.url,
      reopenedArchive,
      "No legacy progress",
    );
    expect(plan.execution).toEqual(
      expect.objectContaining({
        action: "create-project",
        destinationProjectId: null,
      }),
    );
  });

  it("fails closed when a matching state filename contains another ZIP hash", async () => {
    const { address, stateDirectory } = await runningServer();
    const firstArchive = await uploadFixture(address.url);
    const firstPlan = await generateFixturePlan(
      address.url,
      firstArchive,
      "Misnamed legacy state",
    );
    const wrongDataset = await planDataset(firstPlan);
    wrongDataset.zipHash = "f".repeat(64);
    await writeProgressedCreateState({
      path: join(stateDirectory, `${firstArchive.zipHash}-${"e".repeat(64)}.json`),
      dataset: wrongDataset,
      destinationProjectId: 241_744,
    });

    const reopenedArchive = await uploadFixture(address.url);
    const response = await fetch(`${address.url}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        fixturePlanBody(reopenedArchive, "Misnamed legacy state"),
      ),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "RESUME_STATE_ARCHIVE_MISMATCH" }),
      }),
    );
  });

  it("fails closed when an exact-ZIP state names another source project", async () => {
    const { address, stateDirectory } = await runningServer();
    const firstArchive = await uploadFixture(address.url);
    const firstPlan = await generateFixturePlan(
      address.url,
      firstArchive,
      "Mismatched source state",
    );
    const wrongDataset = await planDataset(firstPlan);
    wrongDataset.sourceProject.id = 999_999;
    await writeProgressedCreateState({
      path: join(stateDirectory, `${firstArchive.zipHash}-${"e".repeat(64)}.json`),
      dataset: wrongDataset,
      destinationProjectId: 241_744,
    });

    const reopenedArchive = await uploadFixture(address.url);
    const response = await fetch(`${address.url}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        fixturePlanBody(reopenedArchive, "Mismatched source state"),
      ),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "RESUME_STATE_SOURCE_MISMATCH" }),
      }),
    );
  });

  it("rejects stale, forged, unconfirmed, and uncredentialed execution requests before the runner", async () => {
    const runner = vi.fn<UiExecutionRunner>();
    const { address } = await runningServer({ executionRunner: runner });
    const archived = await uploadFixture(address.url);
    const plan = await generateFixturePlan(address.url, archived, "Safe project name");
    const valid = executeBody(archived, plan) as {
      sessionId: string;
      planRevision: string;
      executionToken: string;
      confirmation: { createProject: true; projectName: string };
    };

    const cases = [
      {
        body: { ...valid, planRevision: "0".repeat(64) },
        status: 409,
        code: "STALE_PLAN_REVISION",
      },
      {
        body: { ...valid, executionToken: "forged-token" },
        status: 403,
        code: "INVALID_EXECUTION_TOKEN",
      },
      {
        body: {
          ...valid,
          confirmation: { createProject: true, projectName: "Wrong project" },
        },
        status: 400,
        code: "PROJECT_NAME_CONFIRMATION_MISMATCH",
      },
      {
        body: valid,
        status: 409,
        code: "API_KEY_REQUIRED",
      },
    ] as const;

    for (const testCase of cases) {
      const response = await fetch(`${address.url}/api/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(testCase.body),
      });
      expect(response.status).toBe(testCase.status);
      expect(await response.json()).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({ code: testCase.code }),
        }),
      );
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it("permits only one global mutation job at a time", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolvePromise) => {
      releaseFirst = resolvePromise;
    });
    let calls = 0;
    const runner = vi.fn<UiExecutionRunner>(async (argv) => {
      calls += 1;
      if (calls === 1) await firstGate;
      const directory = optionValue(argv, "--report-dir");
      await writeFile(
        join(directory, "import-result.json"),
        `${JSON.stringify({
          mode: "execute",
          status: "EXECUTION_COMPLETED",
          destinationProjectId: 800_000 + calls,
          completedPhases: ["verification"],
        })}\n`,
      );
      return 0;
    });
    const { address } = await runningServer({
      environment: { HACKNPLAN_API_KEY: "configured-test-key" },
      executionRunner: runner,
    });
    const firstArchive = await uploadFixture(address.url);
    const secondArchive = await uploadFixture(address.url);
    const firstPlan = await generateFixturePlan(address.url, firstArchive, "First project");
    const secondPlan = await generateFixturePlan(address.url, secondArchive, "Second project");

    const firstStart = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(executeBody(firstArchive, firstPlan)),
    });
    expect(firstStart.status).toBe(202);
    const firstAccepted = (await firstStart.json()) as { statusUrl: string };
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));

    const competing = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(executeBody(secondArchive, secondPlan)),
    });
    expect(competing.status).toBe(409);
    expect(await competing.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "EXECUTION_BUSY" }),
      }),
    );
    expect(runner).toHaveBeenCalledTimes(1);

    releaseFirst();
    const terminal = await waitForTerminalJob(`${address.url}${firstAccepted.statusUrl}`);
    expect(terminal["status"]).toBe("succeeded");
  });

  it("retries a failed partial execution with the same resumable state path", async () => {
    const statePaths: string[] = [];
    let attempt = 0;
    const runner = vi.fn<UiExecutionRunner>(async (argv) => {
      attempt += 1;
      statePaths.push(optionValue(argv, "--state"));
      const directory = optionValue(argv, "--report-dir");
      await writeFile(
        join(directory, "import-result.json"),
        `${JSON.stringify({
          mode: "execute",
          status: attempt === 1 ? "EXECUTION_FAILED" : "EXECUTION_COMPLETED",
          destinationProjectId: 765_432,
          completedPhases: ["target"],
          ...(attempt === 1 ? { error: "temporary failure" } : {}),
        })}\n`,
      );
      return attempt === 1 ? 1 : 0;
    });
    const { address } = await runningServer({
      environment: { HACKNPLAN_API_KEY: "configured-test-key" },
      executionRunner: runner,
    });
    const archived = await uploadFixture(address.url);
    const plan = await generateFixturePlan(address.url, archived, "Resumable project");
    const body = JSON.stringify(executeBody(archived, plan));

    const firstStart = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    const firstAccepted = (await firstStart.json()) as { jobId: string; statusUrl: string };
    const failed = await waitForTerminalJob(`${address.url}${firstAccepted.statusUrl}`);
    expect(failed).toEqual(
      expect.objectContaining({
        status: "failed",
        result: expect.objectContaining({
          destinationProjectId: 765_432,
          resumable: true,
        }),
      }),
    );

    const retryStart = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(retryStart.status).toBe(202);
    const retryAccepted = (await retryStart.json()) as { jobId: string; statusUrl: string };
    expect(retryAccepted.jobId).not.toBe(firstAccepted.jobId);
    const succeeded = await waitForTerminalJob(`${address.url}${retryAccepted.statusUrl}`);
    expect(succeeded["status"]).toBe("succeeded");
    expect(statePaths).toHaveLength(2);
    expect(statePaths[1]).toBe(statePaths[0]);
  });

  it("treats a missing success report as ambiguous and refuses an automatic retry", async () => {
    const runner = vi.fn<UiExecutionRunner>(async () => 0);
    const { address } = await runningServer({
      environment: { HACKNPLAN_API_KEY: "configured-test-key" },
      executionRunner: runner,
    });
    const archived = await uploadFixture(address.url);
    const plan = await generateFixturePlan(address.url, archived, "Unconfirmed project");
    const body = JSON.stringify(executeBody(archived, plan));

    const firstStart = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(firstStart.status).toBe(202);
    const accepted = (await firstStart.json()) as { statusUrl: string };
    const failed = await waitForTerminalJob(`${address.url}${accepted.statusUrl}`);
    expect(failed).toEqual(
      expect.objectContaining({
        status: "failed",
        result: expect.objectContaining({
          exitCode: 0,
          destinationProjectId: null,
          importStatus: "EXECUTION_FAILED",
          resumable: false,
          error: expect.stringContaining("outcome is unconfirmed"),
        }),
      }),
    );

    const retry = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(retry.status).toBe(409);
    expect(await retry.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "EXECUTION_OUTCOME_AMBIGUOUS" }),
      }),
    );
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("fails closed on malformed, unrecognized, and destination-less completion reports", async () => {
    const runner = vi.fn<UiExecutionRunner>(async (argv) => {
      const projectName = optionValue(argv, "--project-name");
      const directory = optionValue(argv, "--report-dir");
      if (projectName === "Malformed report") {
        await writeFile(join(directory, "import-result.json"), "{not-json");
      } else if (projectName === "Unrecognized status") {
        await writeFile(
          join(directory, "import-result.json"),
          `${JSON.stringify({
            mode: "execute",
            status: "SOMETHING_UNEXPECTED",
            destinationProjectId: 456_789,
            completedPhases: ["target"],
          })}\n`,
        );
      } else {
        await writeFile(
          join(directory, "import-result.json"),
          `${JSON.stringify({
            mode: "execute",
            status: "EXECUTION_COMPLETED",
            destinationProjectId: null,
            completedPhases: [],
          })}\n`,
        );
      }
      return 0;
    });
    const { address } = await runningServer({
      environment: { HACKNPLAN_API_KEY: "configured-test-key" },
      executionRunner: runner,
    });

    const cases = [
      { projectName: "Malformed report", destinationProjectId: null, resumable: false },
      { projectName: "Unrecognized status", destinationProjectId: 456_789, resumable: true },
      { projectName: "Destinationless report", destinationProjectId: null, resumable: false },
    ] as const;
    for (const testCase of cases) {
      const archived = await uploadFixture(address.url);
      const plan = await generateFixturePlan(address.url, archived, testCase.projectName);
      const started = await fetch(`${address.url}/api/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(executeBody(archived, plan)),
      });
      expect(started.status).toBe(202);
      const accepted = (await started.json()) as { statusUrl: string };
      const failed = await waitForTerminalJob(`${address.url}${accepted.statusUrl}`);
      expect(failed).toEqual(
        expect.objectContaining({
          status: "failed",
          result: expect.objectContaining({
            importStatus: "EXECUTION_FAILED",
            destinationProjectId: testCase.destinationProjectId,
            resumable: testCase.resumable,
            error: expect.any(String),
          }),
        }),
      );
    }
  });

  it("rejects forged Host, Origin, and cross-site mutation requests", async () => {
    const { address } = await runningServer();
    const badHost = await rawGet(`${address.url}/api/health`, {
      Host: `evil.invalid:${String(address.port)}`,
    });
    expect(badHost.status).toBe(400);
    expect(badHost.body).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "INVALID_HOST" }) }),
    );

    const archiveBytes = new Uint8Array(
      createZipFixture(makeValidExportArchiveEntries()),
    );
    const badOrigin = await fetch(`${address.url}/api/archive`, {
      method: "POST",
      headers: {
        "Content-Type": "application/zip",
        Origin: "https://attacker.invalid",
      },
      body: archiveBytes,
    });
    expect(badOrigin.status).toBe(403);
    expect(await badOrigin.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "CROSS_ORIGIN_REQUEST_REJECTED" }),
      }),
    );

    const crossSite = await fetch(`${address.url}/api/archive`, {
      method: "POST",
      headers: {
        "Content-Type": "application/zip",
        "Sec-Fetch-Site": "cross-site",
      },
      body: archiveBytes,
    });
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "CROSS_SITE_REQUEST_REJECTED" }),
      }),
    );
  });

  it("expires in-memory sessions after one hour while retaining their report bundle", async () => {
    const initialNow = Date.now();
    let currentNow = initialNow;
    vi.spyOn(Date, "now").mockImplementation(() => currentNow);
    const { address } = await runningServer();
    const upload = await fetch(`${address.url}/api/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: new Uint8Array(createZipFixture(makeValidExportArchiveEntries())),
    });
    const archived = (await upload.json()) as {
      sessionId: string;
      boards: unknown[];
      workItems: unknown[];
    };
    const planned = await fetch(`${address.url}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: archived.sessionId,
        boards: archived.boards,
        workItems: archived.workItems,
      }),
    });
    expect(planned.status).toBe(200);
    const planResponse = (await planned.json()) as { reportDirectory: string };
    const sessionPlanPath = join(planResponse.reportDirectory, "import-plan.json");

    currentNow += 60 * 60 * 1_000;
    const expired = await fetch(`${address.url}/api/plan/${archived.sessionId}`);
    expect(expired.status).toBe(404);
    expect(await expired.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "SESSION_NOT_FOUND" }),
      }),
    );
    expect(await readFile(sessionPlanPath, "utf8")).not.toBe("");
  });

  it("rejects wrong content types and invalid relationship edits", async () => {
    const { address } = await runningServer();
    const wrongType = await fetch(`${address.url}/api/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(wrongType.status).toBe(415);

    const upload = await fetch(`${address.url}/api/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: new Uint8Array(createZipFixture(makeValidExportArchiveEntries())),
    });
    const archived = (await upload.json()) as {
      sessionId: string;
      boards: Array<Record<string, unknown>>;
      workItems: Array<Record<string, unknown>>;
    };
    const planned = await fetch(`${address.url}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: archived.sessionId,
        boards: archived.boards,
        workItems: archived.workItems.map((item) => ({ ...item, stageId: 999 })),
      }),
    });
    expect(planned.status).toBe(400);
    expect(await planned.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "UNKNOWN_RELATIONSHIP_ID" }),
      }),
    );
  });

  it("passes an explicit cost metric through to the runner and binds it to the reviewed revision", async () => {
    const apiKey = "hp_ui_cost_metric_key";
    const argvByRun: string[][] = [];
    const runner = vi.fn(async (argv: readonly string[]) => {
      argvByRun.push([...argv]);
      const executionReportDirectory = String(
        argv[argv.indexOf("--report-dir") + 1],
      );
      await mkdir(executionReportDirectory, { recursive: true });
      await writeFile(
        join(executionReportDirectory, "import-result.json"),
        `${JSON.stringify({
          mode: "execute",
          status: "EXECUTION_COMPLETED",
          destinationProjectId: 424242,
          created: { project: 1 },
          completedPhases: ["target"],
        })}
`,
      );
      return 0;
    });
    const { address } = await runningServer({
      environment: { HACKNPLAN_API_KEY: apiKey },
      executionRunner: runner,
    });
    const archived = await uploadFixture(address.url);

    // The ZIP metric is used when no override is supplied. An explicit CLI/API
    // override remains part of the reviewed revision for forward compatibility.
    const withoutMetric = await generateFixturePlan(address.url, archived, "Template copy");
    expect(withoutMetric.execution.costMetric).toBe("hours");
    const plan = await generateFixturePlan(address.url, archived, "Template copy", "  points  ");
    expect(plan.execution.costMetric).toBe("points");
    expect(plan.planRevision).not.toBe(withoutMetric.planRevision);

    const started = await fetch(`${address.url}/api/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(executeBody(archived, plan)),
    });
    expect(started.status).toBe(202);
    const accepted = (await started.json()) as { jobId: string; statusUrl: string };
    const job = await waitForTerminalJob(`${address.url}${accepted.statusUrl}`);
    expect(job["status"]).toBe("succeeded");

    const argv = argvByRun.at(-1) ?? [];
    expect(argv).toContain("--cost-metric");
    expect(argv[argv.indexOf("--cost-metric") + 1]).toBe("points");
  });

  it("refuses cost metrics that could be reinterpreted as runner flags", async () => {
    const { address } = await runningServer();
    const archived = await uploadFixture(address.url);
    for (const costMetric of ["--execute", "hours\u0000", "x".repeat(65)]) {
      const response = await fetch(`${address.url}/api/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: archived.sessionId,
          boards: archived.boards,
          workItems: archived.workItems,
          costMetric,
        }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({ code: "INVALID_PLAN_REQUEST" }),
        }),
      );
    }
  });
});
