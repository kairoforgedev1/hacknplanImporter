import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { loadExport, type LoadedExport } from "../archive/index.js";
import { HacknPlanClient } from "../hacknplan/index.js";
import {
  executeImport,
  HacknPlanImportAdapter,
  validateImportDataset,
  type ImportDataset,
  type ImportOptions,
  type ImportProgressEvent,
  type ImportTarget,
} from "../importer/index.js";
import {
  applyEditManifest,
  buildImportPlan,
  costMetricFromExportId,
  type AppliedEditManifest,
  type BuildImportPlanOptions,
  type ImportPlan,
  type PlanMessage,
  type PlannedTarget,
} from "../planning/index.js";
import { writeJsonReport } from "../reporting/index.js";
import {
  acquireExecutionLock,
  importDatasetFromState,
  JsonFileImportStateStore,
  JsonImportStateStore,
  readImportStateFile,
  type ImportState,
  type ImportStateStore,
} from "../state/index.js";
import { verifyImport, type VerificationReport } from "../verification/index.js";
import { TOOL_VERSION } from "../version.js";
import { ConsoleProgress, type ConsoleProgressEvent } from "./console.js";
import {
  inspectLiveData,
  readUserMappingFile,
  type LiveInspection,
  type LivePreflightWarning,
  type ManualUserResolution,
} from "./live-preflight.js";
import { parseCliOptions, type CliOptions } from "./options.js";
import {
  writeBlockedExecutionResult,
  writeDryRunResult,
  writeExecutionReports,
  writeFailedExecutionReports,
  writeFinalSummary,
  writePlanningReports,
  writeVerificationOnlyReports,
} from "./reports.js";

export interface CliRuntime {
  readonly environment?: NodeJS.ProcessEnv;
  /** Receives only events already redacted by ConsoleProgress. */
  readonly onProgress?: (event: ConsoleProgressEvent) => void;
  /** Optional trusted in-memory input used by the local UI instead of rereading a mutable file. */
  readonly manualUserMappings?: Readonly<Record<string, ManualUserResolution>>;
}

/** Runs one CLI invocation and returns the desired process exit code. */
export async function runCli(
  argv: readonly string[],
  runtime: CliRuntime = {},
): Promise<number> {
  const options = parseCliOptions(argv);
  const environment = runtime.environment ?? process.env;
  const apiKey = nonblank(environment["HACKNPLAN_API_KEY"]);
  const consoleProgress = new ConsoleProgress({
    verbose: options.verbose,
    secrets: apiKey === undefined ? [] : [apiKey],
    ...(runtime.onProgress === undefined ? {} : { onEvent: runtime.onProgress }),
  });
  consoleProgress.banner(options.execute);

  try {
    if (options.verify) {
      return await runVerificationOnly(options, apiKey, consoleProgress);
    }
    return await runArchiveImport(
      options,
      apiKey,
      consoleProgress,
      runtime.manualUserMappings,
    );
  } catch (error: unknown) {
    consoleProgress.error(safeErrorMessage(error, apiKey));
    return 1;
  }
}

async function runArchiveImport(
  options: CliOptions,
  apiKey: string | undefined,
  progress: ConsoleProgress,
  trustedManualUserMappings?: Readonly<Record<string, ManualUserResolution>>,
): Promise<number> {
  const zipPath = options.zip;
  if (zipPath === undefined) throw new Error("--zip is required");

  let loaded: LoadedExport;
  try {
    loaded = await loadExport(zipPath);
  } catch (error: unknown) {
    await writeJsonReport(join(options.reportDir, "preflight-report.json"), {
      schemaVersion: 1,
      ok: false,
      zipPath: resolve(zipPath),
      errors: [
        {
          code: "ARCHIVE_PREFLIGHT_FAILED",
          message: safeErrorMessage(error, apiKey),
        },
      ],
    });
    throw error;
  }

  await writeJsonReport(join(options.reportDir, "preflight-report.json"), {
    schemaVersion: 1,
    zipHash: loaded.zipHash,
    archive: loaded.archive,
    ...loaded.preflight,
  });
  printArchiveSummary(loaded, progress);
  if (!loaded.preflight.ok) {
    for (const issue of loaded.preflight.errors) {
      progress.error(`${issue.code}: ${issue.message}`);
    }
    progress.info(`Preflight report: ${resolve(options.reportDir)}`);
    return 1;
  }

  const appliedEdits =
    options.editManifest === undefined
      ? undefined
      : await loadEditManifest(options.editManifest, loaded);
  const importModel = appliedEdits?.model ?? loaded.model;
  if (appliedEdits !== undefined) {
    const counts = appliedEdits.summary.counts;
    progress.success(
      `Edit manifest applied: ${String(counts.workItems.retained)}/${String(counts.workItems.source)} work items and ${String(counts.boards.retained)}/${String(counts.boards.source)} boards retained`,
    );
  }

  const stateStore = importStateStore(options);
  const sourceProjectId = importModel.projects[0]?.projectId;
  if (sourceProjectId === undefined) {
    throw new Error("The validated archive has no source project ID");
  }
  const executionStatePath = options.execute
    ? stateStore.pathForHash?.(loaded.zipHash)
    : undefined;
  if (options.execute && executionStatePath === undefined) {
    throw new Error("Live execution requires a filesystem-backed import-state store");
  }
  const executionLock =
    executionStatePath === undefined
      ? undefined
      : await acquireExecutionLock(executionStatePath, loaded.zipHash).catch(
          async (error: unknown) => {
            await writeBlockedExecutionResult({
              reportDirectory: options.reportDir,
              zipHash: loaded.zipHash,
              sourceProjectId,
              errorMessage: safeErrorMessage(error, apiKey),
            });
            throw error;
          },
        );
  try {
  const shouldInspectResumeState =
    options.execute || options.createProject || options.targetProjectId !== undefined;
  const existingState = shouldInspectResumeState
    ? await stateStore.load(loaded.zipHash)
    : undefined;

  const manualMappings =
    trustedManualUserMappings ?? await readUserMappingFile(options.userMapping);
  let client: HacknPlanClient | undefined;
  let live: LiveInspection | undefined;
  let liveFailure: string | undefined;

  if (apiKey === undefined) {
    progress.warn(
      "HACKNPLAN_API_KEY is not set; continuing with archive-only, read-only analysis",
    );
  } else {
    client = createClient(apiKey, options, progress);
    progress.info("Authenticating and inspecting accessible HacknPlan data (read-only)...");
    try {
      const inspectionTargetId = liveInspectionTargetId(options, existingState);
      live = await inspectLiveData({
        client,
        model: importModel,
        ...(inspectionTargetId === undefined
          ? {}
          : { targetProjectId: inspectionTargetId }),
        manualUserMappings: manualMappings,
      });
      progress.success("HacknPlan authentication and read-only inspection completed");
    } catch (error: unknown) {
      liveFailure = safeErrorMessage(error, apiKey);
      progress.error(`Live API preflight failed: ${liveFailure}`);
    }
  }

  // Resume safety must be evaluated against the exact dataset selected by the
  // ZIP-bound edit manifest, not every row that happened to exist in the ZIP.
  const resume = assessResumeState(options, { model: importModel }, live, existingState);

  const buildOptions: BuildImportPlanOptions = {
    target: plannedTarget(options, live, resume.safeExistingTargetResume),
    userResolutions: live?.userResolutions ?? manualMappings,
    ...(live?.destinationMasterData === undefined
      ? {}
      : { destinationMasterData: live.destinationMasterData }),
    ...(options.sourceTimezone === undefined
      ? {}
      : { sourceTimezone: options.sourceTimezone }),
  };
  let plan = buildImportPlan(importModel, {
    ...buildOptions,
    zipHash: loaded.zipHash,
  });
  plan = applyAdvancedMasterDataPolicy(plan, options.allowMasterDataCreate);
  plan = addPlanMessages(plan, {
    warnings: [
      ...planWarnings(
        options,
        apiKey,
        live,
        plan.dataset.sourceProject.costMetricId,
      ),
      ...(appliedEdits === undefined
        ? []
        : [
            {
              code: "EDIT_MANIFEST_APPLIED",
              message: `Applied ZIP-bound edit manifest with ${String(appliedEdits.summary.counts.workItems.retained)} retained work items and ${String(appliedEdits.summary.counts.boards.retained)} retained boards`,
            },
            ...appliedEdits.summary.warnings.map((warning) => ({
              code: warning.code,
              message: warning.message,
            })),
          ]),
      ...(resume.safeExistingTargetResume
        ? [
            {
              code: "SAFE_RESUME_STATE_MATCHED",
              message:
                "Live destination work-item IDs exactly match this archive's persisted mappings; nonempty-target refusal is satisfied for this resume",
            },
          ]
        : []),
      ...(resume.safeCreatedProjectResume
        ? [
            {
              code: "SAFE_CREATED_PROJECT_RESUME_MATCHED",
              message:
                "The importer-created destination project in local state was re-read successfully; project creation will be resumed rather than repeated",
            },
          ]
        : []),
    ],
    errors: [
      ...planErrors(
        options,
        apiKey,
        live,
        liveFailure,
        resume.safeCreatedProjectResume,
        plan.dataset.sourceProject.costMetricId,
      ),
      ...resume.errors,
      ...destinationStructureErrors(plan, live),
    ],
  });

  await writePlanningReports({
    reportDirectory: options.reportDir,
    preflight: appliedEdits?.preflight ?? loaded.preflight,
    plan,
    archive: loaded.archive,
    userMappingPath: options.userMapping,
  });
  printPlanSummary(plan, progress);

  if (!options.execute) {
    await writeDryRunResult(options.reportDir, plan);
    await writeFinalSummary({ reportDirectory: options.reportDir, plan });
    if (plan.errors.length === 0) {
      progress.success("Dry run complete; zero remote mutation calls were made");
    } else {
      progress.warn(
        `Dry run complete with ${String(plan.errors.length)} execution blocker(s); zero remote mutation calls were made`,
      );
    }
    progress.info(`Reports: ${resolve(options.reportDir)}`);
    return liveFailure === undefined ? 0 : 1;
  }

  if (apiKey === undefined || client === undefined) {
    const message = "--execute requires HACKNPLAN_API_KEY in the environment";
    await writeFailedExecutionReports({
      reportDirectory: options.reportDir,
      plan,
      errorMessage: message,
      blocked: true,
    });
    throw new Error(message);
  }
  if (!plan.readyForExecution) {
    const message = `Execution blocked by ${String(plan.errors.length)} import-plan error(s); review import-plan.json before retrying`;
    await writeFailedExecutionReports({
      reportDirectory: options.reportDir,
      plan,
      errorMessage: message,
      blocked: true,
    });
    throw new Error(message);
  }

    const adapter = new HacknPlanImportAdapter(client);
    const importOptions = executionOptions(
      options,
      live,
      plan.dataset.sourceProject.costMetricId,
      progress,
    );
    let result;
    try {
      result = await executeImport(
        structuredClone(plan.dataset) as ImportDataset,
        importOptions,
        { client: adapter, stateStore },
      );
    } catch (error: unknown) {
      const state = await stateStore.load(plan.zipHash).catch(() => undefined);
      await writeFailedExecutionReports({
        reportDirectory: options.reportDir,
        plan,
        errorMessage: safeErrorMessage(error, apiKey),
        ...(state === undefined ? {} : { state }),
      });
      throw error;
    }
    await writeExecutionReports(
      options.reportDir,
      result,
      {
        preflight: appliedEdits?.preflight ?? loaded.preflight,
        plan,
        archive: loaded.archive,
      },
      options.userMapping,
    );
    await writeFinalSummary({
      reportDirectory: options.reportDir,
      plan,
      execution: result,
    });

    const destinationId = result.reports.importResult.destinationProjectId;
    progress.success(
      `Execution phases finished for destination project ${String(destinationId ?? "unknown")}`,
    );
    if (result.state !== undefined) {
      progress.info(`Resume state: ${stateStore.pathForHash?.(result.state.zipHash) ?? "unknown"}`);
    }
    progress.info(`Reports: ${resolve(options.reportDir)}`);
    const verification = asVerificationReport(result.reports.verificationReport);
    if (verification !== undefined && !verification.ok) {
      progress.warn(
        `Verification found ${String(verification.differences.length)} difference(s); see verification-report.json`,
      );
      return 1;
    }
    return 0;
  } finally {
    await executionLock?.release();
  }
}

async function loadEditManifest(
  path: string,
  loaded: LoadedExport,
): Promise<AppliedEditManifest> {
  const absolutePath = resolve(path);
  const manifestStat = await stat(absolutePath);
  if (!manifestStat.isFile()) {
    throw new Error(`Edit manifest is not a regular file: ${absolutePath}`);
  }
  const maximumBytes = 192 * 1024 * 1024;
  if (manifestStat.size > maximumBytes) {
    throw new Error("Edit manifest exceeds the 192 MiB safety limit");
  }
  const text = await readFile(absolutePath, "utf8");
  if (Buffer.byteLength(text, "utf8") > maximumBytes) {
    throw new Error("Edit manifest exceeds the 192 MiB safety limit");
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Edit manifest is not valid JSON: ${absolutePath}`);
  }
  return applyEditManifest(
    { model: loaded.model, zipHash: loaded.zipHash },
    value,
  );
}

async function runVerificationOnly(
  options: CliOptions,
  apiKey: string | undefined,
  progress: ConsoleProgress,
): Promise<number> {
  if (apiKey === undefined) {
    throw new Error("Verification requires HACKNPLAN_API_KEY in the environment");
  }
  if (options.state === undefined || options.targetProjectId === undefined) {
    throw new Error("Verification requires --state and --target-project-id");
  }
  const state = await readImportStateFile(options.state);
  if (state.destinationProjectId !== options.targetProjectId) {
    throw new Error(
      `Import state belongs to destination project ${String(state.destinationProjectId ?? "unmapped")}, not ${String(options.targetProjectId)}`,
    );
  }

  let dataset: ImportDataset;
  if (state.sourceSnapshot !== undefined) {
    dataset = importDatasetFromState(state);
    if (options.zip !== undefined) {
      const loaded = await loadExport(options.zip);
      if (!loaded.preflight.ok) {
        throw new Error("The optional verification ZIP failed preflight validation");
      }
      if (loaded.zipHash !== state.zipHash) {
        throw new Error("The optional verification ZIP does not match the import-state hash");
      }
    }
  } else {
    if (options.zip === undefined) {
      throw new Error(
        "This legacy state has no source snapshot; provide its original ZIP with --zip",
      );
    }
    const loaded = await loadExport(options.zip);
    if (!loaded.preflight.ok) {
      throw new Error("The verification ZIP failed preflight validation");
    }
    if (loaded.zipHash !== state.zipHash) {
      throw new Error("The verification ZIP does not match the import-state hash");
    }
    const plan = buildImportPlan(loaded, {
      target: {
        mode: "existing",
        projectId: options.targetProjectId,
        allowNonemptyTarget: true,
      },
      ...(options.sourceTimezone === undefined
        ? {}
        : { sourceTimezone: options.sourceTimezone }),
    });
    dataset = structuredClone(plan.dataset) as ImportDataset;
  }

  validateImportDataset(dataset);
  const client = createClient(apiKey, options, progress);
  progress.info("Authenticating for read-only verification...");
  await client.getCurrentUser();
  const verification = await verifyImport({
    dataset,
    state,
    client: new HacknPlanImportAdapter(client),
  });
  await writeVerificationOnlyReports({
    reportDirectory: options.reportDir,
    state,
    verification,
  });
  if (verification.ok) {
    progress.success(
      `Verification passed for ${String(verification.foundWorkItems)} mapped work items`,
    );
  } else {
    progress.warn(
      `Verification found ${String(verification.differences.length)} difference(s)`,
    );
  }
  progress.info(`Reports: ${resolve(options.reportDir)}`);
  return verification.ok ? 0 : 1;
}

function createClient(
  apiKey: string,
  options: CliOptions,
  progress: ConsoleProgress,
): HacknPlanClient {
  return new HacknPlanClient({
    apiKey,
    requestsPerSecond: 4,
    maxConcurrency: 1,
    allowedDownloadHosts: options.attachmentDownloadHosts,
    ...(options.attachmentFormField === undefined
      ? {}
      : { multipartPartName: options.attachmentFormField }),
    logger: {
      debug: (message, details) => progress.debug(`API: ${message}`, details),
      info: (message) => progress.debug(`API: ${message}`),
      warn: (message) => progress.warn(`API: ${message}`),
      error: (message) => progress.error(`API: ${message}`),
    },
  });
}

function importStateStore(options: CliOptions): ImportStateStore {
  return options.state === undefined
    ? new JsonImportStateStore(options.stateDir)
    : new JsonFileImportStateStore(options.state);
}

function liveInspectionTargetId(
  options: CliOptions,
  state: ImportState | undefined,
): number | undefined {
  if (options.targetProjectId !== undefined) return options.targetProjectId;
  if (
    options.createProject &&
    state?.destinationCreatedByImporter === true &&
    state.destinationProjectId !== undefined
  ) {
    return state.destinationProjectId;
  }
  return undefined;
}

export interface ResumeAssessment {
  readonly safeExistingTargetResume: boolean;
  readonly safeCreatedProjectResume: boolean;
  readonly errors: readonly PlanMessage[];
}

/**
 * Allows the normal nonempty-target guard to be satisfied only when every live
 * work item is exactly accounted for by this archive's persisted ID mappings.
 */
export function assessResumeState(
  options: Pick<CliOptions, "createProject" | "targetProjectId">,
  loaded: Pick<LoadedExport, "model">,
  live: LiveInspection | undefined,
  state: ImportState | undefined,
): ResumeAssessment {
  if (state === undefined) {
    return {
      safeExistingTargetResume: false,
      safeCreatedProjectResume: false,
      errors: [],
    };
  }
  const errors: PlanMessage[] = [];
  const sourceProjectId = loaded.model.projects[0]?.projectId;
  if (sourceProjectId === undefined || state.sourceProjectId !== sourceProjectId) {
    errors.push({
      code: "RESUME_STATE_SOURCE_MISMATCH",
      message: "Persisted import state belongs to a different source project",
    });
  }

  const destinationProjectId = state.destinationProjectId;
  const mappedProjectId =
    sourceProjectId === undefined
      ? undefined
      : state.mappings.project[String(sourceProjectId)];
  if (
    destinationProjectId !== undefined &&
    mappedProjectId !== destinationProjectId
  ) {
    errors.push({
      code: "RESUME_STATE_PROJECT_MAPPING_INVALID",
      message:
        "Persisted destination project and source-to-destination project mapping are inconsistent",
    });
  }
  if (destinationProjectId === undefined && mappedProjectId !== undefined) {
    errors.push({
      code: "RESUME_STATE_PROJECT_MAPPING_INVALID",
      message: "Persisted project mapping exists without a destination project ID",
    });
  }
  if (
    options.targetProjectId !== undefined &&
    destinationProjectId !== undefined &&
    options.targetProjectId !== destinationProjectId
  ) {
    errors.push({
      code: "RESUME_STATE_TARGET_MISMATCH",
      message: `Persisted state targets project ${String(destinationProjectId)}, not requested project ${String(options.targetProjectId)}`,
    });
  }
  if (
    options.createProject &&
    destinationProjectId !== undefined &&
    !state.destinationCreatedByImporter
  ) {
    errors.push({
      code: "RESUME_STATE_MODE_MISMATCH",
      message:
        "Persisted state belongs to an existing-project import and cannot resume in create-project mode",
    });
  }

  const sourceWorkItemIds = new Set(
    loaded.model.workItems.map((workItem) => workItem.workItemId),
  );
  const mappingEntries = Object.entries(state.mappings.workItems);
  const mappedDestinationIds = new Set<number>();
  for (const [sourceIdText, mappedDestinationId] of mappingEntries) {
    const sourceId = Number(sourceIdText);
    if (
      !Number.isSafeInteger(sourceId) ||
      String(sourceId) !== sourceIdText ||
      !sourceWorkItemIds.has(sourceId) ||
      mappedDestinationIds.has(mappedDestinationId)
    ) {
      errors.push({
        code: "RESUME_STATE_WORK_ITEM_MAPPING_INVALID",
        message:
          "Persisted work-item mappings contain an unknown source ID or duplicate destination ID",
      });
      break;
    }
    mappedDestinationIds.add(mappedDestinationId);
  }

  const requestedTargetId = options.targetProjectId;
  const liveIds = new Set(
    live?.targetWorkItems.map((workItem) => workItem.workItemId) ?? [],
  );
  const liveWorkItemsExactlyMapped =
    liveIds.size === mappedDestinationIds.size &&
    [...liveIds].every((id) => mappedDestinationIds.has(id));
  const exactLiveMappingMatch =
    requestedTargetId !== undefined &&
    destinationProjectId === requestedTargetId &&
    live?.targetProject?.id === requestedTargetId &&
    liveWorkItemsExactlyMapped;
  if (
    options.createProject &&
    state.destinationCreatedByImporter &&
    destinationProjectId !== undefined &&
    live?.targetProject?.id === destinationProjectId &&
    !liveWorkItemsExactlyMapped
  ) {
    errors.push({
      code: "RESUME_STATE_LIVE_WORK_ITEMS_MISMATCH",
      message:
        "Importer-created destination work-item IDs do not exactly match persisted mappings; refusing to risk duplicating an ambiguously committed item",
    });
  }
  const createdProjectMatch =
    options.createProject &&
    state.destinationCreatedByImporter &&
    destinationProjectId !== undefined &&
    live?.targetProject?.id === destinationProjectId &&
    liveWorkItemsExactlyMapped;

  return {
    safeExistingTargetResume: errors.length === 0 && exactLiveMappingMatch,
    safeCreatedProjectResume: errors.length === 0 && createdProjectMatch,
    errors,
  };
}

function plannedTarget(
  options: CliOptions,
  live: LiveInspection | undefined,
  safeExistingTargetResume: boolean,
): PlannedTarget {
  if (options.createProject) {
    return {
      mode: "create",
      ...(options.projectName === undefined ? {} : { projectName: options.projectName }),
    };
  }
  if (options.targetProjectId !== undefined) {
    return {
      mode: "existing",
      projectId: options.targetProjectId,
      allowNonemptyTarget: options.allowNonemptyTarget,
      resumeFromState: safeExistingTargetResume,
      ...(live?.targetWorkItemCount === undefined
        ? {}
        : { workItemCount: live.targetWorkItemCount }),
    };
  }
  return { mode: "unspecified" };
}

function planWarnings(
  options: CliOptions,
  apiKey: string | undefined,
  live: LiveInspection | undefined,
  sourceCostMetricId: number | undefined,
): PlanMessage[] {
  const warnings: PlanMessage[] = (live?.warnings ?? []).map(liveWarning);
  if (apiKey === undefined) {
    warnings.push({
      code: "API_INSPECTION_SKIPPED",
      message:
        "No API key was available, so source user emails, live project values, and destination conflicts were not inspected",
    });
  }
  if (options.copyAttachmentsFromSource) {
    warnings.push({
      code: "ATTACHMENT_RECOVERY_NOT_GUARANTEED",
      message:
        "Attachment upload ordering and exported $N placeholder relinking are not guaranteed by the current API",
    });
  }
  if (options.appendSourceMetadata) {
    warnings.push({
      code: "APPEND_SOURCE_METADATA_ENABLED",
      message:
        "Explicit opt-in is enabled: immutable source timestamp notes will be appended to destination work-item descriptions",
    });
  }
  if (options.createMissingTags) {
    warnings.push({
      code: "CREATE_MISSING_TAGS_ENABLED",
      message:
        "Explicit opt-in is enabled: missing destination tags may be created when supported",
    });
  }
  if (options.allowMasterDataCreate) {
    warnings.push({
      code: "ALLOW_MASTER_DATA_CREATE_ENABLED",
      message:
        "Advanced opt-in is enabled for supported missing categories/importance levels; missing stages still fail closed",
    });
  }
  if (options.inviteUsers) {
    warnings.push({
      code: "USER_INVITATIONS_ENABLED",
      message:
        "Invitation opt-in is enabled; execution may send email only for authoritative unresolved user addresses",
    });
  }
  if (options.allowNonemptyTarget) {
    warnings.push({
      code: "NONEMPTY_TARGET_OVERRIDE_ENABLED",
      message:
        "Nonempty-target override is enabled; existing destination data will be retained and never cleaned up",
    });
  }
  const mappedExportMetric = costMetricFromExportId(sourceCostMetricId);
  if (
    options.createProject &&
    nonblank(options.costMetric) === undefined &&
    mappedExportMetric !== undefined
  ) {
    warnings.push({
      code: "PROJECT_COST_METRIC_REUSED_FROM_EXPORT",
      message: `Destination project cost metric ${JSON.stringify(mappedExportMetric)} was mapped from ZIP CostMetricId ${String(sourceCostMetricId)}`,
    });
  }
  return warnings;
}

function planErrors(
  options: CliOptions,
  apiKey: string | undefined,
  live: LiveInspection | undefined,
  liveFailure: string | undefined,
  safeCreatedProjectResume: boolean,
  sourceCostMetricId: number | undefined,
): PlanMessage[] {
  const errors: PlanMessage[] = [];
  if (liveFailure !== undefined) {
    errors.push({
      code: "LIVE_API_PREFLIGHT_FAILED",
      message: liveFailure,
    });
  }
  if (options.execute && apiKey === undefined) {
    errors.push({
      code: "API_KEY_REQUIRED",
      message: "Execution requires HACKNPLAN_API_KEY in the environment",
    });
  }
  // A failed preflight leaves the source costMetric unknown rather than
  // unresolved. Reporting both turns one transient network fault into two
  // blockers and hides which one the operator actually has to act on.
  if (
    options.createProject &&
    liveFailure === undefined &&
    !safeCreatedProjectResume &&
    nonblank(options.costMetric) === undefined &&
    nonblank(live?.sourceProject?.costMetric) === undefined &&
    costMetricFromExportId(sourceCostMetricId) === undefined
  ) {
    errors.push({
      code: "PROJECT_COST_METRIC_UNRESOLVED",
      message:
        `Project creation requires a recognized ZIP CostMetricId (1 hours, 2 days, or 3 points), a live source costMetric, or an explicit --cost-metric override; received ${String(sourceCostMetricId ?? "no ID")}`,
    });
  }
  return errors;
}

function destinationStructureErrors(
  plan: ImportPlan,
  live: LiveInspection | undefined,
): PlanMessage[] {
  if (plan.targetProject.mode !== "existing" || live === undefined) return [];
  const errors: PlanMessage[] = [];
  const milestonesByName = groupByNormalizedName(live.targetMilestones);
  const boardsByName = groupByNormalizedName(live.targetBoards);
  for (const [name, values] of milestonesByName) {
    if (values.length > 1) {
      errors.push({
        code: "DESTINATION_MILESTONE_NAME_AMBIGUOUS",
        message: `Destination contains ${String(values.length)} milestones matching normalized name ${JSON.stringify(name)}; safe reuse is impossible`,
      });
    }
  }
  for (const [name, values] of boardsByName) {
    if (values.length > 1) {
      errors.push({
        code: "DESTINATION_BOARD_NAME_AMBIGUOUS",
        message: `Destination contains ${String(values.length)} boards matching normalized name ${JSON.stringify(name)}; safe reuse is impossible`,
      });
    }
  }

  const mappedMilestones = new Map<number, number>();
  for (const source of plan.dataset.milestones) {
    const candidates = milestonesByName.get(normalizedName(source.name)) ?? [];
    const destination = candidates.length === 1 ? candidates[0] : undefined;
    if (destination === undefined) continue;
    mappedMilestones.set(source.id, destination.milestoneId);
    for (const [field, expected, actual] of [
      ["generalInfo", source.info, destination.generalInfo ?? ""],
      ["startingDate", source.startingDate ?? null, destination.startDate ?? null],
      ["dueDate", source.dueDate ?? null, destination.dueDate ?? null],
    ] as const) {
      if (!equivalentPlannedValue(expected, actual)) {
        errors.push({
          code: "DESTINATION_MILESTONE_CONFLICT",
          sourceId: source.id,
          message: `Existing milestone ${JSON.stringify(destination.name)} conflicts with source milestone ${String(source.id)} on ${field}`,
        });
      }
    }
  }

  for (const source of plan.dataset.boards) {
    const candidates = boardsByName.get(normalizedName(source.name)) ?? [];
    const destination = candidates.length === 1 ? candidates[0] : undefined;
    if (destination === undefined) continue;
    const expectedMilestoneId =
      source.milestoneId === null
        ? null
        : mappedMilestones.get(source.milestoneId);
    if (source.milestoneId !== null && expectedMilestoneId === undefined) {
      errors.push({
        code: "DESTINATION_BOARD_CONFLICT",
        sourceId: source.id,
        message: `Existing board ${JSON.stringify(destination.name)} cannot be reused because its source milestone must be newly created`,
      });
      continue;
    }
    for (const [field, expected, actual] of [
      ["milestoneId", expectedMilestoneId ?? null, destination.milestoneId ?? null],
      ["description", source.description, destination.description ?? ""],
      ["generalInfo", source.info, destination.generalInfo ?? ""],
      ["startingDate", source.startingDate ?? null, destination.startDate ?? null],
      ["dueDate", source.dueDate ?? null, destination.dueDate ?? null],
    ] as const) {
      if (!equivalentPlannedValue(expected, actual)) {
        errors.push({
          code: "DESTINATION_BOARD_CONFLICT",
          sourceId: source.id,
          message: `Existing board ${JSON.stringify(destination.name)} conflicts with source board ${String(source.id)} on ${field}`,
        });
      }
    }
  }
  return errors;
}

function groupByNormalizedName<T extends { readonly name: string }>(
  values: readonly T[],
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const name = normalizedName(value.name);
    const group = groups.get(name) ?? [];
    group.push(value);
    groups.set(name, group);
  }
  return groups;
}

function normalizedName(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

function equivalentPlannedValue(expected: unknown, actual: unknown): boolean {
  if (expected === actual) return true;
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const expectedTime = Date.parse(expected);
  const actualTime = Date.parse(actual);
  return Number.isFinite(expectedTime) &&
    Number.isFinite(actualTime) &&
    expectedTime === actualTime;
}

function liveWarning(value: LivePreflightWarning): PlanMessage {
  return { code: value.code, message: value.message };
}

function addPlanMessages(
  plan: ImportPlan,
  additions: {
    readonly warnings?: readonly PlanMessage[];
    readonly errors?: readonly PlanMessage[];
  },
): ImportPlan {
  const warnings = deduplicateMessages([...plan.warnings, ...(additions.warnings ?? [])]);
  const errors = deduplicateMessages([...plan.errors, ...(additions.errors ?? [])]);
  return { ...plan, warnings, errors, readyForExecution: errors.length === 0 };
}

function applyAdvancedMasterDataPolicy(
  plan: ImportPlan,
  allowMasterDataCreate: boolean,
): ImportPlan {
  const master = plan.mappings.masterData;
  if (!allowMasterDataCreate || master === null) return plan;
  if (master.stages.unresolved.length > 0) return plan;
  const creatable = [
    ...master.categories.unresolved,
    ...master.importanceLevels.unresolved,
  ];
  if (creatable.length === 0 || creatable.some((item) => item.reason !== "not_found")) {
    return plan;
  }
  const creatableIds = new Set(creatable.map((item) => String(item.sourceId)));
  const errors = plan.errors.filter(
    (error) =>
      error.code !== "MASTER_DATA_MAPPING_UNRESOLVED" ||
      error.sourceId === undefined ||
      !creatableIds.has(String(error.sourceId)),
  );
  const warnings = [
    ...plan.warnings,
    {
      code: "ADVANCED_MASTER_DATA_CREATION_ENABLED",
      message:
        "Missing categories/importance levels are eligible for explicit creation; subscription/API rejection remains fatal before work-item creation",
    },
  ];
  return { ...plan, warnings, errors, readyForExecution: errors.length === 0 };
}

function executionOptions(
  options: CliOptions,
  live: LiveInspection | undefined,
  sourceCostMetricId: number | undefined,
  progress: ConsoleProgress,
): ImportOptions {
  const target: ImportTarget = options.createProject
    ? {
        kind: "create",
        ...(options.projectName === undefined ? {} : { projectName: options.projectName }),
      }
    : { kind: "existing", projectId: requiredTargetId(options) };
  const costMetric =
    nonblank(options.costMetric) ??
    costMetricFromExportId(sourceCostMetricId) ??
    nonblank(live?.sourceProject?.costMetric);
  const projectCreation = {
    ...(costMetric === undefined ? {} : { costMetric }),
    ...(options.hoursPerDay === undefined ? {} : { hoursPerDay: options.hoursPerDay }),
    ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }),
  };
  return {
    execute: true,
    target,
    allowNonemptyTarget: options.allowNonemptyTarget,
    allowMasterDataCreate: options.allowMasterDataCreate,
    inviteUsers: options.inviteUsers,
    createMissingTags: options.createMissingTags,
    copyAttachmentsFromSource: options.copyAttachmentsFromSource,
    maximumAttachmentBytes: options.maxAttachmentBytes,
    appendSourceMetadata: options.appendSourceMetadata,
    projectCreation,
    toolVersion: TOOL_VERSION,
    verify: true,
    ...(options.attachmentFormField === undefined
      ? {}
      : { attachmentMultipartField: options.attachmentFormField }),
    onProgress: (event) => printExecutionProgress(event, progress),
  };
}

function printArchiveSummary(loaded: LoadedExport, progress: ConsoleProgress): void {
  const counts = loaded.preflight.counts;
  const project = loaded.model.projects[0];
  progress.success("Archive parsed and validated structurally");
  progress.success(`ZIP SHA-256: ${loaded.zipHash}`);
  if (project !== undefined) {
    progress.success(`Project: ${project.name} (${String(project.projectId)})`);
  }
  progress.success(`${String(counts.workItems)} work items discovered`);
  progress.success(`${String(counts.boards)} boards discovered`);
  progress.success(`${String(counts.milestones)} milestone(s) discovered`);
  progress.success(`${String(counts.projectUsers)} project users discovered`);
  progress.success(`${String(counts.workItemAssignments)} assignments discovered`);
  progress.info(
    `Backlog: ${String(counts.backlogWorkItems)} item(s); attachment placeholders: ${String(counts.attachmentPlaceholderWorkItems)} item(s), ${String(counts.attachmentPlaceholderReferences)} reference(s)`,
  );
  const backlogIds = loaded.model.workItems
    .filter((item) => item.boardId === null)
    .map((item) => item.workItemId)
    .sort((left, right) => left - right);
  if (backlogIds.length > 0) {
    progress.info(`Backlog source IDs: ${backlogIds.join(", ")}`);
  }
  const stageNames = new Map(
    loaded.model.stages.map((item) => [item.stageId, item.name] as const),
  );
  const categoryNames = new Map(
    loaded.model.categories.map((item) => [item.categoryId, item.name] as const),
  );
  progress.info(
    `Source stage distribution: ${formatDistribution(
      loaded.model.workItems.map((item) => stageNames.get(item.stageId) ?? `ID ${String(item.stageId)}`),
    )}`,
  );
  progress.info(
    `Source category distribution: ${formatDistribution(
      loaded.model.workItems.map(
        (item) => categoryNames.get(item.categoryId) ?? `ID ${String(item.categoryId)}`,
      ),
    )}`,
  );
}

function printPlanSummary(plan: ImportPlan, progress: ConsoleProgress): void {
  const master = plan.mappings.masterData;
  if (master !== null) {
    progress.info("\nMaster data");
    for (const match of [
      ...master.categories.matches,
      ...master.stages.matches,
      ...master.importanceLevels.matches,
    ]) {
      progress.success(`${match.sourceName} -> ${match.destinationName}`);
    }
  }
  const resolved = plan.users.filter((user) => user.status === "mapped").length;
  progress.info("\nUsers");
  progress.success(`${String(resolved)} confidently mapped`);
  const unresolved = plan.users.length - resolved;
  if (unresolved > 0) progress.warn(`${String(unresolved)} unresolved`);
  for (const error of plan.errors) progress.warn(`Blocker ${error.code}: ${error.message}`);
  progress.info(
    `Plan: ${String(plan.willCreate.milestones)} milestone(s), ${String(plan.willCreate.boards)} board(s), ${String(plan.willCreate.workItems)} work item(s)`,
  );
}

function printExecutionProgress(
  event: ImportProgressEvent,
  progress: ConsoleProgress,
): void {
  const section = event.phase
    .split("-")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
  if (event.completed !== undefined && event.total !== undefined) {
    progress.progress(
      section,
      event.completed,
      event.total,
      `${event.operation}${event.sourceId === undefined ? "" : ` source ${String(event.sourceId)}`}`,
    );
  } else if (event.operation === "complete") {
    progress.success(`${section} phase complete`);
  } else if (event.operation === "start") {
    progress.info(`${section} phase started`);
  }
}

function requiredTargetId(options: CliOptions): number {
  if (options.targetProjectId === undefined) {
    throw new Error("An existing destination project ID is required");
  }
  return options.targetProjectId;
}

function deduplicateMessages(values: readonly PlanMessage[]): PlanMessage[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = `${value.code}\u0000${value.message}\u0000${String(value.sourceId ?? "")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function formatDistribution(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "en-US"))
    .map(([name, count]) => `${name} ${String(count)}`)
    .join(", ");
}

function nonblank(value: string | null | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized === undefined || normalized === "" ? undefined : normalized;
}

function safeErrorMessage(error: unknown, secret: string | undefined): string {
  const message = error instanceof Error ? error.message : "Unknown error";
  if (secret === undefined || secret === "") return message;
  return message.replaceAll(secret, "[REDACTED]");
}

function asVerificationReport(value: unknown): VerificationReport | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Partial<VerificationReport>;
  return typeof candidate.ok === "boolean" && Array.isArray(candidate.differences)
    ? (value as VerificationReport)
    : undefined;
}
