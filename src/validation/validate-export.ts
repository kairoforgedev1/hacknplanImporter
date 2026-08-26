import type { HacknPlanExport } from "../models/export.js";
import type {
  PreflightCounts,
  PreflightIssue,
  PreflightResult,
  PreflightSeverity,
} from "../models/preflight.js";
import { scanAttachmentPlaceholders } from "../planning/placeholders.js";

interface IssueInput {
  readonly severity: PreflightSeverity;
  readonly code: string;
  readonly message: string;
  readonly file?: string;
  readonly row?: number;
  readonly field?: string;
  readonly value?: string | number | boolean | null;
}

class IssueCollector {
  readonly issues: PreflightIssue[];

  constructor(initial: readonly PreflightIssue[]) {
    this.issues = [...initial];
  }

  add(input: IssueInput): void {
    this.issues.push(input);
  }

  error(input: Omit<IssueInput, "severity">): void {
    this.add({ ...input, severity: "error" });
  }

  warning(input: Omit<IssueInput, "severity">): void {
    this.add({ ...input, severity: "warning" });
  }
}

interface ProjectOwnedRow {
  readonly projectId: number;
}

function normalizedName(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

function reportDuplicates<T>(
  collector: IssueCollector,
  rows: readonly T[],
  file: string,
  label: string,
  keyOf: (row: T) => string,
): void {
  const firstRowByKey = new Map<string, number>();
  rows.forEach((row, index) => {
    const key = keyOf(row);
    const firstRow = firstRowByKey.get(key);
    if (firstRow === undefined) {
      firstRowByKey.set(key, index + 2);
      return;
    }
    collector.error({
      code: "DUPLICATE_ID",
      message: `${file} row ${index + 2} duplicates ${label} ${key} first seen at row ${firstRow}`,
      file,
      row: index + 2,
      field: label,
      value: key,
    });
  });
}

function reportDuplicateNames<T>(
  collector: IssueCollector,
  rows: readonly T[],
  file: string,
  nameOf: (row: T) => string,
): void {
  const firstByName = new Map<string, { readonly row: number; readonly original: string }>();
  rows.forEach((row, index) => {
    const name = nameOf(row);
    const normalized = normalizedName(name);
    const first = firstByName.get(normalized);
    if (first === undefined) {
      firstByName.set(normalized, { row: index + 2, original: name });
      return;
    }
    collector.error({
      code: "DUPLICATE_NORMALIZED_NAME",
      message: `${file} row ${index + 2} name ${JSON.stringify(name)} conflicts with ${JSON.stringify(first.original)} at row ${first.row} after trim/case normalization`,
      file,
      row: index + 2,
      field: "Name",
      value: name,
    });
  });
}

function checkProjectIds(
  collector: IssueCollector,
  sourceProjectId: number | null,
  collections: readonly {
    readonly file: string;
    readonly rows: readonly ProjectOwnedRow[];
  }[],
): void {
  if (sourceProjectId === null) {
    return;
  }
  for (const collection of collections) {
    collection.rows.forEach((row, index) => {
      if (row.projectId !== sourceProjectId) {
        collector.error({
          code: "PROJECT_ID_MISMATCH",
          message: `${collection.file} row ${index + 2} belongs to project ${row.projectId}, expected ${sourceProjectId}`,
          file: collection.file,
          row: index + 2,
          field: "ProjectId",
          value: row.projectId,
        });
      }
    });
  }
}

function missingReference(
  collector: IssueCollector,
  file: string,
  row: number,
  field: string,
  value: number,
  target: string,
): void {
  collector.error({
    code: "DANGLING_REFERENCE",
    message: `${file} row ${row} references missing ${target} ${value} through ${field}`,
    file,
    row,
    field,
    value,
  });
}

function countExport(model: HacknPlanExport): PreflightCounts {
  const placeholders = scanAttachmentPlaceholders(model.workItems);
  return {
    projects: model.projects.length,
    boards: model.boards.length,
    milestones: model.milestones.length,
    projectUsers: model.projectUsers.length,
    workItems: model.workItems.length,
    subtasks: model.subtasks.length,
    workItemAssignments: model.workItemUsers.length,
    dependencies: model.workItemDependencies.length,
    workItemTags: model.workItemTags.length,
    worklogs: model.workItemWorklogs.length,
    categories: model.categories.length,
    tags: model.tags.length,
    designElementTypes: model.designElementTypes.length,
    stages: model.stages.length,
    importanceLevels: model.importanceLevels.length,
    backlogWorkItems: model.workItems.filter((item) => item.boardId === null).length,
    attachmentPlaceholderWorkItems: placeholders.workItemCount,
    attachmentPlaceholderReferences: placeholders.referenceCount,
  };
}

export function validateExport(
  model: HacknPlanExport,
  initialIssues: readonly PreflightIssue[] = [],
): PreflightResult {
  const collector = new IssueCollector(initialIssues);

  if (model.projects.length !== 1) {
    collector.error({
      code: "PROJECT_ROW_COUNT",
      message: `project_data.csv must contain exactly one project row; found ${model.projects.length}`,
      file: "project_data.csv",
    });
  }
  const sourceProjectId = model.projects.length === 1 ? model.projects[0]?.projectId ?? null : null;

  checkProjectIds(collector, sourceProjectId, [
    { file: "project_data.csv", rows: model.projects },
    { file: "boards_data.csv", rows: model.boards },
    { file: "milestones_data.csv", rows: model.milestones },
    { file: "project_users_data.csv", rows: model.projectUsers },
    { file: "workitem_data.csv", rows: model.workItems },
    { file: "subtasks_data.csv", rows: model.subtasks },
    { file: "workitem_users_data.csv", rows: model.workItemUsers },
    { file: "workitem_dependencies_data.csv", rows: model.workItemDependencies },
    { file: "workitem_tags_data.csv", rows: model.workItemTags },
    { file: "workitem_worklogs_data.csv", rows: model.workItemWorklogs },
    { file: "categories_data.csv", rows: model.categories },
    { file: "tags_data.csv", rows: model.tags },
    { file: "design_element_types_data.csv", rows: model.designElementTypes },
    { file: "stages_data.csv", rows: model.stages },
    { file: "importance_levels_data.csv", rows: model.importanceLevels },
  ]);

  reportDuplicates(collector, model.projects, "project_data.csv", "ProjectId", (row) =>
    String(row.projectId),
  );
  reportDuplicates(collector, model.boards, "boards_data.csv", "BoardId", (row) =>
    String(row.boardId),
  );
  reportDuplicates(
    collector,
    model.milestones,
    "milestones_data.csv",
    "MilestoneId",
    (row) => String(row.milestoneId),
  );
  reportDuplicates(
    collector,
    model.projectUsers,
    "project_users_data.csv",
    "UserId",
    (row) => String(row.userId),
  );
  reportDuplicates(collector, model.workItems, "workitem_data.csv", "WorkItemId", (row) =>
    String(row.workItemId),
  );
  reportDuplicates(collector, model.subtasks, "subtasks_data.csv", "SubTaskId", (row) =>
    `${row.workItemId}:${row.subtaskId}`,
  );
  reportDuplicates(
    collector,
    model.workItemUsers,
    "workitem_users_data.csv",
    "WorkItemId/UserId",
    (row) => `${row.workItemId}:${row.userId}`,
  );
  reportDuplicates(
    collector,
    model.workItemDependencies,
    "workitem_dependencies_data.csv",
    "WorkItemId/DependencyTaskId",
    (row) => `${row.workItemId}:${row.dependencyTaskId}`,
  );
  reportDuplicates(
    collector,
    model.workItemTags,
    "workitem_tags_data.csv",
    "WorkItemId/TagId",
    (row) => `${row.workItemId}:${row.tagId}`,
  );
  reportDuplicates(
    collector,
    model.workItemWorklogs,
    "workitem_worklogs_data.csv",
    "WorkLogId",
    (row) => String(row.worklogId),
  );
  reportDuplicates(collector, model.categories, "categories_data.csv", "CategoryId", (row) =>
    String(row.categoryId),
  );
  reportDuplicates(collector, model.tags, "tags_data.csv", "TagId", (row) =>
    String(row.tagId),
  );
  reportDuplicates(
    collector,
    model.designElementTypes,
    "design_element_types_data.csv",
    "ElementTypeId",
    (row) => String(row.elementTypeId),
  );
  reportDuplicates(collector, model.stages, "stages_data.csv", "StageId", (row) =>
    String(row.stageId),
  );
  reportDuplicates(
    collector,
    model.importanceLevels,
    "importance_levels_data.csv",
    "ImportanceLevelId",
    (row) => String(row.importanceLevelId),
  );

  reportDuplicateNames(collector, model.categories, "categories_data.csv", (row) => row.name);
  reportDuplicateNames(collector, model.milestones, "milestones_data.csv", (row) => row.name);
  reportDuplicateNames(collector, model.boards, "boards_data.csv", (row) => row.name);
  reportDuplicateNames(collector, model.stages, "stages_data.csv", (row) => row.name);
  reportDuplicateNames(
    collector,
    model.importanceLevels,
    "importance_levels_data.csv",
    (row) => row.name,
  );
  reportDuplicateNames(collector, model.tags, "tags_data.csv", (row) => row.name);

  const milestoneIds = new Set(model.milestones.map((row) => row.milestoneId));
  const boardIds = new Set(model.boards.map((row) => row.boardId));
  const userIds = new Set(model.projectUsers.map((row) => row.userId));
  const usersById = new Map(model.projectUsers.map((row) => [row.userId, row]));
  const workItemsById = new Map(model.workItems.map((row) => [row.workItemId, row]));
  const categoryIds = new Set(model.categories.map((row) => row.categoryId));
  const stageIds = new Set(model.stages.map((row) => row.stageId));
  const importanceIds = new Set(model.importanceLevels.map((row) => row.importanceLevelId));
  const tagsById = new Map(model.tags.map((row) => [row.tagId, row]));

  model.boards.forEach((board, index) => {
    if (board.milestoneId !== null && !milestoneIds.has(board.milestoneId)) {
      missingReference(
        collector,
        "boards_data.csv",
        index + 2,
        "MilestoneId",
        board.milestoneId,
        "milestone",
      );
    }
  });

  model.workItems.forEach((workItem, index) => {
    const row = index + 2;
    if (workItem.boardId !== null && !boardIds.has(workItem.boardId)) {
      missingReference(collector, "workitem_data.csv", row, "BoardId", workItem.boardId, "board");
    }
    if (!categoryIds.has(workItem.categoryId)) {
      missingReference(
        collector,
        "workitem_data.csv",
        row,
        "CategoryId",
        workItem.categoryId,
        "category",
      );
    }
    if (!stageIds.has(workItem.stageId)) {
      missingReference(collector, "workitem_data.csv", row, "StageId", workItem.stageId, "stage");
    }
    if (!importanceIds.has(workItem.importanceLevelId)) {
      missingReference(
        collector,
        "workitem_data.csv",
        row,
        "ImportanceLevelId",
        workItem.importanceLevelId,
        "importance level",
      );
    }
    if (workItem.creatorUserId !== null && !userIds.has(workItem.creatorUserId)) {
      collector.warning({
        code: "UNRESOLVED_CREATOR_REFERENCE",
        message: `workitem_data.csv row ${row} references creator ${workItem.creatorUserId}, who is absent from project_users_data.csv; historical creator identity is not required for import`,
        file: "workitem_data.csv",
        row,
        field: "CreatorUserId",
        value: workItem.creatorUserId,
      });
    }
    if (workItem.parentUserStoryId !== null) {
      const parent = workItemsById.get(workItem.parentUserStoryId);
      if (parent === undefined) {
        missingReference(
          collector,
          "workitem_data.csv",
          row,
          "ParentUserStoryId",
          workItem.parentUserStoryId,
          "parent work item",
        );
      } else if (!parent.isStory) {
        collector.error({
          code: "PARENT_NOT_STORY",
          message: `work item ${workItem.workItemId} references ${parent.workItemId} as its parent, but that item is not a story`,
          file: "workitem_data.csv",
          row,
          field: "ParentUserStoryId",
          value: parent.workItemId,
        });
      }
      if (workItem.parentUserStoryId === workItem.workItemId) {
        collector.error({
          code: "SELF_PARENT_REFERENCE",
          message: `work item ${workItem.workItemId} cannot be its own parent story`,
          file: "workitem_data.csv",
          row,
          field: "ParentUserStoryId",
          value: workItem.workItemId,
        });
      }
    }
    if (workItem.designElementId !== null) {
      collector.warning({
        code: "DESIGN_ELEMENT_REFERENCE_UNVERIFIABLE",
        message: `work item ${workItem.workItemId} references design element ${workItem.designElementId}, but the export has no design-element entity file with which to validate it`,
        file: "workitem_data.csv",
        row,
        field: "DesignElementId",
        value: workItem.designElementId,
      });
    }
  });

  // Parent references form a single-parent graph. Validate cycles separately
  // from dangling/self references so a future export cannot deadlock the
  // parent-first creation phase.
  const parentVisitState = new Map<number, "visiting" | "complete">();
  const parentStack: number[] = [];
  const reportedParentCycles = new Set<string>();
  const rowByWorkItemId = new Map(
    model.workItems.map((workItem, index) => [workItem.workItemId, index + 2]),
  );
  const visitParent = (workItemId: number): void => {
    if (parentVisitState.get(workItemId) === "complete") return;
    parentVisitState.set(workItemId, "visiting");
    parentStack.push(workItemId);
    const parentId = workItemsById.get(workItemId)?.parentUserStoryId ?? null;
    if (parentId !== null && parentId !== workItemId && workItemsById.has(parentId)) {
      if (parentVisitState.get(parentId) === "visiting") {
        const cycleStart = parentStack.indexOf(parentId);
        const cycle = parentStack.slice(cycleStart);
        const cycleKey = [...cycle].sort((left, right) => left - right).join(":");
        if (!reportedParentCycles.has(cycleKey)) {
          reportedParentCycles.add(cycleKey);
          collector.error({
            code: "PARENT_CYCLE",
            message: `work-item parent relationships contain a cycle: ${[...cycle, parentId].join(" -> ")}`,
            file: "workitem_data.csv",
            row: rowByWorkItemId.get(workItemId) ?? 2,
            field: "ParentUserStoryId",
            value: parentId,
          });
        }
      } else {
        visitParent(parentId);
      }
    }
    parentStack.pop();
    parentVisitState.set(workItemId, "complete");
  };
  for (const workItemId of [...workItemsById.keys()].sort((left, right) => left - right)) {
    visitParent(workItemId);
  }

  model.subtasks.forEach((subtask, index) => {
    if (!workItemsById.has(subtask.workItemId)) {
      missingReference(
        collector,
        "subtasks_data.csv",
        index + 2,
        "WorkItemId",
        subtask.workItemId,
        "work item",
      );
    }
  });

  model.workItemUsers.forEach((assignment, index) => {
    const row = index + 2;
    if (!workItemsById.has(assignment.workItemId)) {
      missingReference(
        collector,
        "workitem_users_data.csv",
        row,
        "WorkItemId",
        assignment.workItemId,
        "work item",
      );
    }
    const user = usersById.get(assignment.userId);
    if (user === undefined) {
      missingReference(
        collector,
        "workitem_users_data.csv",
        row,
        "UserId",
        assignment.userId,
        "project user",
      );
    } else if (!user.isActive) {
      collector.warning({
        code: "ASSIGNMENT_TO_INACTIVE_USER",
        message: `assignment row ${row} references inactive source user ${assignment.userId}`,
        file: "workitem_users_data.csv",
        row,
        field: "UserId",
        value: assignment.userId,
      });
    }
  });

  model.workItemDependencies.forEach((dependency, index) => {
    const row = index + 2;
    if (!workItemsById.has(dependency.workItemId)) {
      missingReference(
        collector,
        "workitem_dependencies_data.csv",
        row,
        "WorkItemId",
        dependency.workItemId,
        "work item",
      );
    }
    if (!workItemsById.has(dependency.dependencyTaskId)) {
      missingReference(
        collector,
        "workitem_dependencies_data.csv",
        row,
        "DependencyTaskId",
        dependency.dependencyTaskId,
        "dependency work item",
      );
    }
    if (dependency.workItemId === dependency.dependencyTaskId) {
      collector.error({
        code: "SELF_DEPENDENCY",
        message: `work item ${dependency.workItemId} cannot depend on itself`,
        file: "workitem_dependencies_data.csv",
        row,
      });
    }
  });

  model.workItemTags.forEach((assignment, index) => {
    const row = index + 2;
    if (!workItemsById.has(assignment.workItemId)) {
      missingReference(
        collector,
        "workitem_tags_data.csv",
        row,
        "WorkItemId",
        assignment.workItemId,
        "work item",
      );
    }
    const tag = tagsById.get(assignment.tagId);
    if (tag === undefined) {
      missingReference(
        collector,
        "workitem_tags_data.csv",
        row,
        "TagId",
        assignment.tagId,
        "tag",
      );
    } else if (normalizedName(tag.name) !== normalizedName(assignment.tagName)) {
      collector.warning({
        code: "TAG_NAME_MISMATCH",
        message: `work-item tag name ${JSON.stringify(assignment.tagName)} does not match tags_data.csv name ${JSON.stringify(tag.name)} for tag ${tag.tagId}`,
        file: "workitem_tags_data.csv",
        row,
        field: "TagName",
        value: assignment.tagName,
      });
    }
  });

  model.workItemWorklogs.forEach((worklog, index) => {
    const row = index + 2;
    if (!workItemsById.has(worklog.workItemId)) {
      missingReference(
        collector,
        "workitem_worklogs_data.csv",
        row,
        "WorkItemId",
        worklog.workItemId,
        "work item",
      );
    }
    if (!userIds.has(worklog.userId)) {
      missingReference(
        collector,
        "workitem_worklogs_data.csv",
        row,
        "UserId",
        worklog.userId,
        "project user",
      );
    }
  });

  const errors = collector.issues.filter((issue) => issue.severity === "error");
  const warnings = collector.issues.filter((issue) => issue.severity === "warning");
  return {
    ok: errors.length === 0,
    sourceProjectId,
    counts: countExport(model),
    issues: collector.issues,
    errors,
    warnings,
  };
}
