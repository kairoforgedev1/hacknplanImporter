import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import type {
  ImportClassification,
  ImportExecutionResult,
  UserMappingReportEntry,
} from "../importer/index.js";
import type { ArchiveMetadata, PreflightResult } from "../models/index.js";
import type { ImportPlan } from "../planning/index.js";
import { writeJsonReport } from "../reporting/index.js";
import type { ImportState } from "../state/index.js";
import type { VerificationReport } from "../verification/index.js";

function keyedUsers(
  entries: readonly (
    | UserMappingReportEntry
    | ImportPlan["users"][number]
  )[],
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    entries.map((entry) => {
      const sourceUserId =
        "sourceUserId" in entry ? entry.sourceUserId : (entry as { sourceUserId: number }).sourceUserId;
      return [
        String(sourceUserId),
        {
          sourceUsername:
            "sourceUsername" in entry ? entry.sourceUsername : "",
          sourceFullName:
            "sourceFullName" in entry ? entry.sourceFullName : "",
          resolvedEmail: entry.resolvedEmail,
          destinationUserId: entry.destinationUserId,
          status: entry.status,
        },
      ];
    }),
  );
}

function preflightDocument(
  preflight: PreflightResult,
  zipHash: string,
  archive?: ArchiveMetadata,
): object {
  return {
    schemaVersion: 1,
    zipHash,
    ...(archive === undefined ? {} : { archive }),
    ...preflight,
  };
}

async function writeTextAtomically(path: string, content: string): Promise<string> {
  const destination = resolve(path);
  await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  let closed = false;
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    closed = true;
    try {
      await rename(temporary, destination);
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "EPERM") throw error;
      const backup = `${destination}.previous-${randomUUID()}`;
      await rename(destination, backup);
      try {
        await rename(temporary, destination);
      } catch (replacementError: unknown) {
        await rename(backup, destination);
        throw replacementError;
      }
      await unlink(backup);
    }
    return destination;
  } finally {
    if (!closed) await handle.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
}

export async function writePlanningReports(input: {
  readonly reportDirectory: string;
  readonly preflight: PreflightResult;
  readonly plan: ImportPlan;
  readonly archive?: ArchiveMetadata;
  readonly userMappingPath?: string;
}): Promise<void> {
  const directory = input.reportDirectory;
  const userMapping = keyedUsers(input.plan.users);
  const userMappingPaths = new Set([
    resolve(join(directory, "user-mapping.json")),
    ...(input.userMappingPath === undefined ? [] : [resolve(input.userMappingPath)]),
  ]);
  await Promise.all([
    writeJsonReport(
      join(directory, "preflight-report.json"),
      preflightDocument(input.preflight, input.plan.zipHash, input.archive),
    ),
    writeJsonReport(join(directory, "import-plan.json"), input.plan),
    writeJsonReport(
      join(directory, "attachment-placeholders.json"),
      input.plan.attachmentPlaceholders,
    ),
    ...[...userMappingPaths].map((path) => writeJsonReport(path, userMapping)),
    writeJsonReport(
      join(directory, "unresolved-assignments.json"),
      input.plan.unresolvedAssignments,
    ),
    writeJsonReport(join(directory, "id-mapping.json"), input.plan.mappings),
    writeJsonReport(join(directory, "verification-report.json"), {
      status: "NOT_RUN",
      reason: "Verification requires a mapped destination import",
    }),
  ]);
}

export async function writeExecutionReports(
  reportDirectory: string,
  result: ImportExecutionResult,
  planning?: {
    readonly preflight: PreflightResult;
    readonly plan: ImportPlan;
    readonly archive?: ArchiveMetadata;
  },
  userMappingPath?: string,
): Promise<void> {
  const reports = result.reports;
  const userMapping = keyedUsers(reports.userMapping);
  const userMappingPaths = new Set([
    resolve(join(reportDirectory, "user-mapping.json")),
    ...(userMappingPath === undefined ? [] : [resolve(userMappingPath)]),
  ]);
  await Promise.all([
    writeJsonReport(
      join(reportDirectory, "preflight-report.json"),
      planning === undefined
        ? reports.preflightReport
        : preflightDocument(
            planning.preflight,
            planning.plan.zipHash,
            planning.archive,
          ),
    ),
    writeJsonReport(
      join(reportDirectory, "import-plan.json"),
      planning?.plan ?? reports.importPlan,
    ),
    writeJsonReport(join(reportDirectory, "id-mapping.json"), reports.idMapping),
    ...[...userMappingPaths].map((path) => writeJsonReport(path, userMapping)),
    writeJsonReport(
      join(reportDirectory, "unresolved-assignments.json"),
      reports.unresolvedAssignments,
    ),
    writeJsonReport(
      join(reportDirectory, "attachment-placeholders.json"),
      planning?.plan.attachmentPlaceholders ?? reports.attachmentPlaceholders,
    ),
    writeJsonReport(join(reportDirectory, "import-result.json"), reports.importResult),
    writeJsonReport(
      join(reportDirectory, "verification-report.json"),
      reports.verificationReport ?? {
        status: "NOT_RUN",
        reason: "Verification was disabled or no destination exists",
      },
    ),
  ]);
}

export async function writeVerificationOnlyReports(input: {
  readonly reportDirectory: string;
  readonly state: ImportState;
  readonly verification: VerificationReport;
}): Promise<string> {
  await Promise.all([
    writeJsonReport(
      join(input.reportDirectory, "verification-report.json"),
      input.verification,
    ),
    writeJsonReport(join(input.reportDirectory, "id-mapping.json"), input.state.mappings),
  ]);
  const lines = [
    "# HacknPlan verification summary",
    "",
    "- Mode: VERIFY ONLY (read-only)",
    `- ZIP SHA-256: ${input.state.zipHash}`,
    `- Source project ID: ${String(input.state.sourceProjectId)}`,
    `- Destination project ID: ${String(input.verification.destinationProjectId)}`,
    `- Expected work items: ${String(input.verification.expectedWorkItems)}`,
    `- Mapped work items: ${String(input.verification.mappedWorkItems)}`,
    `- Found work items: ${String(input.verification.foundWorkItems)}`,
    `- Result: ${input.verification.ok ? "PASSED" : "DIFFERENCES FOUND"}`,
    `- Differences: ${String(input.verification.differences.length)}`,
    "",
    "No HacknPlan data was modified by verification.",
    "",
  ];
  return writeTextAtomically(
    join(input.reportDirectory, "final-summary.md"),
    lines.join("\n"),
  );
}

export async function writeFailedExecutionReports(input: {
  readonly reportDirectory: string;
  readonly plan: ImportPlan;
  readonly errorMessage: string;
  readonly state?: ImportState;
  readonly blocked?: boolean;
}): Promise<string> {
  const destinationProjectId =
    input.state?.destinationProjectId ??
    (input.plan.targetProject.mode === "existing"
      ? input.plan.targetProject.projectId
      : null);
  await Promise.all([
    writeJsonReport(join(input.reportDirectory, "import-result.json"), {
      mode: "execute",
      status: input.blocked === true ? "EXECUTION_BLOCKED" : "EXECUTION_FAILED",
      zipHash: input.plan.zipHash,
      sourceProjectId: input.plan.sourceProject.projectId,
      destinationProjectId,
      error: input.errorMessage,
      completedPhases: input.state?.completedPhases ?? [],
      failures: input.state?.failures ?? [],
      idMapping: input.state?.mappings ?? input.plan.mappings,
      destructiveCleanupAttempted: false,
    }),
    writeJsonReport(
      join(input.reportDirectory, "id-mapping.json"),
      input.state?.mappings ?? input.plan.mappings,
    ),
  ]);
  const lines = [
    "# HacknPlan import summary",
    "",
    "- Mode: EXECUTE",
    `- Status: ${input.blocked === true ? "BLOCKED BEFORE MUTATION" : "FAILED; RESUMABLE STATE PRESERVED"}`,
    `- ZIP SHA-256: ${input.plan.zipHash}`,
    `- Source project ID: ${String(input.plan.sourceProject.projectId)}`,
    `- Destination project ID: ${String(destinationProjectId ?? "not created")}`,
    `- Completed phases: ${(input.state?.completedPhases ?? []).join(", ") || "none"}`,
    `- Error: ${input.errorMessage}`,
    "",
    "No cleanup or DELETE operation was attempted. Review the state and reports before resuming.",
    "",
  ];
  return writeTextAtomically(
    join(input.reportDirectory, "final-summary.md"),
    lines.join("\n"),
  );
}

/** Writes the minimal execute-mode result available when locking fails before a plan exists. */
export async function writeBlockedExecutionResult(input: {
  readonly reportDirectory: string;
  readonly zipHash: string;
  readonly sourceProjectId: number;
  readonly errorMessage: string;
}): Promise<void> {
  await writeJsonReport(join(input.reportDirectory, "import-result.json"), {
    mode: "execute",
    status: "EXECUTION_BLOCKED",
    zipHash: input.zipHash,
    sourceProjectId: input.sourceProjectId,
    destinationProjectId: null,
    error: input.errorMessage,
    completedPhases: [],
    failures: [],
    destructiveCleanupAttempted: false,
  });
}

export async function writeDryRunResult(
  reportDirectory: string,
  plan: ImportPlan,
): Promise<void> {
  const dataset = plan.dataset;
  await writeJsonReport(join(reportDirectory, "import-result.json"), {
    mode: "dry-run",
    zipHash: plan.zipHash,
    sourceProjectId: plan.sourceProject.projectId,
    destinationProjectId:
      plan.targetProject.mode === "existing" ? plan.targetProject.projectId : null,
    mutationCalls: 0,
    readyForExecution: plan.readyForExecution,
    willCreate: plan.willCreate,
    warnings: plan.warnings,
    errors: plan.errors,
    classifications: dryRunClassifications(plan),
    sourceTimestamps: {
      project: {
        sourceProjectId: dataset.sourceProject.id,
        creationDate: dataset.sourceProject.creationDate ?? null,
      },
      milestones: dataset.milestones.map((item) => ({
        sourceMilestoneId: item.id,
        creationDate: item.creationDate ?? null,
      })),
      boards: dataset.boards.map((item) => ({
        sourceBoardId: item.id,
        creationDate: item.creationDate ?? null,
      })),
      users: dataset.users.map((item) => ({
        sourceUserId: item.id,
        joiningDate: item.joiningDate ?? null,
      })),
      workItems: dataset.workItems.map((item) => ({
        sourceWorkItemId: item.id,
        creationDate: item.creationDate ?? null,
        updateDate: item.updateDate ?? null,
        completionDate: item.completionDate ?? null,
      })),
      subtasks: dataset.subtasks.map((item) => ({
        sourceSubtaskId: item.id,
        creationDate: item.creationDate ?? null,
      })),
    },
    status: plan.errors.length === 0 ? "DRY_RUN_COMPLETE" : "DRY_RUN_WITH_BLOCKERS",
  });
}

export async function writeFinalSummary(input: {
  readonly reportDirectory: string;
  readonly plan: ImportPlan;
  readonly execution?: ImportExecutionResult;
}): Promise<string> {
  const plan = input.plan;
  const mode = input.execution === undefined ? "DRY RUN" : "EXECUTE";
  const destination =
    input.execution?.reports.importResult.destinationProjectId ??
    (plan.targetProject.mode === "existing" ? plan.targetProject.projectId : null);
  const verification = input.execution?.reports.verificationReport as
    | {
        readonly ok?: boolean;
        readonly differences?: readonly unknown[];
        readonly classifications?: readonly ImportClassification[];
      }
    | undefined;
  const classifications =
    input.execution?.reports.importResult.classifications ??
    verification?.classifications ??
    dryRunClassifications(plan);
  const lines = [
    "# HacknPlan import summary",
    "",
    `- Mode: ${mode}`,
    `- ZIP SHA-256: ${plan.zipHash}`,
    `- Source project: ${plan.sourceProject.name} (${plan.sourceProject.projectId})`,
    `- Destination project ID: ${destination ?? "not created/selected"}`,
    `- Work items in export: ${plan.willCreate.workItems}`,
    `- Boards in export: ${plan.willCreate.boards}`,
    `- Milestones in export: ${plan.willCreate.milestones}`,
    `- Unresolved users: ${plan.users.filter((entry) => entry.status === "unresolved").length}`,
    `- Attachment placeholder references: ${plan.attachmentPlaceholders.referenceCount}`,
    `- Plan blockers: ${plan.errors.length}`,
    `- Verification: ${verification === undefined ? "NOT RUN" : verification.ok === true ? "PASSED" : "DIFFERENCES FOUND"}`,
    "",
    "## Known fidelity limits",
    "",
    ...plan.unsupportedFields.map((field) => `- ${field}`),
    "",
    "## Restoration classifications",
    "",
    ...classifications.map(
      (item) => `- ${item.subject}: ${item.status} — ${item.detail}`,
    ),
    "",
    "No source or destination data was deleted by this tool.",
    "",
  ];
  return writeTextAtomically(
    join(input.reportDirectory, "final-summary.md"),
    lines.join("\n"),
  );
}

function dryRunClassifications(plan: ImportPlan): ImportClassification[] {
  const sourceFeatureCounts = plan.dataset.sourceFeatureCounts;
  const worklogs = sourceFeatureCounts?.worklogs ?? 0;
  const designElementTypes = sourceFeatureCounts?.designElementTypes ?? 0;
  const unresolvedResource = (
    subject: string,
    sourceCount: number,
  ): ImportClassification =>
    sourceCount === 0
      ? {
          subject,
          status: "NOT PRESENT IN EXPORT",
          detail: `No ${subject} were present in the export`,
          sourceCount,
          restoredCount: 0,
        }
      : {
          subject,
          status: "UNRESOLVED",
          detail: "Dry run only; destination restoration has not been attempted",
          sourceCount,
          restoredCount: 0,
        };

  return [
    {
      subject: "destination resources",
      status: "UNRESOLVED",
      detail: "Dry run only; no destination resources were created or modified",
    },
    unresolvedResource("milestones", plan.dataset.milestones.length),
    unresolvedResource("boards", plan.dataset.boards.length),
    unresolvedResource("work items", plan.dataset.workItems.length),
    unresolvedResource("assignments", plan.dataset.assignments.length),
    unresolvedResource("subtasks", plan.dataset.subtasks.length),
    unresolvedResource("dependencies", plan.dataset.dependencies.length),
    unresolvedResource("tags", plan.dataset.tags.length),
    {
      subject: "work logs",
      status:
        worklogs === 0
          ? "NOT PRESENT IN EXPORT"
          : "NOT RESTORABLE THROUGH CURRENT API",
      detail:
        worklogs === 0
          ? "No work logs were present in the export"
          : "The core importer does not write work logs through the current audited API contract",
      sourceCount: worklogs,
      restoredCount: 0,
    },
    {
      subject: "design model",
      status:
        designElementTypes === 0
          ? "NOT PRESENT IN EXPORT"
          : "NOT RESTORABLE THROUGH CURRENT API",
      detail:
        designElementTypes === 0
          ? "No design-element types were present in the export"
          : "Design-model content is outside the current audited import contract",
      sourceCount: designElementTypes,
      restoredCount: 0,
    },
    {
      subject: "source IDs and immutable timestamps",
      status: "NOT RESTORABLE THROUGH CURRENT API",
      detail: "Original values are retained in the plan/report but cannot be assigned as destination IDs or API timestamps",
    },
    {
      subject: "historical creator identity",
      status: "NOT RESTORABLE THROUGH CURRENT API",
      detail: "The supported create APIs do not permit setting the historical creator",
    },
    {
      subject: "exact board card ordering",
      status: "NOT PRESENT IN EXPORT",
      detail: "The export does not contain a reliable board index",
    },
    {
      subject: "attachment binaries in export ZIP",
      status: "NOT PRESENT IN EXPORT",
      detail: "HacknPlan's CSV export ZIP does not contain attachment binary files",
      sourceCount: 0,
      restoredCount: 0,
    },
    {
      subject: "attachment placeholder relationships",
      status:
        plan.attachmentPlaceholders.referenceCount === 0
          ? "NOT PRESENT IN EXPORT"
          : "UNRESOLVED",
      detail:
        plan.attachmentPlaceholders.referenceCount === 0
          ? "No attachment-style description placeholders were found"
          : "The ZIP has no attachment binaries and re-uploaded files are not guaranteed to relink $N tokens",
      sourceCount: plan.attachmentPlaceholders.referenceCount,
      restoredCount: 0,
    },
  ];
}
