import { HacknPlanInvalidResponseError } from "./errors.js";
import type {
  Board,
  Milestone,
  PagedResult,
  Project,
  ProjectCategory,
  ProjectFile,
  ProjectImportanceLevel,
  ProjectStage,
  ProjectStorageData,
  ProjectTag,
  ProjectUser,
  User,
  WorkItem,
  WorkItemAttachment,
  WorkItemDependency,
  WorkItemProjectUser,
  WorkItemSubTask,
  WorkItemUser,
} from "./types.js";

type Decoder<T> = (value: unknown) => T;

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new HacknPlanInvalidResponseError(`${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function integer(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (!Number.isInteger(value)) {
    throw new HacknPlanInvalidResponseError(`${label}.${key} must be an integer.`);
  }
  return value as number;
}

function finiteNumber(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HacknPlanInvalidResponseError(`${label}.${key} must be a finite number.`);
  }
  return value;
}

function string(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== "string") {
    throw new HacknPlanInvalidResponseError(`${label}.${key} must be a string.`);
  }
  return value;
}

function boolean(record: Record<string, unknown>, key: string, label: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") {
    throw new HacknPlanInvalidResponseError(`${label}.${key} must be a boolean.`);
  }
  return value;
}

function optionalInteger(record: Record<string, unknown>, key: string, label: string): void {
  const value = record[key];
  if (value !== undefined && value !== null && !Number.isInteger(value)) {
    throw new HacknPlanInvalidResponseError(`${label}.${key} must be an integer or null.`);
  }
}

function optionalFiniteNumber(record: Record<string, unknown>, key: string, label: string): void {
  const value = record[key];
  if (
    value !== undefined &&
    value !== null &&
    (typeof value !== "number" || !Number.isFinite(value))
  ) {
    throw new HacknPlanInvalidResponseError(`${label}.${key} must be a finite number or null.`);
  }
}

function optionalString(record: Record<string, unknown>, key: string, label: string): void {
  const value = record[key];
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new HacknPlanInvalidResponseError(`${label}.${key} must be a string or null.`);
  }
}

function optionalBoolean(record: Record<string, unknown>, key: string, label: string): void {
  const value = record[key];
  if (value !== undefined && value !== null && typeof value !== "boolean") {
    throw new HacknPlanInvalidResponseError(`${label}.${key} must be a boolean or null.`);
  }
}

function optionalObject<T>(
  record: Record<string, unknown>,
  key: string,
  decoder: Decoder<T>,
): void {
  const value = record[key];
  if (value !== undefined && value !== null) {
    decoder(value);
  }
}

function optionalArray<T>(
  record: Record<string, unknown>,
  key: string,
  decoder: Decoder<T>,
  label: string,
): void {
  const value = record[key];
  if (value !== undefined) {
    decodeArray(value, decoder, `${label}.${key}`);
  }
}

export function decodeArray<T>(value: unknown, decoder: Decoder<T>, label: string): T[] {
  if (!Array.isArray(value)) {
    throw new HacknPlanInvalidResponseError(`${label} must be a JSON array.`);
  }
  return value.map((entry) => decoder(entry));
}

export function decodePagedResult<T>(
  value: unknown,
  decoder: Decoder<T>,
  label: string,
): PagedResult<T> {
  const result = object(value, label);
  const items = result["items"];
  return {
    totalCount: integer(result, "totalCount", label),
    offset: integer(result, "offset", label),
    limit: integer(result, "limit", label),
    items: decodeArray(items, decoder, `${label}.items`),
  };
}

export function decodeUser(value: unknown): User {
  const result = object(value, "user");
  integer(result, "id", "user");
  string(result, "username", "user");
  string(result, "email", "user");
  string(result, "name", "user");
  string(result, "creationDate", "user");
  return result as unknown as User;
}

function decodeWorkItemUser(value: unknown): WorkItemUser {
  const result = object(value, "workItem.user");
  integer(result, "id", "workItem.user");
  string(result, "username", "workItem.user");
  string(result, "name", "workItem.user");
  optionalString(result, "email", "workItem.user");
  optionalString(result, "creationDate", "workItem.user");
  return result as unknown as WorkItemUser;
}

function decodeWorkItemProjectUser(value: unknown): WorkItemProjectUser {
  const result = object(value, "workItem.assignedUser");
  integer(result, "projectId", "workItem.assignedUser");
  decodeWorkItemUser(result["user"]);
  boolean(result, "isAdmin", "workItem.assignedUser");
  boolean(result, "isGuest", "workItem.assignedUser");
  boolean(result, "isActive", "workItem.assignedUser");
  string(result, "creationDate", "workItem.assignedUser");
  return result as unknown as WorkItemProjectUser;
}

export function decodeProject(value: unknown): Project {
  const result = object(value, "project");
  integer(result, "id", "project");
  integer(result, "workspaceId", "project");
  string(result, "name", "project");
  string(result, "costMetric", "project");
  string(result, "creationDate", "project");
  object(result["owner"], "project.owner");
  object(result["moduleConfig"], "project.moduleConfig");
  optionalInteger(result, "defaultBoardId", "project");
  return result as unknown as Project;
}

export function decodeProjectUser(value: unknown): ProjectUser {
  const result = object(value, "projectUser");
  integer(result, "projectId", "projectUser");
  decodeUser(result["user"]);
  boolean(result, "isAdmin", "projectUser");
  boolean(result, "isGuest", "projectUser");
  boolean(result, "isActive", "projectUser");
  return result as unknown as ProjectUser;
}

export function decodeMilestone(value: unknown): Milestone {
  const result = object(value, "milestone");
  integer(result, "projectId", "milestone");
  integer(result, "milestoneId", "milestone");
  string(result, "name", "milestone");
  string(result, "creationDate", "milestone");
  optionalString(result, "generalInfo", "milestone");
  optionalString(result, "startDate", "milestone");
  optionalString(result, "dueDate", "milestone");
  return result as unknown as Milestone;
}

export function decodeMilestoneUpdate(value: unknown, expectedId: number): Milestone {
  if (Array.isArray(value)) {
    const matches = value.map(decodeMilestone).filter((entry) => entry.milestoneId === expectedId);
    if (matches.length !== 1) {
      throw new HacknPlanInvalidResponseError(
        "The milestone update response did not contain exactly one matching milestone.",
      );
    }
    return matches[0] as Milestone;
  }
  return decodeMilestone(value);
}

export function decodeBoard(value: unknown): Board {
  const result = object(value, "board");
  integer(result, "projectId", "board");
  integer(result, "boardId", "board");
  string(result, "name", "board");
  string(result, "creationDate", "board");
  optionalInteger(result, "milestoneId", "board");
  optionalString(result, "description", "board");
  optionalString(result, "generalInfo", "board");
  optionalString(result, "startDate", "board");
  optionalString(result, "dueDate", "board");
  optionalBoolean(result, "isDefault", "board");
  return result as unknown as Board;
}

/**
 * HacknPlan's live board-create response can omit `projectId` even though the
 * documented board representation includes it. The request path already
 * supplies the authoritative project ID, so create may restore only that
 * omitted field. Known-board updates are followed by an authoritative GET
 * instead because their mutation responses can omit several identity fields.
 */
export function decodeBoardMutation(value: unknown, expectedProjectId: number): Board {
  const result = object(value, "board");
  const decoded = decodeBoard(
    result["projectId"] === undefined
      ? { ...result, projectId: expectedProjectId }
      : result,
  );
  if (decoded.projectId !== expectedProjectId) {
    throw new HacknPlanInvalidResponseError(
      "board.projectId does not match the requested project.",
    );
  }
  return decoded;
}

export function decodeProjectCategory(value: unknown): ProjectCategory {
  const result = object(value, "projectCategory");
  integer(result, "projectId", "projectCategory");
  integer(result, "categoryId", "projectCategory");
  string(result, "name", "projectCategory");
  return result as unknown as ProjectCategory;
}

export function decodeProjectStage(value: unknown): ProjectStage {
  const result = object(value, "projectStage");
  integer(result, "projectId", "projectStage");
  integer(result, "stageId", "projectStage");
  string(result, "name", "projectStage");
  string(result, "status", "projectStage");
  boolean(result, "isUnblocker", "projectStage");
  return result as unknown as ProjectStage;
}

export function decodeProjectImportanceLevel(value: unknown): ProjectImportanceLevel {
  const result = object(value, "projectImportanceLevel");
  integer(result, "projectId", "projectImportanceLevel");
  integer(result, "importanceLevelId", "projectImportanceLevel");
  string(result, "name", "projectImportanceLevel");
  return result as unknown as ProjectImportanceLevel;
}

export function decodeProjectTag(value: unknown): ProjectTag {
  const result = object(value, "projectTag");
  integer(result, "projectId", "projectTag");
  integer(result, "tagId", "projectTag");
  string(result, "name", "projectTag");
  return result as unknown as ProjectTag;
}

export function decodeWorkItem(value: unknown): WorkItem {
  const result = object(value, "workItem");
  integer(result, "projectId", "workItem");
  integer(result, "workItemId", "workItem");
  string(result, "title", "workItem");
  boolean(result, "isStory", "workItem");
  finiteNumber(result, "estimatedCost", "workItem");
  optionalInteger(result, "parentStoryId", "workItem");
  optionalString(result, "description", "workItem");
  optionalObject(result, "category", decodeProjectCategory);
  optionalObject(result, "stage", decodeProjectStage);
  optionalFiniteNumber(result, "loggedCost", "workItem");
  optionalString(result, "startDate", "workItem");
  optionalString(result, "dueDate", "workItem");
  optionalObject(result, "user", decodeWorkItemUser);
  optionalObject(result, "board", decodeBoard);
  optionalArray(result, "assignedUsers", decodeWorkItemProjectUser, "workItem");
  optionalArray(result, "tags", decodeProjectTag, "workItem");
  optionalObject(result, "importanceLevel", decodeProjectImportanceLevel);
  optionalObject(result, "picture", decodeWorkItemAttachment);
  return result as unknown as WorkItem;
}

export function decodeWorkItemSubTask(value: unknown): WorkItemSubTask {
  const result = object(value, "workItemSubTask");
  integer(result, "projectId", "workItemSubTask");
  integer(result, "workItemId", "workItemSubTask");
  integer(result, "subTaskId", "workItemSubTask");
  string(result, "title", "workItemSubTask");
  boolean(result, "isCompleted", "workItemSubTask");
  integer(result, "index", "workItemSubTask");
  return result as unknown as WorkItemSubTask;
}

export function decodeWorkItemDependency(value: unknown): WorkItemDependency {
  const result = object(value, "workItemDependency");
  decodeWorkItem(result["workItem"]);
  boolean(result, "isResolved", "workItemDependency");
  return result as unknown as WorkItemDependency;
}

export function decodeProjectFile(value: unknown): ProjectFile {
  const result = object(value, "projectFile");
  integer(result, "projectId", "projectFile");
  integer(result, "fileId", "projectFile");
  string(result, "name", "projectFile");
  string(result, "url", "projectFile");
  integer(result, "size", "projectFile");
  boolean(result, "isImage", "projectFile");
  return result as unknown as ProjectFile;
}

export function decodeWorkItemAttachment(value: unknown): WorkItemAttachment {
  const result = object(value, "workItemAttachment");
  integer(result, "projectId", "workItemAttachment");
  integer(result, "workItemId", "workItemAttachment");
  integer(result, "attachmentId", "workItemAttachment");
  decodeProjectFile(result["file"]);
  boolean(result, "isCardPicture", "workItemAttachment");
  return result as unknown as WorkItemAttachment;
}

export function decodeProjectStorageData(value: unknown): ProjectStorageData {
  const result = object(value, "projectStorageData");
  integer(result, "projectId", "projectStorageData");
  finiteNumber(result, "totalSpace", "projectStorageData");
  finiteNumber(result, "totalUsedSpace", "projectStorageData");
  finiteNumber(result, "projectUsedSpace", "projectStorageData");
  finiteNumber(result, "fileLimit", "projectStorageData");
  return result as unknown as ProjectStorageData;
}
