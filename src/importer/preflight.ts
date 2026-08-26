import { assertZipHash } from "../state/index.js";
import { ImportSafetyError } from "./errors.js";
import { normalizeExactName } from "./safety.js";
import type { ImportDataset } from "./types.js";

export function validateImportDataset(dataset: ImportDataset): void {
  assertZipHash(dataset.zipHash);
  assertPositiveInteger(dataset.sourceProject.id, "source project ID");
  if (dataset.sourceFeatureCounts !== undefined) {
    assertNonnegativeInteger(
      dataset.sourceFeatureCounts.worklogs,
      "source work-log row count",
    );
    assertNonnegativeInteger(
      dataset.sourceFeatureCounts.designElementTypes,
      "source design-element-type count",
    );
  }
  assertUniqueIds(dataset.milestones, "milestone");
  assertUniqueIds(dataset.boards, "board");
  assertUniqueIds(dataset.users, "user");
  assertUniqueIds(dataset.categories, "category", true);
  assertUniqueIds(dataset.stages, "stage");
  assertUniqueIds(dataset.importanceLevels, "importance level");
  assertUniqueIds(dataset.workItems, "work item");
  assertUniqueIds(dataset.subtasks, "subtask");
  assertUniqueIds(dataset.tags, "tag");
  assertUniqueNames(dataset.categories, "category");
  assertUniqueNames(dataset.stages, "stage");
  assertUniqueNames(dataset.importanceLevels, "importance level");
  assertUniqueNames(dataset.tags, "tag");
  assertUniqueNames(dataset.milestones, "milestone");
  assertUniqueNames(dataset.boards, "board");

  const milestoneIds = ids(dataset.milestones);
  const boardIds = ids(dataset.boards);
  const userIds = ids(dataset.users);
  const categoryIds = ids(dataset.categories);
  const stageIds = ids(dataset.stages);
  const importanceIds = ids(dataset.importanceLevels);
  const workItemIds = ids(dataset.workItems);
  const tagIds = ids(dataset.tags);

  for (const board of dataset.boards) {
    if (board.milestoneId !== null && !milestoneIds.has(board.milestoneId)) {
      throw new ImportSafetyError(
        `Board ${String(board.id)} references unknown milestone ${String(board.milestoneId)}`,
      );
    }
    assertImportableDate(board.startingDate, `Board ${String(board.id)} starting date`);
    assertImportableDate(board.dueDate, `Board ${String(board.id)} due date`);
  }
  for (const milestone of dataset.milestones) {
    assertImportableDate(
      milestone.startingDate,
      `Milestone ${String(milestone.id)} starting date`,
    );
    assertImportableDate(milestone.dueDate, `Milestone ${String(milestone.id)} due date`);
  }
  const workItemById = new Map(dataset.workItems.map((item) => [item.id, item]));
  for (const workItem of dataset.workItems) {
    if (workItem.boardId !== null && !boardIds.has(workItem.boardId)) {
      throw new ImportSafetyError(
        `Work item ${String(workItem.id)} references unknown board ${String(workItem.boardId)}`,
      );
    }
    requireReference("category", workItem.id, workItem.categoryId, categoryIds);
    requireReference("stage", workItem.id, workItem.stageId, stageIds);
    requireReference("importance level", workItem.id, workItem.importanceLevelId, importanceIds);
    if (workItem.creatorUserId !== null) {
      requireReference("creator user", workItem.id, workItem.creatorUserId, userIds);
    }
    if (
      workItem.parentUserStoryId !== null &&
      !workItemIds.has(workItem.parentUserStoryId)
    ) {
      throw new ImportSafetyError(
        `Work item ${String(workItem.id)} references unknown parent story ${String(workItem.parentUserStoryId)}`,
      );
    }
    if (workItem.parentUserStoryId === workItem.id) {
      throw new ImportSafetyError(`Work item ${String(workItem.id)} cannot be its own parent story`);
    }
    if (
      workItem.parentUserStoryId !== null &&
      workItemById.get(workItem.parentUserStoryId)?.isStory !== true
    ) {
      throw new ImportSafetyError(
        `Work item ${String(workItem.id)} references non-story parent ${String(workItem.parentUserStoryId)}`,
      );
    }
    if (
      !Number.isFinite(workItem.estimatedCost) ||
      !Number.isFinite(workItem.finalCost) ||
      workItem.estimatedCost < 0 ||
      workItem.finalCost < 0
    ) {
      throw new ImportSafetyError(`Work item ${String(workItem.id)} has an invalid cost`);
    }
    assertImportableDate(
      workItem.startingDate,
      `Work item ${String(workItem.id)} starting date`,
    );
    assertImportableDate(workItem.dueDate, `Work item ${String(workItem.id)} due date`);
  }
  assertAcyclicParents(dataset.workItems);

  const assignmentKeys = new Set<string>();
  for (const assignment of dataset.assignments) {
    requireReference("work item", assignment.workItemId, assignment.workItemId, workItemIds);
    requireReference("assigned user", assignment.workItemId, assignment.userId, userIds);
    const key = `${String(assignment.workItemId)}:${String(assignment.userId)}`;
    if (assignmentKeys.has(key)) {
      throw new ImportSafetyError(`Duplicate work-item assignment ${key}`);
    }
    assignmentKeys.add(key);
  }
  for (const subtask of dataset.subtasks) {
    requireReference("work item", subtask.id, subtask.workItemId, workItemIds);
  }
  const workItemTagKeys = new Set<string>();
  for (const relation of dataset.workItemTags) {
    requireReference("work item", relation.workItemId, relation.workItemId, workItemIds);
    requireReference("tag", relation.workItemId, relation.tagId, tagIds);
    const key = `${String(relation.workItemId)}:${String(relation.tagId)}`;
    if (workItemTagKeys.has(key)) throw new ImportSafetyError(`Duplicate work-item tag ${key}`);
    workItemTagKeys.add(key);
  }
  const dependencyKeys = new Set<string>();
  for (const dependency of dataset.dependencies) {
    requireReference("work item", dependency.workItemId, dependency.workItemId, workItemIds);
    requireReference(
      "dependency work item",
      dependency.workItemId,
      dependency.dependencyWorkItemId,
      workItemIds,
    );
    if (dependency.workItemId === dependency.dependencyWorkItemId) {
      throw new ImportSafetyError(
        `Work item ${String(dependency.workItemId)} cannot depend on itself`,
      );
    }
    const key = `${String(dependency.workItemId)}:${String(dependency.dependencyWorkItemId)}`;
    if (dependencyKeys.has(key)) throw new ImportSafetyError(`Duplicate dependency ${key}`);
    dependencyKeys.add(key);
  }
  for (const placeholder of dataset.attachmentPlaceholders) {
    requireReference("work item", placeholder.workItemId, placeholder.workItemId, workItemIds);
    if (placeholder.tokens.some((token) => !/^\$[1-9]\d*$/u.test(token))) {
      throw new ImportSafetyError(
        `Work item ${String(placeholder.workItemId)} has an invalid attachment placeholder token`,
      );
    }
  }
}

function assertImportableDate(value: string | null | undefined, label: string): void {
  if (value === undefined || value === null || value === "") return;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) {
      throw new ImportSafetyError(`${label} is not a valid calendar date`);
    }
    return;
  }
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/iu.test(value)) {
    throw new ImportSafetyError(
      `${label} has no explicit UTC offset; convert it with --source-timezone before execution`,
    );
  }
  if (!Number.isFinite(Date.parse(value))) {
    throw new ImportSafetyError(`${label} is not a valid offset-qualified date-time`);
  }
}

function assertAcyclicParents(
  workItems: Array<{ id: number; parentUserStoryId: number | null }>,
): void {
  const parentById = new Map(workItems.map((item) => [item.id, item.parentUserStoryId]));
  for (const item of workItems) {
    const path = new Set<number>();
    let current: number | null | undefined = item.id;
    while (current !== null && current !== undefined) {
      if (path.has(current)) {
        throw new ImportSafetyError(
          `Parent-story relationships contain a cycle involving work item ${String(current)}`,
        );
      }
      path.add(current);
      current = parentById.get(current);
    }
  }
}

function ids(values: Array<{ id: number }>): Set<number> {
  return new Set(values.map((value) => value.id));
}

function assertUniqueIds(
  values: Array<{ id: number }>,
  label: string,
  allowNegative = false,
): void {
  const seen = new Set<number>();
  for (const value of values) {
    if (
      !Number.isSafeInteger(value.id) ||
      (allowNegative ? value.id === 0 : value.id <= 0)
    ) {
      throw new ImportSafetyError(`${label} has invalid ID ${String(value.id)}`);
    }
    if (seen.has(value.id)) throw new ImportSafetyError(`Duplicate ${label} ID ${String(value.id)}`);
    seen.add(value.id);
  }
}

function assertUniqueNames(values: Array<{ name: string }>, label: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = normalizeExactName(value.name);
    if (normalized === "") throw new ImportSafetyError(`${label} name cannot be blank`);
    if (seen.has(normalized)) {
      throw new ImportSafetyError(`Duplicate normalized ${label} name ${JSON.stringify(value.name)}`);
    }
    seen.add(normalized);
  }
}

function requireReference(
  label: string,
  ownerId: number,
  referencedId: number,
  validIds: Set<number>,
): void {
  if (!validIds.has(referencedId)) {
    throw new ImportSafetyError(
      `Record ${String(ownerId)} references unknown ${label} ${String(referencedId)}`,
    );
  }
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ImportSafetyError(`${label} must be a positive safe integer`);
  }
}

function assertNonnegativeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ImportSafetyError(`${label} must be a nonnegative safe integer`);
  }
}
