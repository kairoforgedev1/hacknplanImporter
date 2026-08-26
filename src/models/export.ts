export const REQUIRED_EXPORT_FILES = [
  "project_data.csv",
  "boards_data.csv",
  "milestones_data.csv",
  "project_users_data.csv",
  "workitem_data.csv",
  "subtasks_data.csv",
  "workitem_users_data.csv",
  "workitem_dependencies_data.csv",
  "workitem_tags_data.csv",
  "workitem_worklogs_data.csv",
  "categories_data.csv",
  "tags_data.csv",
  "design_element_types_data.csv",
  "stages_data.csv",
  "importance_levels_data.csv",
] as const;

export type ExportFileName = (typeof REQUIRED_EXPORT_FILES)[number];

/**
 * A date exported by HacknPlan. Timezone-less values remain timezone-less:
 * `normalized` must never be interpreted as UTC unless `timezone` is explicit.
 */
export interface ExportDateValue {
  readonly raw: string;
  readonly normalized: string | null;
  readonly timezone: "empty" | "unspecified" | "explicit";
}

export interface ProjectRow {
  readonly projectId: number;
  readonly name: string;
  readonly description: string;
  readonly info: string;
  readonly costMetricId: number | null;
  readonly creationDate: ExportDateValue;
}

export interface BoardRow {
  readonly projectId: number;
  readonly boardId: number;
  readonly milestoneId: number | null;
  readonly name: string;
  readonly description: string;
  readonly info: string;
  readonly startingDate: ExportDateValue;
  readonly dueDate: ExportDateValue;
  readonly closingDate: ExportDateValue;
  readonly creationDate: ExportDateValue;
}

export interface MilestoneRow {
  readonly projectId: number;
  readonly milestoneId: number;
  readonly name: string;
  readonly info: string;
  readonly startingDate: ExportDateValue;
  readonly dueDate: ExportDateValue;
  readonly closingDate: ExportDateValue;
  readonly creationDate: ExportDateValue;
}

export interface ProjectUserRow {
  readonly projectId: number;
  readonly userId: number;
  readonly username: string;
  readonly fullName: string;
  readonly isActive: boolean;
  readonly isAdmin: boolean;
  readonly joiningDate: ExportDateValue;
}

export interface WorkItemRow {
  readonly projectId: number;
  readonly workItemId: number;
  readonly title: string;
  readonly description: string;
  readonly creatorUserId: number | null;
  readonly boardId: number | null;
  readonly categoryId: number;
  readonly stageId: number;
  readonly designElementId: number | null;
  readonly importanceLevelId: number;
  readonly estimatedCost: number;
  readonly finalCost: number;
  readonly dueDate: ExportDateValue;
  readonly creationDate: ExportDateValue;
  readonly updateDate: ExportDateValue;
  readonly completionDate: ExportDateValue;
  readonly isStory: boolean;
  readonly parentUserStoryId: number | null;
}

export interface SubtaskRow {
  readonly projectId: number;
  readonly workItemId: number;
  readonly subtaskId: number;
  readonly title: string;
  readonly isCompleted: boolean;
  readonly creationDate: ExportDateValue;
}

export interface WorkItemUserRow {
  readonly projectId: number;
  readonly workItemId: number;
  readonly userId: number;
}

export interface WorkItemDependencyRow {
  readonly projectId: number;
  readonly workItemId: number;
  readonly dependencyTaskId: number;
}

export interface WorkItemTagRow {
  readonly projectId: number;
  readonly workItemId: number;
  readonly tagId: number;
  readonly tagName: string;
}

export interface WorkItemWorklogRow {
  readonly projectId: number;
  readonly workItemId: number;
  readonly worklogId: number;
  readonly userId: number;
  readonly value: number;
  readonly parsedValue: string;
  readonly comment: string;
  readonly creationDate: ExportDateValue;
}

export interface CategoryRow {
  readonly projectId: number;
  readonly categoryId: number;
  readonly name: string;
  readonly creationDate: ExportDateValue;
}

export interface TagRow {
  readonly projectId: number;
  readonly tagId: number;
  readonly name: string;
  readonly creationDate: ExportDateValue;
}

export interface DesignElementTypeRow {
  readonly projectId: number;
  readonly elementTypeId: number;
  readonly name: string;
  readonly creationDate: ExportDateValue;
}

export interface StageRow {
  readonly projectId: number;
  readonly stageId: number;
  readonly name: string;
  readonly status: number;
  readonly isUnblocker: boolean;
  readonly creationDate: ExportDateValue;
}

export interface ImportanceLevelRow {
  readonly projectId: number;
  readonly importanceLevelId: number;
  readonly name: string;
  readonly creationDate: ExportDateValue;
}

export interface HacknPlanExport {
  readonly projects: readonly ProjectRow[];
  readonly boards: readonly BoardRow[];
  readonly milestones: readonly MilestoneRow[];
  readonly projectUsers: readonly ProjectUserRow[];
  readonly workItems: readonly WorkItemRow[];
  readonly subtasks: readonly SubtaskRow[];
  readonly workItemUsers: readonly WorkItemUserRow[];
  readonly workItemDependencies: readonly WorkItemDependencyRow[];
  readonly workItemTags: readonly WorkItemTagRow[];
  readonly workItemWorklogs: readonly WorkItemWorklogRow[];
  readonly categories: readonly CategoryRow[];
  readonly tags: readonly TagRow[];
  readonly designElementTypes: readonly DesignElementTypeRow[];
  readonly stages: readonly StageRow[];
  readonly importanceLevels: readonly ImportanceLevelRow[];
}

export interface ExportRowsByFile {
  readonly "project_data.csv": ProjectRow;
  readonly "boards_data.csv": BoardRow;
  readonly "milestones_data.csv": MilestoneRow;
  readonly "project_users_data.csv": ProjectUserRow;
  readonly "workitem_data.csv": WorkItemRow;
  readonly "subtasks_data.csv": SubtaskRow;
  readonly "workitem_users_data.csv": WorkItemUserRow;
  readonly "workitem_dependencies_data.csv": WorkItemDependencyRow;
  readonly "workitem_tags_data.csv": WorkItemTagRow;
  readonly "workitem_worklogs_data.csv": WorkItemWorklogRow;
  readonly "categories_data.csv": CategoryRow;
  readonly "tags_data.csv": TagRow;
  readonly "design_element_types_data.csv": DesignElementTypeRow;
  readonly "stages_data.csv": StageRow;
  readonly "importance_levels_data.csv": ImportanceLevelRow;
}

export type ExportRow = ExportRowsByFile[ExportFileName];

export function createEmptyExport(): HacknPlanExport {
  return {
    projects: [],
    boards: [],
    milestones: [],
    projectUsers: [],
    workItems: [],
    subtasks: [],
    workItemUsers: [],
    workItemDependencies: [],
    workItemTags: [],
    workItemWorklogs: [],
    categories: [],
    tags: [],
    designElementTypes: [],
    stages: [],
    importanceLevels: [],
  };
}
