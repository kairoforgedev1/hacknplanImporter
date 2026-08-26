import { readFile } from "node:fs/promises";

import type {
  Board,
  HacknPlanClient,
  Milestone,
  Project,
  ProjectUser,
  WorkItem,
} from "../hacknplan/index.js";
import type { DestinationMasterData } from "../mapping/index.js";
import type { HacknPlanExport } from "../models/index.js";
import type { UserResolutionInput } from "../planning/index.js";

export interface ManualUserResolution extends UserResolutionInput {
  readonly sourceUsername?: string;
  readonly sourceFullName?: string;
}

export interface LivePreflightWarning {
  readonly code: string;
  readonly message: string;
}

export interface LiveInspection {
  readonly authenticated: boolean;
  readonly sourceProject?: Project;
  readonly sourceUsers: readonly ProjectUser[];
  readonly targetProject?: Project;
  readonly targetWorkItemCount?: number;
  readonly targetWorkItems: readonly WorkItem[];
  readonly targetMilestones: readonly Milestone[];
  readonly targetBoards: readonly Board[];
  readonly destinationMasterData?: DestinationMasterData;
  readonly userResolutions: Readonly<Record<string, UserResolutionInput>>;
  readonly warnings: readonly LivePreflightWarning[];
}

function isNotFoundOrForbidden(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("status" in error)) return false;
  const status = (error as { readonly status?: unknown }).status;
  return status === 403 || status === 404;
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

function validDestinationId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function optionalEmail(value: unknown, context: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !/^[^\s@]+@[^\s@]+$/u.test(value.trim())) {
    throw new Error(`${context} contains an invalid email address`);
  }
  return normalize(value);
}

function parseManualEntry(
  raw: unknown,
  context: string,
): ManualUserResolution {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${context} must be an object`);
  }
  const record = raw as Record<string, unknown>;
  const resolvedEmail = optionalEmail(record["resolvedEmail"], context);
  const rawDestination = record["destinationUserId"];
  if (
    rawDestination !== undefined &&
    rawDestination !== null &&
    !validDestinationId(rawDestination)
  ) {
    throw new Error(`${context}.destinationUserId must be null or a positive integer`);
  }
  const sourceUsername = record["sourceUsername"];
  const sourceFullName = record["sourceFullName"];
  if (sourceUsername !== undefined && typeof sourceUsername !== "string") {
    throw new Error(`${context}.sourceUsername must be a string`);
  }
  if (sourceFullName !== undefined && typeof sourceFullName !== "string") {
    throw new Error(`${context}.sourceFullName must be a string`);
  }
  return {
    ...(resolvedEmail === undefined ? {} : { resolvedEmail }),
    ...(rawDestination === undefined
      ? {}
      : { destinationUserId: rawDestination as number | null }),
    ...(sourceUsername === undefined ? {} : { sourceUsername }),
    ...(sourceFullName === undefined ? {} : { sourceFullName }),
  };
}

/** Reads both the documented keyed mapping shape and this tool's array report shape. */
export async function readUserMappingFile(
  path: string,
): Promise<Readonly<Record<string, ManualUserResolution>>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const value: unknown = JSON.parse(text);
  const result: Record<string, ManualUserResolution> = {};
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new Error(`user mapping entry ${index + 1} must be an object`);
      }
      const sourceUserId = (entry as Record<string, unknown>)["sourceUserId"];
      if (!validDestinationId(sourceUserId)) {
        throw new Error(`user mapping entry ${index + 1} has an invalid sourceUserId`);
      }
      result[String(sourceUserId)] = parseManualEntry(
        entry,
        `user mapping entry ${index + 1}`,
      );
    });
    return result;
  }
  if (typeof value !== "object" || value === null) {
    throw new Error("user mapping JSON must be an object keyed by source user ID");
  }
  for (const [sourceId, entry] of Object.entries(value)) {
    if (!/^\d+$/u.test(sourceId) || !validDestinationId(Number(sourceId))) {
      throw new Error(`user mapping key ${JSON.stringify(sourceId)} is not a positive user ID`);
    }
    result[sourceId] = parseManualEntry(entry, `user mapping ${sourceId}`);
  }
  return result;
}

function uniqueByEmail(users: readonly ProjectUser[], email: string): ProjectUser | undefined {
  const matches = users.filter((candidate) => normalize(candidate.user.email) === email);
  return matches.length === 1 ? matches[0] : undefined;
}

function uniqueByUsername(
  users: readonly ProjectUser[],
  username: string,
): ProjectUser | undefined {
  const normalized = normalize(username);
  const matches = users.filter(
    (candidate) => normalize(candidate.user.username) === normalized,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function resolveUsers(input: {
  readonly model: HacknPlanExport;
  readonly sourceUsers: readonly ProjectUser[];
  readonly targetUsers: readonly ProjectUser[];
  readonly manual: Readonly<Record<string, ManualUserResolution>>;
  readonly warnings: LivePreflightWarning[];
}): Readonly<Record<string, UserResolutionInput>> {
  const result: Record<string, UserResolutionInput> = {};
  const sourceById = new Map(input.sourceUsers.map((entry) => [entry.user.id, entry]));
  const targetById = new Map(input.targetUsers.map((entry) => [entry.user.id, entry]));

  for (const source of input.model.projectUsers) {
    const key = String(source.userId);
    const manual = input.manual[key];
    const liveSource = sourceById.get(source.userId);
    const liveEmail = liveSource?.user.email.trim();
    const email =
      liveEmail === undefined || liveEmail === ""
        ? (manual?.resolvedEmail ?? null)
        : normalize(liveEmail);

    let destination: ProjectUser | undefined;
    if (manual?.destinationUserId != null) {
      destination = targetById.get(manual.destinationUserId);
      if (destination === undefined && input.targetUsers.length > 0) {
        input.warnings.push({
          code: "MANUAL_DESTINATION_USER_NOT_PRESENT",
          message: `Manual destination user mapping for source user ${key} is not a member of the target project`,
        });
      }
    }
    destination ??= targetById.get(source.userId);
    if (destination === undefined && email !== null) {
      destination = uniqueByEmail(input.targetUsers, email);
    }
    destination ??= uniqueByUsername(input.targetUsers, source.username);

    result[key] = {
      resolvedEmail: email,
      destinationUserId: destination?.user.id ?? null,
    };
  }
  return result;
}

export async function inspectLiveData(input: {
  readonly client: HacknPlanClient;
  readonly model: HacknPlanExport;
  readonly targetProjectId?: number;
  readonly manualUserMappings?: Readonly<Record<string, ManualUserResolution>>;
}): Promise<LiveInspection> {
  await input.client.getCurrentUser();
  const warnings: LivePreflightWarning[] = [];
  let sourceProject: Project | undefined;
  let sourceUsers: ProjectUser[] = [];
  const sourceProjectId = input.model.projects[0]?.projectId;
  if (sourceProjectId !== undefined) {
    try {
      sourceProject = await input.client.getProject(sourceProjectId);
    } catch (error: unknown) {
      if (!isNotFoundOrForbidden(error)) throw error;
      warnings.push({
        code: "SOURCE_PROJECT_UNAVAILABLE",
        message: `Source project ${sourceProjectId} is not accessible; API-only creation values and default-board identity remain unresolved`,
      });
    }
    try {
      sourceUsers = await input.client.listProjectUsers(sourceProjectId, {
        includeInactive: true,
        includeGuests: true,
      });
    } catch (error: unknown) {
      if (!isNotFoundOrForbidden(error)) throw error;
      warnings.push({
        code: "SOURCE_USERS_UNAVAILABLE",
        message: "Source project users are not accessible; unresolved email addresses remain null",
      });
    }
  }

  let targetProject: Project | undefined;
  let targetWorkItemCount: number | undefined;
  let targetWorkItems: WorkItem[] = [];
  let destinationMasterData: DestinationMasterData | undefined;
  let targetUsers: ProjectUser[] = [];
  let targetMilestones: Milestone[] = [];
  let targetBoards: Board[] = [];
  if (input.targetProjectId !== undefined) {
    targetProject = await input.client.getProject(input.targetProjectId);
    const [
      workItems,
      categories,
      stages,
      importanceLevels,
      users,
      milestones,
      boards,
    ] = await Promise.all([
      input.client.listAllWorkItems(input.targetProjectId),
      input.client.listProjectCategories(input.targetProjectId),
      input.client.listProjectStages(input.targetProjectId),
      input.client.listProjectImportanceLevels(input.targetProjectId),
      input.client.listProjectUsers(input.targetProjectId, {
        includeInactive: true,
        includeGuests: true,
      }),
      input.client.listMilestones(input.targetProjectId, { includeClosed: true }),
      input.client.listBoards(input.targetProjectId, { includeClosed: true }),
    ]);
    targetWorkItemCount = workItems.length;
    targetWorkItems = workItems;
    targetUsers = users;
    targetMilestones = milestones;
    targetBoards = boards;
    destinationMasterData = {
      categories: categories.map((item) => ({ id: item.categoryId, name: item.name })),
      stages: stages.map((item) => ({ id: item.stageId, name: item.name })),
      importanceLevels: importanceLevels.map((item) => ({
        id: item.importanceLevelId,
        name: item.name,
      })),
    };
  }

  const userResolutions = resolveUsers({
    model: input.model,
    sourceUsers,
    targetUsers,
    manual: input.manualUserMappings ?? {},
    warnings,
  });
  return {
    authenticated: true,
    sourceUsers,
    targetWorkItems,
    targetMilestones,
    targetBoards,
    userResolutions,
    warnings,
    ...(sourceProject === undefined ? {} : { sourceProject }),
    ...(targetProject === undefined ? {} : { targetProject }),
    ...(targetWorkItemCount === undefined ? {} : { targetWorkItemCount }),
    ...(destinationMasterData === undefined ? {} : { destinationMasterData }),
  };
}
