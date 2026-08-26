import { z } from "zod";

import type {
  ExportFileName,
  ExportRow,
  ExportRowsByFile,
} from "../models/export.js";
import { parseExportDate } from "./date.js";

function requiredText(label: string) {
  return z.string().superRefine((value, context) => {
    if (value.trim() === "") {
      context.addIssue({ code: "custom", message: `${label} cannot be empty` });
    }
  });
}

function integerField(label: string, options: { nullable?: boolean; signed?: boolean } = {}) {
  return z.string().transform((raw, context): number | null => {
    const value = raw.trim();
    if (value === "" && options.nullable === true) {
      return null;
    }
    if (!/^-?\d+$/.test(value)) {
      context.addIssue({ code: "custom", message: `${label} must be an integer` });
      return 0;
    }
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) {
      context.addIssue({ code: "custom", message: `${label} is outside the safe integer range` });
      return 0;
    }
    if (options.signed === true && parsed === 0) {
      context.addIssue({ code: "custom", message: `${label} cannot be zero` });
    } else if (options.signed !== true && parsed <= 0) {
      context.addIssue({ code: "custom", message: `${label} must be greater than zero` });
    }
    return parsed;
  });
}

function numberField(label: string, options: { nonnegative?: boolean } = {}) {
  return z.string().transform((raw, context): number => {
    const value = raw.trim();
    const parsed = Number(value);
    if (value === "" || !Number.isFinite(parsed)) {
      context.addIssue({ code: "custom", message: `${label} must be a finite number` });
      return 0;
    }
    if (options.nonnegative === true && parsed < 0) {
      context.addIssue({ code: "custom", message: `${label} cannot be negative` });
    }
    return parsed;
  });
}

function booleanField(label: string) {
  return z.string().transform((raw, context): boolean => {
    switch (raw.trim().toLowerCase()) {
      case "true":
      case "1":
        return true;
      case "false":
      case "0":
        return false;
      default:
        context.addIssue({ code: "custom", message: `${label} must be True or False` });
        return false;
    }
  });
}

const dateField = z.string().transform((raw, context) => {
  const parsed = parseExportDate(raw);
  if (parsed === null) {
    context.addIssue({ code: "custom", message: "date is not in a supported format" });
    return { raw, normalized: null, timezone: "empty" as const };
  }
  return parsed;
});

const projectId = integerField("ProjectId");

const rowSchemas = {
  "project_data.csv": z
    .object({
      ProjectId: projectId,
      Name: requiredText("Name"),
      Description: z.string(),
      Info: z.string(),
      CostMetricId: integerField("CostMetricId", { nullable: true }),
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      name: row.Name,
      description: row.Description,
      info: row.Info,
      costMetricId: row.CostMetricId,
      creationDate: row.CreationDate,
    })),
  "boards_data.csv": z
    .object({
      ProjectId: projectId,
      BoardId: integerField("BoardId"),
      MilestoneId: integerField("MilestoneId", { nullable: true }),
      Name: requiredText("Name"),
      Description: z.string(),
      Info: z.string(),
      StartingDate: dateField,
      DueDate: dateField,
      ClosingDate: dateField,
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      boardId: row.BoardId,
      milestoneId: row.MilestoneId,
      name: row.Name,
      description: row.Description,
      info: row.Info,
      startingDate: row.StartingDate,
      dueDate: row.DueDate,
      closingDate: row.ClosingDate,
      creationDate: row.CreationDate,
    })),
  "milestones_data.csv": z
    .object({
      ProjectId: projectId,
      MilestoneId: integerField("MilestoneId"),
      Name: requiredText("Name"),
      Info: z.string(),
      StartingDate: dateField,
      DueDate: dateField,
      ClosingDate: dateField,
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      milestoneId: row.MilestoneId,
      name: row.Name,
      info: row.Info,
      startingDate: row.StartingDate,
      dueDate: row.DueDate,
      closingDate: row.ClosingDate,
      creationDate: row.CreationDate,
    })),
  "project_users_data.csv": z
    .object({
      ProjectId: projectId,
      UserId: integerField("UserId"),
      UserName: requiredText("UserName"),
      FullName: z.string(),
      IsActive: booleanField("IsActive"),
      IsAdmin: booleanField("IsAdmin"),
      JoiningDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      userId: row.UserId,
      username: row.UserName,
      fullName: row.FullName,
      isActive: row.IsActive,
      isAdmin: row.IsAdmin,
      joiningDate: row.JoiningDate,
    })),
  "workitem_data.csv": z
    .object({
      ProjectId: projectId,
      WorkItemId: integerField("WorkItemId"),
      Title: requiredText("Title"),
      Description: z.string(),
      CreatorUserId: integerField("CreatorUserId", { nullable: true }),
      BoardId: integerField("BoardId", { nullable: true }),
      CategoryId: integerField("CategoryId", { signed: true }),
      StageId: integerField("StageId"),
      DesignElementId: integerField("DesignElementId", { nullable: true }),
      ImportanceLevelId: integerField("ImportanceLevelId"),
      EstimatedCost: numberField("EstimatedCost", { nonnegative: true }),
      FinalCost: numberField("FinalCost", { nonnegative: true }),
      DueDate: dateField,
      CreationDate: dateField,
      UpdateDate: dateField,
      CompletionDate: dateField,
      IsStory: booleanField("IsStory"),
      ParentUserStoryId: integerField("ParentUserStoryId", { nullable: true }),
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      workItemId: row.WorkItemId,
      title: row.Title,
      description: row.Description,
      creatorUserId: row.CreatorUserId,
      boardId: row.BoardId,
      categoryId: row.CategoryId,
      stageId: row.StageId,
      designElementId: row.DesignElementId,
      importanceLevelId: row.ImportanceLevelId,
      estimatedCost: row.EstimatedCost,
      finalCost: row.FinalCost,
      dueDate: row.DueDate,
      creationDate: row.CreationDate,
      updateDate: row.UpdateDate,
      completionDate: row.CompletionDate,
      isStory: row.IsStory,
      parentUserStoryId: row.ParentUserStoryId,
    })),
  "subtasks_data.csv": z
    .object({
      ProjectId: projectId,
      WorkItemId: integerField("WorkItemId"),
      SubTaskId: integerField("SubTaskId"),
      Title: requiredText("Title"),
      IsCompleted: booleanField("IsCompleted"),
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      workItemId: row.WorkItemId,
      subtaskId: row.SubTaskId,
      title: row.Title,
      isCompleted: row.IsCompleted,
      creationDate: row.CreationDate,
    })),
  "workitem_users_data.csv": z
    .object({
      ProjectId: projectId,
      WorkItemId: integerField("WorkItemId"),
      UserId: integerField("UserId"),
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      workItemId: row.WorkItemId,
      userId: row.UserId,
    })),
  "workitem_dependencies_data.csv": z
    .object({
      ProjectId: projectId,
      WorkItemId: integerField("WorkItemId"),
      DependencyTaskId: integerField("DependencyTaskId"),
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      workItemId: row.WorkItemId,
      dependencyTaskId: row.DependencyTaskId,
    })),
  "workitem_tags_data.csv": z
    .object({
      ProjectId: projectId,
      WorkItemId: integerField("WorkItemId"),
      TagId: integerField("TagId"),
      TagName: requiredText("TagName"),
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      workItemId: row.WorkItemId,
      tagId: row.TagId,
      tagName: row.TagName,
    })),
  "workitem_worklogs_data.csv": z
    .object({
      ProjectId: projectId,
      WorkItemId: integerField("WorkItemId"),
      WorkLogId: integerField("WorkLogId"),
      UserId: integerField("UserId"),
      Value: numberField("Value", { nonnegative: true }),
      ParsedValue: z.string(),
      Comment: z.string(),
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      workItemId: row.WorkItemId,
      worklogId: row.WorkLogId,
      userId: row.UserId,
      value: row.Value,
      parsedValue: row.ParsedValue,
      comment: row.Comment,
      creationDate: row.CreationDate,
    })),
  "categories_data.csv": z
    .object({
      ProjectId: projectId,
      CategoryId: integerField("CategoryId", { signed: true }),
      Name: requiredText("Name"),
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      categoryId: row.CategoryId,
      name: row.Name,
      creationDate: row.CreationDate,
    })),
  "tags_data.csv": z
    .object({
      ProjectId: projectId,
      TagId: integerField("TagId"),
      Name: requiredText("Name"),
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      tagId: row.TagId,
      name: row.Name,
      creationDate: row.CreationDate,
    })),
  "design_element_types_data.csv": z
    .object({
      ProjectId: projectId,
      ElementTypeId: integerField("ElementTypeId"),
      Name: requiredText("Name"),
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      elementTypeId: row.ElementTypeId,
      name: row.Name,
      creationDate: row.CreationDate,
    })),
  "stages_data.csv": z
    .object({
      ProjectId: projectId,
      StageId: integerField("StageId"),
      Name: requiredText("Name"),
      Status: integerField("Status", { signed: true }),
      IsUnblocker: booleanField("IsUnblocker"),
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      stageId: row.StageId,
      name: row.Name,
      status: row.Status,
      isUnblocker: row.IsUnblocker,
      creationDate: row.CreationDate,
    })),
  "importance_levels_data.csv": z
    .object({
      ProjectId: projectId,
      ImportanceLevelId: integerField("ImportanceLevelId"),
      Name: requiredText("Name"),
      CreationDate: dateField,
    })
    .transform((row) => ({
      projectId: row.ProjectId,
      importanceLevelId: row.ImportanceLevelId,
      name: row.Name,
      creationDate: row.CreationDate,
    })),
} as const;

export interface TypedRowParseSuccess<F extends ExportFileName> {
  readonly success: true;
  readonly data: ExportRowsByFile[F];
}

export interface TypedRowParseFailure {
  readonly success: false;
  readonly issues: readonly z.core.$ZodIssue[];
}

export function parseTypedRow<F extends ExportFileName>(
  fileName: F,
  raw: Readonly<Record<string, string>>,
): TypedRowParseSuccess<F> | TypedRowParseFailure {
  const result = rowSchemas[fileName].safeParse(raw);
  if (!result.success) {
    return { success: false, issues: result.error.issues };
  }
  // The registry is exhaustive and each schema's output is paired to its key.
  return { success: true, data: result.data as ExportRowsByFile[F] & ExportRow };
}
