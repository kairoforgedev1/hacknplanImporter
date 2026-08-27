import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { config as loadDotenv } from "dotenv";

import { loadExport, type LoadedExport } from "../archive/index.js";
import { runCli, type CliRuntime } from "../cli/main.js";
import type { ConsoleProgressEvent } from "../cli/console.js";
import type { ManualUserResolution } from "../cli/live-preflight.js";
import {
  importDatasetMutationSemantics,
} from "../importer/index.js";
import {
  buildImportPlan,
  applyEditManifest,
  costMetricFromExportId,
  createEditManifest,
  type EditManifest,
  type EditManifestBoard,
  type EditManifestMilestone,
  type EditManifestProject,
  type EditManifestUser,
  type EditManifestV4,
  type EditManifestWorkItem,
  type ImportPlan,
} from "../planning/index.js";
import { writeJsonReport } from "../reporting/index.js";
import {
  writeDryRunResult,
  writeFinalSummary,
  writePlanningReports,
} from "../cli/reports.js";
import { readImportStateFile, type ImportState } from "../state/index.js";

const LOOPBACK_HOST = "127.0.0.1" as const;
const DEFAULT_PORT = 4173;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_MANIFEST_JSON_BYTES = 192 * 1024 * 1024;
const MAX_PLAN_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const MAX_STATIC_BYTES = 4 * 1024 * 1024;
const MAX_EXECUTE_JSON_BYTES = 64 * 1024;
const SESSION_TTL_MS = 60 * 60 * 1_000;
const MAX_JOB_PROGRESS_EVENTS = 100;

type UiExecutionStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "blocked";

type UiExecutionAction = "create-project" | "resume-project";

interface UiPreparedPlan {
  readonly revision: string;
  readonly executionToken: string;
  readonly projectName: string;
  readonly action: UiExecutionAction;
  readonly destinationProjectId?: number;
  /** Canonical data bound to `revision`; execution never trusts the downloadable copy. */
  readonly manifest: EditManifestV4;
  readonly userMapping: Readonly<Record<string, ManualUserResolution>>;
  /** Invite selected source users that are not already destination members. */
  readonly inviteUsers: boolean;
  readonly reportDirectory: string;
  readonly statePath: string;
  readonly readyForExecution: boolean;
  /** Only set when the operator supplied one; absent means "read it live". */
  readonly costMetric?: string;
}

interface UiExecutionJob {
  readonly id: string;
  readonly sessionId: string;
  readonly planRevision: string;
  readonly projectName: string;
  readonly action: UiExecutionAction;
  readonly destinationProjectId?: number;
  readonly reportDirectory: string;
  readonly statePath: string;
  readonly createdAt: string;
  status: UiExecutionStatus;
  startedAt?: string;
  finishedAt?: string;
  progress: ConsoleProgressEvent[];
  result?: UiExecutionResult;
}

interface UiExecutionResult {
  readonly exitCode: number;
  readonly destinationProjectId: number | null;
  readonly importStatus: string;
  readonly completedPhases: readonly string[];
  readonly created?: Readonly<Record<string, number>>;
  readonly reused?: Readonly<Record<string, number>>;
  readonly skipped?: Readonly<Record<string, number>>;
  readonly error?: string;
  readonly resumable: boolean;
}

interface UiSession {
  readonly id: string;
  readonly loaded: LoadedExport;
  readonly uploadDirectory: string;
  readonly uploadPath: string;
  readonly createdAt: number;
  lastAccessedAt: number;
  planPath?: string;
  manifestPath?: string;
  preparedPlan?: UiPreparedPlan;
}

export type UiExecutionRunner = (
  argv: readonly string[],
  runtime?: CliRuntime,
) => Promise<number>;

export interface UiServerOptions {
  /** `0` requests an ephemeral port. The host is intentionally not configurable. */
  readonly port?: number;
  readonly reportDirectory?: string;
  readonly staticDirectory?: string;
  readonly stateDirectory?: string;
  readonly maxSessions?: number;
  readonly environment?: NodeJS.ProcessEnv;
  readonly executionRunner?: UiExecutionRunner;
}

export interface UiServerAddress {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  readonly url: string;
}

export interface UiServerController {
  readonly server: Server;
  listen(port?: number): Promise<UiServerAddress>;
  close(): Promise<void>;
}

export interface StartedUiServer extends UiServerController {
  readonly address: UiServerAddress;
}

export interface ArchiveSessionResponse {
  readonly sessionId: string;
  readonly zipHash: string;
  readonly project: {
    readonly id: number;
    readonly name: string;
    readonly description: string;
    readonly info: string;
  };
  readonly counts: LoadedExport["preflight"]["counts"];
  readonly costMetric: {
    readonly id: number | null;
    readonly name: string | null;
  };
  readonly milestones: readonly EditManifestMilestone[];
  readonly boards: readonly EditManifestBoard[];
  readonly users: readonly (EditManifestUser & {
    readonly username: string;
    readonly fullName: string;
    readonly isActive: boolean;
    readonly isAdmin: boolean;
  })[];
  readonly includeAssignments: boolean;
  readonly stages: readonly {
    readonly id: number;
    readonly name: string;
    readonly status: number;
    readonly isUnblocker: boolean;
  }[];
  readonly categories: readonly { readonly id: number; readonly name: string }[];
  readonly importanceLevels: readonly { readonly id: number; readonly name: string }[];
  readonly workItems: readonly EditManifestWorkItem[];
  readonly warnings: LoadedExport["preflight"]["warnings"];
}

class UiHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: readonly string[];

  constructor(status: number, code: string, message: string, details: readonly string[] = []) {
    super(message);
    this.name = "UiHttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function securityHeaders(response: ServerResponse): void {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  );
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const body = Buffer.from(`${JSON.stringify(value)}\n`, "utf8");
  securityHeaders(response);
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Content-Length", body.length);
  response.setHeader("Cache-Control", "no-store");
  response.end(body);
}

function methodNotAllowed(response: ServerResponse, allowed: string): void {
  response.setHeader("Allow", allowed);
  sendJson(response, 405, {
    error: { code: "METHOD_NOT_ALLOWED", message: `Use ${allowed} for this endpoint` },
  });
}

function contentType(request: IncomingMessage): string {
  return (request.headers["content-type"] ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function declaredLength(request: IncomingMessage): number | null {
  const value = request.headers["content-length"];
  if (value === undefined) return null;
  if (!/^\d+$/u.test(value)) {
    throw new UiHttpError(400, "INVALID_CONTENT_LENGTH", "Content-Length must be an integer");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new UiHttpError(413, "REQUEST_TOO_LARGE", "Request body is too large");
  }
  return parsed;
}

async function readBody(request: IncomingMessage, maximumBytes: number): Promise<Buffer> {
  const length = declaredLength(request);
  if (length !== null && length > maximumBytes) {
    throw new UiHttpError(
      413,
      "REQUEST_TOO_LARGE",
      `Request exceeds the ${String(maximumBytes)}-byte limit`,
    );
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    total += bytes.length;
    if (total > maximumBytes) {
      throw new UiHttpError(
        413,
        "REQUEST_TOO_LARGE",
        `Request exceeds the ${String(maximumBytes)}-byte limit`,
      );
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, total);
}

async function writeArchiveUpload(request: IncomingMessage, path: string): Promise<number> {
  const length = declaredLength(request);
  if (length !== null && length > MAX_ARCHIVE_BYTES) {
    throw new UiHttpError(
      413,
      "ARCHIVE_TOO_LARGE",
      `ZIP upload exceeds the ${String(MAX_ARCHIVE_BYTES)}-byte limit`,
    );
  }
  const handle = await open(path, "wx", 0o600);
  let total = 0;
  try {
    for await (const chunk of request) {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
      total += bytes.length;
      if (total > MAX_ARCHIVE_BYTES) {
        throw new UiHttpError(
          413,
          "ARCHIVE_TOO_LARGE",
          `ZIP upload exceeds the ${String(MAX_ARCHIVE_BYTES)}-byte limit`,
        );
      }
      await handle.write(bytes);
    }
    if (total === 0) {
      throw new UiHttpError(400, "EMPTY_ARCHIVE", "ZIP upload cannot be empty");
    }
    await handle.sync();
    return total;
  } finally {
    await handle.close();
  }
}

async function readJson(
  request: IncomingMessage,
  maximumBytes = MAX_MANIFEST_JSON_BYTES,
): Promise<unknown> {
  if (contentType(request) !== "application/json") {
    throw new UiHttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Use application/json");
  }
  const body = await readBody(request, maximumBytes);
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    throw new UiHttpError(400, "INVALID_JSON", "Request body is not valid JSON");
  }
}

/**
 * The create-project API requires a string `costMetric`. UI requests normally
 * receive the known mapping from the ZIP; this parser retains the CLI/API
 * override for compatibility and genuinely unknown future IDs.
 */
function asCostMetric(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new UiHttpError(400, "INVALID_PLAN_REQUEST", "costMetric must be a string");
  }
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > 64) {
    throw new UiHttpError(
      400,
      "INVALID_PLAN_REQUEST",
      "costMetric must be 64 characters or fewer",
    );
  }
  // Rejecting control characters and leading dashes keeps the value from being
  // reinterpreted as an argv flag when it is handed to the CLI runner.
  if (/[\p{Cc}\p{Cf}]/u.test(trimmed) || trimmed.startsWith("-")) {
    throw new UiHttpError(
      400,
      "INVALID_PLAN_REQUEST",
      "costMetric must not start with '-' or contain control characters",
    );
  }
  return trimmed;
}

function asPlanRequest(value: unknown): {
  readonly sessionId: string;
  readonly project?: unknown;
  readonly milestones?: unknown;
  readonly boards: unknown;
  readonly users?: unknown;
  readonly workItems: unknown;
  readonly inviteUsers: boolean;
  readonly includeAssignments: boolean;
  readonly costMetric?: string;
} {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new UiHttpError(400, "INVALID_PLAN_REQUEST", "Plan request must be a JSON object");
  }
  const record = value as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter(
    (key) =>
      key !== "sessionId" &&
      key !== "project" &&
      key !== "milestones" &&
      key !== "boards" &&
      key !== "users" &&
      key !== "workItems" &&
      key !== "inviteUsers" &&
      key !== "includeAssignments" &&
      key !== "costMetric",
  );
  if (unknownKeys.length > 0) {
    throw new UiHttpError(
      400,
      "INVALID_PLAN_REQUEST",
      `Unknown plan request field(s): ${unknownKeys.join(", ")}`,
    );
  }
  if (typeof record["sessionId"] !== "string" || record["sessionId"].trim() === "") {
    throw new UiHttpError(400, "INVALID_PLAN_REQUEST", "sessionId must be a non-empty string");
  }
  if (!Array.isArray(record["boards"]) || !Array.isArray(record["workItems"])) {
    throw new UiHttpError(
      400,
      "INVALID_PLAN_REQUEST",
      "boards and workItems must both be arrays",
    );
  }
  if (record["milestones"] !== undefined && !Array.isArray(record["milestones"])) {
    throw new UiHttpError(400, "INVALID_PLAN_REQUEST", "milestones must be an array");
  }
  if (record["users"] !== undefined && !Array.isArray(record["users"])) {
    throw new UiHttpError(400, "INVALID_PLAN_REQUEST", "users must be an array");
  }
  if (record["inviteUsers"] !== undefined && typeof record["inviteUsers"] !== "boolean") {
    throw new UiHttpError(400, "INVALID_PLAN_REQUEST", "inviteUsers must be a boolean");
  }
  if (
    record["includeAssignments"] !== undefined &&
    typeof record["includeAssignments"] !== "boolean"
  ) {
    throw new UiHttpError(
      400,
      "INVALID_PLAN_REQUEST",
      "includeAssignments must be a boolean",
    );
  }
  const costMetric = asCostMetric(record["costMetric"]);
  return {
    sessionId: record["sessionId"],
    ...(record["project"] === undefined ? {} : { project: record["project"] }),
    ...(record["milestones"] === undefined ? {} : { milestones: record["milestones"] }),
    boards: record["boards"],
    ...(record["users"] === undefined ? {} : { users: record["users"] }),
    workItems: record["workItems"],
    inviteUsers: record["inviteUsers"] === true,
    includeAssignments: record["includeAssignments"] === true,
    ...(costMetric === undefined ? {} : { costMetric }),
  };
}

interface ExecuteRequest {
  readonly sessionId: string;
  readonly planRevision: string;
  readonly executionToken: string;
  readonly confirmation:
    | {
        readonly createProject: true;
        readonly projectName: string;
      }
    | {
        readonly resumeProject: true;
        readonly projectName: string;
        readonly destinationProjectId: number;
      };
}

function asExecuteRequest(value: unknown): ExecuteRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new UiHttpError(400, "INVALID_EXECUTE_REQUEST", "Execute request must be a JSON object");
  }
  const record = value as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter(
    (key) =>
      key !== "sessionId" &&
      key !== "planRevision" &&
      key !== "executionToken" &&
      key !== "confirmation",
  );
  if (unknownKeys.length > 0) {
    throw new UiHttpError(
      400,
      "INVALID_EXECUTE_REQUEST",
      `Unknown execute request field(s): ${unknownKeys.join(", ")}`,
    );
  }
  const sessionId = record["sessionId"];
  const planRevision = record["planRevision"];
  const executionToken = record["executionToken"];
  const confirmation = record["confirmation"];
  if (typeof sessionId !== "string" || sessionId.trim() === "") {
    throw new UiHttpError(400, "INVALID_EXECUTE_REQUEST", "sessionId must be a non-empty string");
  }
  if (typeof planRevision !== "string" || !/^[a-f0-9]{64}$/u.test(planRevision)) {
    throw new UiHttpError(
      400,
      "INVALID_EXECUTE_REQUEST",
      "planRevision must be a lowercase SHA-256 hash",
    );
  }
  if (
    typeof executionToken !== "string" ||
    executionToken.trim() === "" ||
    executionToken.length > 200
  ) {
    throw new UiHttpError(
      400,
      "INVALID_EXECUTE_REQUEST",
      "executionToken must be a non-empty token",
    );
  }
  if (confirmation === null || typeof confirmation !== "object" || Array.isArray(confirmation)) {
    throw new UiHttpError(
      400,
      "INVALID_EXECUTE_REQUEST",
      "confirmation must be an object",
    );
  }
  const confirmationRecord = confirmation as Record<string, unknown>;
  const unknownConfirmationKeys = Object.keys(confirmationRecord).filter(
    (key) =>
      key !== "createProject" &&
      key !== "resumeProject" &&
      key !== "projectName" &&
      key !== "destinationProjectId",
  );
  if (unknownConfirmationKeys.length > 0) {
    throw new UiHttpError(
      400,
      "INVALID_EXECUTE_REQUEST",
      `Unknown confirmation field(s): ${unknownConfirmationKeys.join(", ")}`,
    );
  }
  if (typeof confirmationRecord["projectName"] !== "string") {
    throw new UiHttpError(
      400,
      "INVALID_EXECUTE_REQUEST",
      "confirmation must include the exact project name",
    );
  }
  const confirmsCreation =
    confirmationRecord["createProject"] === true &&
    confirmationRecord["resumeProject"] === undefined &&
    confirmationRecord["destinationProjectId"] === undefined;
  const confirmsResume =
    confirmationRecord["resumeProject"] === true &&
    confirmationRecord["createProject"] === undefined &&
    typeof confirmationRecord["destinationProjectId"] === "number" &&
    Number.isSafeInteger(confirmationRecord["destinationProjectId"]) &&
    confirmationRecord["destinationProjectId"] > 0;
  if (!confirmsCreation && !confirmsResume) {
    throw new UiHttpError(
      400,
      "INVALID_EXECUTE_REQUEST",
      "confirmation must explicitly create a project or resume a confirmed destination project",
    );
  }
  return {
    sessionId,
    planRevision,
    executionToken,
    confirmation: confirmsCreation
      ? {
          createProject: true,
          projectName: confirmationRecord["projectName"],
        }
      : {
          resumeProject: true,
          projectName: confirmationRecord["projectName"],
          destinationProjectId: confirmationRecord["destinationProjectId"] as number,
        },
  };
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right, "en-US"))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

function userMappingForPlan(
  users: ImportPlan["users"],
): Readonly<Record<string, ManualUserResolution>> {
  return Object.fromEntries(
    users.map((user) => [
      String(user.sourceUserId),
      {
        sourceUsername: user.sourceUsername,
        sourceFullName: user.sourceFullName,
        resolvedEmail: user.resolvedEmail,
        destinationUserId: user.destinationUserId,
        status: user.status,
      },
    ]),
  );
}

function revisionFor(
  manifest: EditManifest,
  projectName: string,
  userMapping: Readonly<Record<string, unknown>>,
  inviteUsers: boolean,
  costMetric?: string,
): string {
  const createMutationSemantics = {
    action: "create-project",
    projectName,
    costMetric: costMetric ?? null,
    allowMasterDataCreate: false,
    appendSourceMetadata: false,
    copyAttachmentsFromSource: false,
    createMissingTags: false,
    inviteUsers,
    sourceTimezone: null,
  };
  return createHash("sha256")
    .update(
      JSON.stringify(
        canonicalValue({
          manifest,
          userMapping,
          createMutationSemantics,
        }),
      ),
      "utf8",
    )
    .digest("hex");
}

interface PlanStateSelection {
  readonly statePath: string;
  readonly action: UiExecutionAction;
  readonly destinationProjectId?: number;
}

function hasMeaningfulImportProgress(state: ImportState): boolean {
  return (
    state.destinationCreatedByImporter ||
    state.destinationProjectId !== undefined ||
    state.projectCreationAttempt !== undefined ||
    Object.values(state.mappings).some((mapping) => Object.keys(mapping).length > 0)
  );
}

function nodeErrorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;
}

/**
 * Selects an earlier revision's state only when it is provably the same
 * create-project import. This is intentionally fail-closed: a malformed,
 * unverifiable, ambiguous, or duplicate compatible state can represent a
 * project that was already created remotely.
 */
async function stateSelectionForPlan(input: {
  readonly stateDirectory: string;
  readonly currentStatePath: string;
  readonly zipHash: string;
  readonly sourceProjectId: number;
  readonly dataset: ImportPlan["dataset"];
}): Promise<PlanStateSelection> {
  let entries: Array<{ readonly name: string; isFile(): boolean }>;
  try {
    entries = await readdir(input.stateDirectory, { withFileTypes: true });
  } catch (error: unknown) {
    if (nodeErrorCode(error) === "ENOENT") {
      return { statePath: input.currentStatePath, action: "create-project" };
    }
    throw error;
  }

  const normalizedHash = input.zipHash.toLowerCase();
  const stateName = new RegExp(`^${normalizedHash}-[a-f0-9]{64}\\.json$`, "u");
  const candidates = entries
    .filter((entry) => entry.isFile() && stateName.test(entry.name))
    .map((entry) => ({ name: entry.name, path: join(input.stateDirectory, entry.name) }))
    .sort((left, right) => left.name.localeCompare(right.name, "en-US"));
  const compatible: {
    readonly name: string;
    readonly path: string;
    readonly destinationProjectId: number;
  }[] = [];
  const plannedSemantics = importDatasetMutationSemantics(input.dataset, false);

  for (const candidate of candidates) {
    let state: ImportState;
    try {
      state = await readImportStateFile(candidate.path);
    } catch (error: unknown) {
      throw new UiHttpError(
        409,
        "RESUME_STATE_INVALID",
        "A saved state for this ZIP is unreadable or invalid; inspect it before creating another project",
        [candidate.name, error instanceof Error ? error.message : String(error)],
      );
    }
    const isCurrentRevision = candidate.path === input.currentStatePath;
    if (state.zipHash.toLowerCase() !== normalizedHash) {
      throw new UiHttpError(
        409,
        "RESUME_STATE_ARCHIVE_MISMATCH",
        "A saved state filename matches this ZIP but its contents belong to a different archive",
        [candidate.name],
      );
    }
    if (state.sourceProjectId !== input.sourceProjectId) {
      throw new UiHttpError(
        409,
        "RESUME_STATE_SOURCE_MISMATCH",
        "A saved state for this ZIP belongs to a different source project",
        [candidate.name],
      );
    }
    if (!hasMeaningfulImportProgress(state)) continue;

    const belongsToCreateImport =
      state.destinationCreatedByImporter || state.projectCreationAttempt !== undefined;
    if (!belongsToCreateImport) {
      if (isCurrentRevision) {
        throw new UiHttpError(
          409,
          "RESUME_STATE_TARGET_MODE_MISMATCH",
          "The current state belongs to an existing-project import and cannot be used by this create-project plan",
          [candidate.name],
        );
      }
      continue;
    }
    if (state.sourceSnapshot === undefined) {
      throw new UiHttpError(
        409,
        "RESUME_STATE_UNVERIFIABLE",
        "A progressed state for this ZIP has no source snapshot, so the UI cannot safely decide whether to resume it",
        [candidate.name],
      );
    }
    const compatibleSemantics =
      state.appendSourceMetadata !== true &&
      importDatasetMutationSemantics(state.sourceSnapshot, false) === plannedSemantics;
    if (!compatibleSemantics) {
      if (isCurrentRevision) {
        throw new UiHttpError(
          409,
          "RESUME_STATE_PLAN_MISMATCH",
          "The current state was created from different import data and cannot be paired with this plan",
          [candidate.name],
        );
      }
      continue;
    }
    if (state.projectCreationAttempt !== undefined) {
      throw new UiHttpError(
        409,
        "RESUME_STATE_CREATE_OUTCOME_AMBIGUOUS",
        "A matching state contains an unresolved create-project attempt. Inspect HacknPlan and recover it with an explicit destination project ID before continuing",
        [candidate.name],
      );
    }
    const destinationProjectId = state.destinationProjectId;
    if (destinationProjectId === undefined) {
      throw new UiHttpError(
        409,
        "RESUME_STATE_DESTINATION_UNCONFIRMED",
        "A matching progressed state has no confirmed destination project ID; inspect it before continuing",
        [candidate.name],
      );
    }
    compatible.push({ name: candidate.name, path: candidate.path, destinationProjectId });
  }

  if (compatible.length > 1) {
    throw new UiHttpError(
      409,
      "COMPATIBLE_RESUME_STATE_AMBIGUOUS",
      "More than one saved state matches this plan; select and reconcile the correct state before executing",
      compatible.map((candidate) => candidate.name),
    );
  }
  const selected = compatible[0];
  return selected === undefined
    ? { statePath: input.currentStatePath, action: "create-project" }
    : {
        statePath: selected.path,
        action: "resume-project",
        destinationProjectId: selected.destinationProjectId,
      };
}

function configuredApiKey(environment: NodeJS.ProcessEnv): string | undefined {
  const value = environment["HACKNPLAN_API_KEY"]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

function redactText(value: string, secret: string | undefined): string {
  return secret === undefined || secret === ""
    ? value
    : value.replaceAll(secret, "[REDACTED]");
}

function redactProgressEvent(
  event: ConsoleProgressEvent,
  secret: string | undefined,
): ConsoleProgressEvent {
  if (event.level === "progress") {
    return {
      ...event,
      section: redactText(event.section, secret),
      message: redactText(event.message, secret),
    };
  }
  if (event.level === "debug") {
    // Debug details are intentionally omitted from the browser job API.
    return { level: "debug", message: redactText(event.message, secret) };
  }
  return { ...event, message: redactText(event.message, secret) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function numericCounts(
  value: unknown,
  secret: string | undefined,
): Readonly<Record<string, number>> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, number] =>
      typeof entry[1] === "number" && Number.isFinite(entry[1]),
  );
  return entries.length === 0
    ? undefined
    : Object.fromEntries(entries.map(([key, count]) => [redactText(key, secret), count]));
}

async function readExecutionResult(
  reportDirectory: string,
  exitCode: number,
  apiKey: string | undefined,
): Promise<UiExecutionResult> {
  let value: unknown;
  try {
    value = JSON.parse(
      await readFile(join(reportDirectory, "import-result.json"), "utf8"),
    ) as unknown;
  } catch {
    return {
      exitCode,
      destinationProjectId: null,
      importStatus: "EXECUTION_FAILED",
      completedPhases: [],
      error:
        "Execution did not produce a readable import-result report; its outcome is unconfirmed",
      resumable: false,
    };
  }
  if (!isRecord(value)) {
    return {
      exitCode,
      destinationProjectId: null,
      importStatus: "EXECUTION_FAILED",
      completedPhases: [],
      error: "Execution produced a malformed import-result report",
      resumable: false,
    };
  }
  if (value["mode"] !== "execute") {
    return {
      exitCode,
      destinationProjectId: null,
      importStatus: "EXECUTION_FAILED",
      completedPhases: [],
      error: "Execution did not produce an execute-mode import result",
      resumable: false,
    };
  }
  const rawDestination = value["destinationProjectId"];
  const destinationProjectId =
    typeof rawDestination === "number" &&
    Number.isSafeInteger(rawDestination) &&
    rawDestination > 0
      ? rawDestination
      : null;
  const rawStatus = value["status"];
  const rawCompletedPhases = value["completedPhases"];
  const completedPhasesAreValid =
    Array.isArray(rawCompletedPhases) &&
    rawCompletedPhases.every((phase) => typeof phase === "string");
  const completedPhases = completedPhasesAreValid
    ? (rawCompletedPhases as string[]).map((phase) => redactText(phase, apiKey))
    : [];
  const rawError = value["error"];
  let error =
    typeof rawError === "string" ? redactText(rawError, apiKey) : undefined;
  const knownStatuses = new Set([
    "EXECUTION_BLOCKED",
    "EXECUTION_FAILED",
    "EXECUTION_COMPLETED",
    "EXECUTION_COMPLETED_WITH_DIFFERENCES",
  ]);
  let importStatus: string;
  if (!completedPhasesAreValid) {
    importStatus = "EXECUTION_FAILED";
    error = "Execution produced a malformed completedPhases report field";
  } else if (rawStatus !== undefined && typeof rawStatus !== "string") {
    importStatus = "EXECUTION_FAILED";
    error = "Execution produced a malformed import status field";
  } else if (typeof rawStatus === "string" && !knownStatuses.has(rawStatus)) {
    importStatus = "EXECUTION_FAILED";
    error = `Execution produced an unrecognized import status (${redactText(rawStatus, apiKey)}); its outcome is unconfirmed`;
  } else if (typeof rawStatus === "string") {
    importStatus = rawStatus;
  } else {
    importStatus =
      exitCode === 0
        ? "EXECUTION_COMPLETED"
        : "EXECUTION_COMPLETED_WITH_DIFFERENCES";
  }
  if (
    (importStatus === "EXECUTION_COMPLETED" ||
      importStatus === "EXECUTION_COMPLETED_WITH_DIFFERENCES") &&
    destinationProjectId === null
  ) {
    importStatus = "EXECUTION_FAILED";
    error =
      "Execution completion was reported without a destination project ID; its outcome is unconfirmed";
  }
  const created = numericCounts(value["created"], apiKey);
  const reused = numericCounts(value["reused"], apiKey);
  const skipped = numericCounts(value["skipped"], apiKey);
  return {
    exitCode,
    destinationProjectId,
    importStatus,
    completedPhases,
    ...(created === undefined ? {} : { created }),
    ...(reused === undefined ? {} : { reused }),
    ...(skipped === undefined ? {} : { skipped }),
    ...(error === undefined ? {} : { error }),
    // A destination ID is the minimum evidence needed to resume without
    // risking creation of a second project after an ambiguous response.
    resumable: destinationProjectId !== null,
  };
}

function terminalStatus(result: UiExecutionResult): UiExecutionStatus {
  if (result.importStatus === "EXECUTION_BLOCKED") return "blocked";
  if (result.importStatus === "EXECUTION_FAILED") return "failed";
  return result.exitCode === 0 ? "succeeded" : "failed";
}

function executionJobResponse(job: UiExecutionJob): object {
  return {
    jobId: job.id,
    sessionId: job.sessionId,
    planRevision: job.planRevision,
    action: job.action,
    projectName: job.projectName,
    destinationProjectId: job.destinationProjectId ?? null,
    status: job.status,
    createdAt: job.createdAt,
    ...(job.startedAt === undefined ? {} : { startedAt: job.startedAt }),
    ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
    progress: job.progress,
    ...(job.result === undefined ? {} : { result: job.result }),
    reportDirectory: job.reportDirectory,
  };
}

function mimeType(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".ico":
      return "image/x-icon";
    default:
      return "application/octet-stream";
  }
}

async function serveStatic(
  request: IncomingMessage,
  response: ServerResponse,
  staticDirectory: string,
  pathname: string,
): Promise<void> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    methodNotAllowed(response, "GET, HEAD");
    return;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new UiHttpError(400, "INVALID_PATH", "Request path is not valid UTF-8");
  }
  if (decoded.includes("\0")) {
    throw new UiHttpError(400, "INVALID_PATH", "Request path contains an invalid character");
  }
  const relativeName = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const root = resolve(staticDirectory);
  const candidate = resolve(root, relativeName);
  const pathFromRoot = relative(root, candidate);
  if (pathFromRoot.startsWith("..") || isAbsolute(pathFromRoot)) {
    throw new UiHttpError(404, "NOT_FOUND", "Static resource not found");
  }
  let resolvedFile: string;
  try {
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(candidate)]);
    const realRelative = relative(realRoot, realFile);
    if (realRelative.startsWith("..") || isAbsolute(realRelative)) {
      throw new UiHttpError(404, "NOT_FOUND", "Static resource not found");
    }
    resolvedFile = realFile;
  } catch (error) {
    if (error instanceof UiHttpError) throw error;
    throw new UiHttpError(404, "NOT_FOUND", "Static resource not found");
  }
  const fileStat = await stat(resolvedFile);
  if (!fileStat.isFile() || fileStat.size > MAX_STATIC_BYTES) {
    throw new UiHttpError(404, "NOT_FOUND", "Static resource not found");
  }
  const body = request.method === "HEAD" ? null : await readFile(resolvedFile);
  securityHeaders(response);
  response.statusCode = 200;
  response.setHeader("Content-Type", mimeType(resolvedFile));
  response.setHeader("Content-Length", fileStat.size);
  response.setHeader("Cache-Control", "no-cache");
  response.end(body);
}

function archiveResponse(session: UiSession): ArchiveSessionResponse {
  const model = session.loaded.model;
  const manifest = createEditManifest(session.loaded);
  const project = model.projects[0];
  if (project === undefined) throw new TypeError("Validated source project disappeared");
  return {
    sessionId: session.id,
    zipHash: session.loaded.zipHash,
    project: {
      id: project.projectId,
      name: project.name,
      description: project.description,
      info: project.info,
    },
    counts: session.loaded.preflight.counts,
    costMetric: {
      id: project.costMetricId,
      name: costMetricFromExportId(project.costMetricId) ?? null,
    },
    milestones: manifest.milestones,
    boards: manifest.boards,
    // Member selection is intentionally opt-in in the UI. A selected user is
    // reused when already present and invited only when the live API exposes a
    // trustworthy email address during execution.
    users: model.projectUsers.map((user) => ({
      id: user.userId,
      included: false,
      username: user.username,
      fullName: user.fullName,
      isActive: user.isActive,
      isAdmin: user.isAdmin,
    })),
    includeAssignments: false,
    stages: model.stages.map((stage) => ({
      id: stage.stageId,
      name: stage.name,
      status: stage.status,
      isUnblocker: stage.isUnblocker,
    })),
    categories: model.categories.map((category) => ({
      id: category.categoryId,
      name: category.name,
    })),
    importanceLevels: model.importanceLevels.map((importance) => ({
      id: importance.importanceLevelId,
      name: importance.name,
    })),
    workItems: manifest.workItems,
    warnings: session.loaded.preflight.warnings,
  };
}

function validPort(port: number): boolean {
  return Number.isSafeInteger(port) && port >= 0 && port <= 65_535;
}

function loopbackAuthorities(request: IncomingMessage): {
  readonly hosts: ReadonlySet<string>;
  readonly origins: ReadonlySet<string>;
} {
  const localPort = request.socket.localPort;
  if (localPort === undefined) {
    throw new UiHttpError(400, "INVALID_HOST", "Request has no local TCP port");
  }
  return {
    hosts: new Set([
      `127.0.0.1:${String(localPort)}`,
      `localhost:${String(localPort)}`,
    ]),
    origins: new Set([
      `http://127.0.0.1:${String(localPort)}`,
      `http://localhost:${String(localPort)}`,
    ]),
  };
}

function enforceLocalRequestBoundary(request: IncomingMessage, mutation: boolean): void {
  const allowed = loopbackAuthorities(request);
  const host = request.headers.host?.trim().toLowerCase();
  if (host === undefined || !allowed.hosts.has(host)) {
    throw new UiHttpError(
      400,
      "INVALID_HOST",
      "Host must identify this server through 127.0.0.1 or localhost on its local port",
    );
  }
  if (!mutation) return;

  const origin = request.headers.origin;
  if (origin !== undefined && !allowed.origins.has(origin.trim().toLowerCase())) {
    throw new UiHttpError(
      403,
      "CROSS_ORIGIN_REQUEST_REJECTED",
      "Plan-changing requests are accepted only from this local UI origin",
    );
  }
  const fetchSite = request.headers["sec-fetch-site"]?.trim().toLowerCase();
  if (fetchSite === "cross-site") {
    throw new UiHttpError(
      403,
      "CROSS_SITE_REQUEST_REJECTED",
      "Cross-site plan-changing requests are not accepted",
    );
  }
}

export function createUiServer(options: UiServerOptions = {}): UiServerController {
  const configuredPort = options.port ?? DEFAULT_PORT;
  if (!validPort(configuredPort)) throw new TypeError("UI port must be an integer from 0 to 65535");
  const reportDirectory = resolve(options.reportDirectory ?? join("reports"));
  const staticDirectory = resolve(options.staticDirectory ?? join("src", "ui", "public"));
  const stateDirectory = resolve(options.stateDirectory ?? join(".import-state", "ui"));
  const environment = options.environment ?? process.env;
  const executionRunner = options.executionRunner ?? runCli;
  const maxSessions = options.maxSessions ?? 8;
  if (!Number.isSafeInteger(maxSessions) || maxSessions <= 0 || maxSessions > 100) {
    throw new TypeError("maxSessions must be an integer from 1 through 100");
  }
  const sessions = new Map<string, UiSession>();
  const jobs = new Map<string, UiExecutionJob>();
  const jobByPlan = new Map<string, string>();
  const planningSessions = new Set<string>();
  const activeRuns = new Set<Promise<void>>();
  let activeJobId: string | undefined;
  let reportWriteTail: Promise<void> = Promise.resolve();

  const activeJobForSession = (sessionId: string): UiExecutionJob | undefined =>
    [...jobs.values()].find(
      (job) =>
        job.sessionId === sessionId &&
        (job.status === "queued" || job.status === "running"),
    );

  const executionAttemptForSession = (sessionId: string): UiExecutionJob | undefined =>
    [...jobs.values()].find((job) => job.sessionId === sessionId);

  const cleanupSession = async (session: UiSession): Promise<void> => {
    if (activeJobForSession(session.id) !== undefined) return;
    sessions.delete(session.id);
    for (const [jobId, job] of jobs) {
      if (job.sessionId !== session.id) continue;
      jobs.delete(jobId);
      jobByPlan.delete(`${job.sessionId}:${job.planRevision}`);
    }
    await rm(session.uploadDirectory, { recursive: true, force: true });
  };

  const pruneSessions = async (): Promise<void> => {
    const expiry = Date.now() - SESSION_TTL_MS;
    for (const session of [...sessions.values()]) {
      if (
        session.lastAccessedAt < expiry &&
        activeJobForSession(session.id) === undefined
      ) {
        await cleanupSession(session);
      }
    }
    while (sessions.size >= maxSessions) {
      const oldest = [...sessions.values()]
        .filter((session) => activeJobForSession(session.id) === undefined)
        .sort((left, right) => left.lastAccessedAt - right.lastAccessedAt)[0];
      if (oldest === undefined) break;
      await cleanupSession(oldest);
    }
    if (sessions.size >= maxSessions) {
      throw new UiHttpError(
        503,
        "SESSION_CAPACITY_REACHED",
        "All local upload sessions are currently executing; try again after one finishes",
      );
    }
  };

  const sessionFor = async (id: string): Promise<UiSession> => {
    const session = sessions.get(id);
    if (session === undefined) {
      throw new UiHttpError(404, "SESSION_NOT_FOUND", "Upload session was not found or expired");
    }
    if (
      Date.now() - session.lastAccessedAt >= SESSION_TTL_MS &&
      activeJobForSession(session.id) === undefined
    ) {
      await cleanupSession(session);
      throw new UiHttpError(404, "SESSION_NOT_FOUND", "Upload session was not found or expired");
    }
    session.lastAccessedAt = Date.now();
    return session;
  };

  const serializeReportWrite = async <T>(operation: () => Promise<T>): Promise<T> => {
    const waitFor = reportWriteTail;
    let release!: () => void;
    reportWriteTail = new Promise<void>((resolvePromise) => {
      release = resolvePromise;
    });
    await waitFor;
    try {
      return await operation();
    } finally {
      release();
    }
  };

  const handleArchive = async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method !== "POST") {
      methodNotAllowed(response, "POST");
      return;
    }
    if (contentType(request) !== "application/zip") {
      throw new UiHttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Use application/zip");
    }
    const uploadDirectory = await mkdtemp(join(tmpdir(), "hacknplan-ui-upload-"));
    const uploadPath = join(uploadDirectory, "export.zip");
    let retained = false;
    try {
      await writeArchiveUpload(request, uploadPath);
      const loaded = await loadExport(uploadPath, {
        limits: { maxArchiveBytes: MAX_ARCHIVE_BYTES },
      });
      if (!loaded.preflight.ok) {
        throw new UiHttpError(
          422,
          "INVALID_EXPORT",
          `Export validation found ${String(loaded.preflight.errors.length)} error(s)`,
          loaded.preflight.errors.map((issue) => `${issue.code}: ${issue.message}`),
        );
      }
      await pruneSessions();
      const session: UiSession = {
        id: randomUUID(),
        loaded,
        uploadDirectory,
        uploadPath,
        createdAt: Date.now(),
        lastAccessedAt: Date.now(),
      };
      sessions.set(session.id, session);
      retained = true;
      sendJson(response, 200, archiveResponse(session));
    } finally {
      if (!retained) await rm(uploadDirectory, { recursive: true, force: true });
    }
  };

  const handlePlan = async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method !== "POST") {
      methodNotAllowed(response, "POST");
      return;
    }
    const planRequest = asPlanRequest(await readJson(request));
    const session = await sessionFor(planRequest.sessionId);
    if (planningSessions.has(session.id)) {
      throw new UiHttpError(
        409,
        "PLAN_GENERATION_IN_PROGRESS",
        "Another plan is already being generated for this upload session",
      );
    }
    planningSessions.add(session.id);
    try {
      if (executionAttemptForSession(session.id) !== undefined) {
        throw new UiHttpError(
          409,
          "PLAN_FROZEN_AFTER_EXECUTION",
          "This plan is frozen after an execution attempt; retry the exact plan or upload the ZIP again to shape a new import",
        );
      }
      const project = session.loaded.model.projects[0];
      if (project === undefined) throw new TypeError("Validated source project disappeared");
      const baseManifest = createEditManifest(session.loaded);
      const projectEdit =
        planRequest.project === undefined
          ? {
              name: project.name,
              description: project.description,
              info: project.info,
            }
          : (planRequest.project as EditManifestProject);
      const manifest: EditManifest = {
        schemaVersion: 4,
        zipHash: session.loaded.zipHash,
        sourceProjectId: project.projectId,
        project: projectEdit,
        milestones:
          planRequest.milestones === undefined
            ? baseManifest.milestones
            : (planRequest.milestones as readonly EditManifestMilestone[]),
        boards: planRequest.boards as readonly EditManifestBoard[],
        users:
          planRequest.users === undefined
            ? baseManifest.users
            : (planRequest.users as readonly EditManifestUser[]),
        includeAssignments: planRequest.includeAssignments,
        workItems: planRequest.workItems as readonly EditManifestWorkItem[],
      };
      const applied = applyEditManifest(session.loaded, manifest);
      const projectName = applied.manifest.project.name;
      const basePlan = buildImportPlan(applied.model, {
        zipHash: session.loaded.zipHash,
        preflight: applied.preflight,
        target: { mode: "create", projectName },
      });
      const editWarnings = applied.summary.warnings.map((warning) => ({
        code: warning.code,
        message: warning.message,
      }));
      const invitationWarnings = planRequest.inviteUsers
        ? [
            {
              code: "SELECTED_USER_INVITATIONS_ENABLED",
              message:
                "Selected people will be reused when already present and otherwise invited only when HacknPlan provides an authoritative email address.",
            },
          ]
        : [];
      const plan: ImportPlan = {
        ...basePlan,
        warnings: [...editWarnings, ...invitationWarnings, ...basePlan.warnings],
      };
      const userMapping = userMappingForPlan(plan.users);
      const costMetric =
        planRequest.costMetric ?? costMetricFromExportId(project.costMetricId);
      const planRevision = revisionFor(
        applied.manifest,
        projectName,
        userMapping,
        planRequest.inviteUsers,
        costMetric,
      );
      const sessionReportDirectory = join(
        reportDirectory,
        "ui-sessions",
        session.id,
        "revisions",
        planRevision,
      );
      const manifestPath = join(sessionReportDirectory, "edit-manifest.json");
      const downloadPath = join(sessionReportDirectory, "import-plan.json");
      const currentStatePath = join(
        stateDirectory,
        `${session.loaded.zipHash.toLowerCase()}-${planRevision}.json`,
      );
      const stateSelection = await stateSelectionForPlan({
        stateDirectory,
        currentStatePath,
        zipHash: session.loaded.zipHash,
        sourceProjectId: project.projectId,
        dataset: plan.dataset,
      });
      const executionToken = randomUUID();
      await serializeReportWrite(async () => {
        await mkdir(sessionReportDirectory, { recursive: true });
        await writeJsonReport(manifestPath, applied.manifest);
        await writePlanningReports({
          reportDirectory: sessionReportDirectory,
          preflight: applied.preflight,
          plan,
          archive: {
            ...session.loaded.archive,
            path: "<private local UI upload>",
          },
        });
        await writeDryRunResult(sessionReportDirectory, plan);
        await writeFinalSummary({ reportDirectory: sessionReportDirectory, plan });
      });
      session.planPath = downloadPath;
      session.manifestPath = manifestPath;
      session.preparedPlan = {
        revision: planRevision,
        executionToken,
        projectName,
        action: stateSelection.action,
        ...(stateSelection.destinationProjectId === undefined
          ? {}
          : { destinationProjectId: stateSelection.destinationProjectId }),
        manifest: structuredClone(applied.manifest),
        userMapping: structuredClone(userMapping),
        inviteUsers: planRequest.inviteUsers,
        reportDirectory: sessionReportDirectory,
        statePath: stateSelection.statePath,
        readyForExecution: plan.readyForExecution,
        ...(costMetric === undefined ? {} : { costMetric }),
      };
      sendJson(response, 200, {
        sessionId: session.id,
        planRevision,
        summary: {
          zipHash: plan.zipHash,
          sourceProjectId: project.projectId,
          sourceProjectName: project.name,
          ...applied.summary,
          readyForExecution: plan.readyForExecution,
          planWarnings: plan.warnings,
          planErrors: plan.errors,
          willCreate: plan.willCreate,
        },
        planDownloadUrl: `/api/plan/${session.id}`,
        manifestDownloadUrl: `/api/manifest/${session.id}`,
        manifestPath,
        reportDirectory: sessionReportDirectory,
        execution: {
          action: stateSelection.action,
          projectName,
          destinationProjectId: stateSelection.destinationProjectId ?? null,
          planRevision,
          actionToken: executionToken,
          apiKeyConfigured: configuredApiKey(environment) !== undefined,
          inviteUsers: planRequest.inviteUsers,
          selectedPeople: applied.summary.counts.projectUsers.retained,
          includeAssignments: applied.manifest.includeAssignments,
          costMetric: costMetric ?? null,
          executeUrl: "/api/execute",
        },
      });
    } finally {
      planningSessions.delete(session.id);
    }
  };

  const sendDownload = async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    maximumBytes: number,
    unavailableCode: string,
    unavailableMessage: string,
    filename: string,
  ): Promise<void> => {
    let fileStat;
    try {
      fileStat = await stat(path);
    } catch {
      throw new UiHttpError(404, unavailableCode, unavailableMessage);
    }
    if (!fileStat.isFile() || fileStat.size > maximumBytes) {
      throw new UiHttpError(404, unavailableCode, unavailableMessage);
    }
    const body = request.method === "HEAD" ? null : await readFile(path);
    securityHeaders(response);
    response.statusCode = 200;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Content-Length", fileStat.size);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    response.end(body);
  };

  const handlePlanDownload = async (
    request: IncomingMessage,
    response: ServerResponse,
    sessionId: string,
  ) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      methodNotAllowed(response, "GET, HEAD");
      return;
    }
    const session = await sessionFor(sessionId);
    if (session.planPath === undefined) {
      throw new UiHttpError(404, "PLAN_NOT_GENERATED", "No plan has been generated for this session");
    }
    await sendDownload(
      request,
      response,
      session.planPath,
      MAX_PLAN_DOWNLOAD_BYTES,
      "PLAN_NOT_FOUND",
      "Generated plan file is unavailable",
      `hacknplan-import-plan-${session.id}.json`,
    );
  };

  const handleManifestDownload = async (
    request: IncomingMessage,
    response: ServerResponse,
    sessionId: string,
  ) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      methodNotAllowed(response, "GET, HEAD");
      return;
    }
    const session = await sessionFor(sessionId);
    if (session.manifestPath === undefined) {
      throw new UiHttpError(
        404,
        "MANIFEST_NOT_GENERATED",
        "No edit manifest has been generated for this session",
      );
    }
    await sendDownload(
      request,
      response,
      session.manifestPath,
      MAX_MANIFEST_JSON_BYTES,
      "MANIFEST_NOT_FOUND",
      "Generated edit manifest file is unavailable",
      `hacknplan-edit-manifest-${session.id}.json`,
    );
  };

  const runExecutionJob = (job: UiExecutionJob, session: UiSession): void => {
    const prepared = session.preparedPlan;
    const apiKey = configuredApiKey(environment);
    const execution = (async (): Promise<void> => {
      job.status = "running";
      job.startedAt = new Date().toISOString();
      let runnerStarted = false;
      try {
        if (prepared === undefined || prepared.revision !== job.planRevision) {
          throw new Error("Prepared execution plan disappeared before its job started");
        }
        await mkdir(job.reportDirectory, { recursive: true });
        const executionManifestPath = join(job.reportDirectory, "edit-manifest.json");
        const executionUserMappingPath = join(job.reportDirectory, "user-mapping.json");
        await Promise.all([
          writeJsonReport(executionManifestPath, prepared.manifest),
          writeJsonReport(executionUserMappingPath, prepared.userMapping),
        ]);
        // Recompute at the last possible point before handing control to the
        // live runner. The runner receives this per-attempt snapshot, never
        // the mutable manifest download exposed to the user.
        if (
          revisionFor(
            prepared.manifest,
            prepared.projectName,
            prepared.userMapping,
            prepared.inviteUsers,
            prepared.costMetric,
          ) !== job.planRevision
        ) {
          throw new Error("Prepared execution manifest no longer matches its reviewed revision");
        }
        const argv = [
          "--zip",
          session.uploadPath,
          "--edit-manifest",
          executionManifestPath,
          "--create-project",
          "--project-name",
          prepared.projectName,
          "--execute",
          "--state",
          prepared.statePath,
          "--report-dir",
          job.reportDirectory,
          "--user-mapping",
          executionUserMappingPath,
          ...(prepared.inviteUsers ? ["--invite-users"] : []),
          ...(prepared.costMetric === undefined
            ? []
            : ["--cost-metric", prepared.costMetric]),
        ];
        runnerStarted = true;
        const exitCode = await executionRunner(argv, {
          environment,
          manualUserMappings: structuredClone(prepared.userMapping),
          onProgress: (event) => {
            job.progress.push(redactProgressEvent(event, apiKey));
            if (job.progress.length > MAX_JOB_PROGRESS_EVENTS) {
              job.progress.splice(0, job.progress.length - MAX_JOB_PROGRESS_EVENTS);
            }
          },
        });
        job.result = await readExecutionResult(
          job.reportDirectory,
          exitCode,
          apiKey,
        );
        job.status = terminalStatus(job.result);
      } catch (error: unknown) {
        const message = redactText(
          error instanceof Error ? error.message : "Execution runner failed",
          apiKey,
        );
        if (!runnerStarted) {
          job.result = {
            exitCode: 1,
            destinationProjectId: null,
            importStatus: "EXECUTION_BLOCKED",
            completedPhases: [],
            error: `Execution was blocked before the live runner started: ${message}`,
            resumable: false,
          };
          job.status = "blocked";
          return;
        }
        const reported = await readExecutionResult(
          job.reportDirectory,
          1,
          apiKey,
        );
        job.result = {
          ...reported,
          exitCode: 1,
          importStatus:
            reported.importStatus === "EXECUTION_BLOCKED"
              ? "EXECUTION_BLOCKED"
              : "EXECUTION_FAILED",
          error:
            reported.error === undefined
              ? message
              : `${reported.error}; ${message}`,
        };
        job.status = terminalStatus(job.result);
      } finally {
        job.finishedAt = new Date().toISOString();
        if (activeJobId === job.id) activeJobId = undefined;
        session.lastAccessedAt = Date.now();
      }
    })();
    activeRuns.add(execution);
    void execution.finally(() => activeRuns.delete(execution));
  };

  const handleExecute = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    if (request.method !== "POST") {
      methodNotAllowed(response, "POST");
      return;
    }
    const executionRequest = asExecuteRequest(
      await readJson(request, MAX_EXECUTE_JSON_BYTES),
    );
    const session = await sessionFor(executionRequest.sessionId);
    if (planningSessions.has(session.id)) {
      throw new UiHttpError(
        409,
        "PLAN_GENERATION_IN_PROGRESS",
        "Wait for the current plan generation to finish before executing",
      );
    }
    const prepared = session.preparedPlan;
    if (prepared === undefined || session.manifestPath === undefined) {
      throw new UiHttpError(
        409,
        "PLAN_NOT_GENERATED",
        "Generate the import plan before executing it",
      );
    }
    if (executionRequest.planRevision !== prepared.revision) {
      throw new UiHttpError(
        409,
        "STALE_PLAN_REVISION",
        "The shaped import changed; confirm and execute the current generated plan",
      );
    }
    if (executionRequest.executionToken !== prepared.executionToken) {
      throw new UiHttpError(
        403,
        "INVALID_EXECUTION_TOKEN",
        "The execution confirmation token is invalid or expired",
      );
    }
    const confirmationMatches =
      executionRequest.confirmation.projectName === prepared.projectName &&
      (prepared.action === "create-project"
        ? "createProject" in executionRequest.confirmation &&
          executionRequest.confirmation.createProject === true
        : "resumeProject" in executionRequest.confirmation &&
          executionRequest.confirmation.resumeProject === true &&
          executionRequest.confirmation.destinationProjectId ===
            prepared.destinationProjectId);
    if (!confirmationMatches) {
      throw new UiHttpError(
        400,
        "PROJECT_NAME_CONFIRMATION_MISMATCH",
        "Confirm the exact destination project and requested execution action before execution",
      );
    }
    if (!prepared.readyForExecution) {
      throw new UiHttpError(
        409,
        "PLAN_NOT_READY",
        "The generated plan contains blockers and cannot be executed",
      );
    }
    if (configuredApiKey(environment) === undefined) {
      throw new UiHttpError(
        409,
        "API_KEY_REQUIRED",
        "Set HACKNPLAN_API_KEY in the local .env file and restart the UI before execution",
      );
    }

    const planKey = `${session.id}:${prepared.revision}`;
    const existingJobId = jobByPlan.get(planKey);
    const existingJob =
      existingJobId === undefined ? undefined : jobs.get(existingJobId);
    if (
      existingJob !== undefined &&
      (existingJob.status === "queued" ||
        existingJob.status === "running" ||
        existingJob.status === "succeeded")
    ) {
      sendJson(response, 202, {
        jobId: existingJob.id,
        statusUrl: `/api/execute/${existingJob.id}`,
      });
      return;
    }
    if (
      existingJob !== undefined &&
      existingJob.status === "failed" &&
      existingJob.result?.resumable !== true
    ) {
      throw new UiHttpError(
        409,
        "EXECUTION_OUTCOME_AMBIGUOUS",
        "The previous attempt has no confirmed destination project ID. Inspect HacknPlan and the local reports/state before starting another import",
      );
    }
    if (activeJobId !== undefined) {
      throw new UiHttpError(
        409,
        "EXECUTION_BUSY",
        "Another HacknPlan import is currently executing in this local UI",
      );
    }

    const jobId = randomUUID();
    const job: UiExecutionJob = {
      id: jobId,
      sessionId: session.id,
      planRevision: prepared.revision,
      projectName: prepared.projectName,
      action: prepared.action,
      ...(prepared.destinationProjectId === undefined
        ? {}
        : { destinationProjectId: prepared.destinationProjectId }),
      reportDirectory: join(prepared.reportDirectory, "executions", jobId),
      statePath: prepared.statePath,
      createdAt: new Date().toISOString(),
      status: "queued",
      progress: [],
    };
    jobs.set(job.id, job);
    jobByPlan.set(planKey, job.id);
    activeJobId = job.id;
    runExecutionJob(job, session);
    sendJson(response, 202, {
      jobId: job.id,
      statusUrl: `/api/execute/${job.id}`,
    });
  };

  const handleExecutionStatus = (
    request: IncomingMessage,
    response: ServerResponse,
    jobId: string,
  ): void => {
    if (request.method !== "GET") {
      methodNotAllowed(response, "GET");
      return;
    }
    const job = jobs.get(jobId);
    if (job === undefined) {
      throw new UiHttpError(404, "EXECUTION_JOB_NOT_FOUND", "Execution job was not found");
    }
    const session = sessions.get(job.sessionId);
    if (session !== undefined) session.lastAccessedAt = Date.now();
    sendJson(response, 200, executionJobResponse(job));
  };

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", `http://${LOOPBACK_HOST}`);
      const mutationRoute =
        request.method === "POST" &&
        (url.pathname === "/api/archive" ||
          url.pathname === "/api/plan" ||
          url.pathname === "/api/execute");
      enforceLocalRequestBoundary(request, mutationRoute);
      if (url.pathname === "/api/health") {
        if (request.method !== "GET") {
          methodNotAllowed(response, "GET");
          return;
        }
        sendJson(response, 200, {
          status: "ok",
          mode: "local-create-project",
          executeEndpoint: true,
          apiKeyConfigured: configuredApiKey(environment) !== undefined,
        });
        return;
      }
      if (url.pathname === "/api/archive") {
        await handleArchive(request, response);
        return;
      }
      if (url.pathname === "/api/plan") {
        await handlePlan(request, response);
        return;
      }
      if (url.pathname === "/api/execute") {
        await handleExecute(request, response);
        return;
      }
      const executionMatch = /^\/api\/execute\/([0-9a-f-]+)$/iu.exec(url.pathname);
      if (executionMatch !== null) {
        handleExecutionStatus(request, response, executionMatch[1] ?? "");
        return;
      }
      const planMatch = /^\/api\/plan\/([0-9a-f-]+)$/iu.exec(url.pathname);
      if (planMatch !== null) {
        await handlePlanDownload(request, response, planMatch[1] ?? "");
        return;
      }
      const manifestMatch = /^\/api\/manifest\/([0-9a-f-]+)$/iu.exec(url.pathname);
      if (manifestMatch !== null) {
        await handleManifestDownload(request, response, manifestMatch[1] ?? "");
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        throw new UiHttpError(404, "NOT_FOUND", "API endpoint not found");
      }
      await serveStatic(request, response, staticDirectory, url.pathname);
    })().catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy(error instanceof Error ? error : undefined);
        return;
      }
      if (error instanceof UiHttpError) {
        sendJson(response, error.status, {
          error: {
            code: error.code,
            message: error.message,
            ...(error.details.length === 0 ? {} : { details: error.details }),
          },
        });
        return;
      }
      const candidate = error as { code?: unknown; message?: unknown; details?: unknown };
      const code = typeof candidate.code === "string" ? candidate.code : "INTERNAL_ERROR";
      const rawMessage =
        typeof candidate.message === "string" && code !== "INTERNAL_ERROR"
          ? candidate.message
          : "The local UI server could not complete the request";
      const message = redactText(rawMessage, configuredApiKey(environment));
      const details = (Array.isArray(candidate.details)
        ? candidate.details.filter((item): item is string => typeof item === "string")
        : []).map((item) => redactText(item, configuredApiKey(environment)));
      sendJson(response, code === "INTERNAL_ERROR" ? 500 : 400, {
        error: {
          code,
          message,
          ...(details.length === 0 ? {} : { details }),
        },
      });
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;

  const listen = async (port = configuredPort): Promise<UiServerAddress> => {
    if (!validPort(port)) throw new TypeError("UI port must be an integer from 0 to 65535");
    if (server.listening) throw new Error("UI server is already listening");
    await new Promise<void>((resolvePromise, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        resolvePromise();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, LOOPBACK_HOST);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("UI server did not return a TCP address");
    }
    return {
      host: LOOPBACK_HOST,
      port: address.port,
      url: `http://${LOOPBACK_HOST}:${String(address.port)}`,
    };
  };

  const close = async (): Promise<void> => {
    if (server.listening) {
      await new Promise<void>((resolvePromise, reject) => {
        server.close((error) => {
          if (error !== undefined) reject(error);
          else resolvePromise();
        });
        server.closeIdleConnections();
      });
    }
    // Closing the UI never cancels a mutating import. Let its persisted-state
    // workflow finish, then remove only private uploaded ZIP copies.
    await Promise.allSettled([...activeRuns]);
    await Promise.all([...sessions.values()].map(async (session) => cleanupSession(session)));
  };

  return { server, listen, close };
}

export async function startUiServer(options: UiServerOptions = {}): Promise<StartedUiServer> {
  const controller = createUiServer(options);
  const address = await controller.listen();
  return { ...controller, address };
}

function configuredMainPort(): number {
  const value = process.env["PORT"];
  if (value === undefined || value.trim() === "") return DEFAULT_PORT;
  if (!/^\d+$/u.test(value)) throw new TypeError("PORT must be an integer from 1 to 65535");
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) {
    throw new TypeError("PORT must be an integer from 1 to 65535");
  }
  return port;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && pathToFileURL(resolve(entryPath)).href === import.meta.url) {
  loadDotenv({ quiet: true });
  startUiServer({ port: configuredMainPort() })
    .then((running) => {
      console.log(`HacknPlan importer UI: ${running.address.url}`);
      const shutdown = (): void => {
        void running.close().finally(() => process.exit(0));
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Unable to start local UI server");
      process.exitCode = 1;
    });
}
