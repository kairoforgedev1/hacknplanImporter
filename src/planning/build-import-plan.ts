import type { LoadedExport } from "../archive/load-export.js";
import type {
  ExportDateValue,
  HacknPlanExport,
  ProjectRow,
} from "../models/export.js";
import type { PreflightResult } from "../models/preflight.js";
import {
  mapMasterData,
  type DestinationMasterData,
  type MasterDataMappingResult,
} from "../mapping/name-mapping.js";
import { validateExport } from "../validation/validate-export.js";
import {
  scanAttachmentPlaceholders,
  type AttachmentPlaceholderReport,
} from "./placeholders.js";
import { resolveImportDate } from "./source-dates.js";

export type PlannedTarget =
  | { readonly mode: "unspecified" }
  | { readonly mode: "create"; readonly projectName?: string }
  | {
      readonly mode: "existing";
      readonly projectId: number;
      readonly workItemCount?: number;
      readonly allowNonemptyTarget?: boolean;
      /** True only after live destination IDs exactly match this archive's persisted mappings. */
      readonly resumeFromState?: boolean;
    };

export interface UserResolutionInput {
  readonly destinationUserId?: number | null;
  readonly resolvedEmail?: string | null;
}

export interface BuildImportPlanOptions {
  readonly zipHash?: string;
  readonly preflight?: PreflightResult;
  readonly target?: PlannedTarget;
  readonly destinationMasterData?: DestinationMasterData;
  readonly userResolutions?: Readonly<Record<string, UserResolutionInput>>;
  readonly sourceTimezone?: string;
}

export interface PlanMessage {
  readonly code: string;
  readonly message: string;
  readonly sourceId?: number | string;
}

export interface PlannedImportDataset {
  readonly zipHash: string;
  readonly sourceFeatureCounts?: {
    readonly worklogs: number;
    readonly designElementTypes: number;
  };
  readonly sourceProject: {
    readonly id: number;
    readonly name: string;
    readonly description: string;
    readonly info: string;
    readonly costMetricId?: number;
    readonly creationDate?: string;
  };
  readonly milestones: readonly {
    readonly id: number;
    readonly name: string;
    readonly info: string;
    readonly startingDate?: string | null;
    readonly dueDate?: string | null;
    /** Raw source metadata; this is not treated as an importable timestamp. */
    readonly closingDate?: string | null;
    /** Raw source metadata; this is not treated as an importable timestamp. */
    readonly creationDate?: string;
  }[];
  readonly boards: readonly {
    readonly id: number;
    readonly milestoneId: number | null;
    readonly name: string;
    readonly description: string;
    readonly info: string;
    readonly startingDate?: string | null;
    readonly dueDate?: string | null;
    /** Raw source metadata; this is not treated as an importable timestamp. */
    readonly closingDate?: string | null;
    /** Raw source metadata; this is not treated as an importable timestamp. */
    readonly creationDate?: string;
  }[];
  readonly users: readonly {
    readonly id: number;
    readonly username: string;
    readonly fullName: string;
    readonly isActive: boolean;
    readonly isAdmin: boolean;
    /** Raw source metadata; this is not treated as an importable timestamp. */
    readonly joiningDate?: string;
    readonly resolvedEmail?: string | null;
    readonly destinationUserId?: number | null;
  }[];
  readonly categories: readonly { readonly id: number; readonly name: string }[];
  readonly stages: readonly {
    readonly id: number;
    readonly name: string;
    readonly status?: number;
    readonly isUnblocker?: boolean;
  }[];
  readonly importanceLevels: readonly { readonly id: number; readonly name: string }[];
  readonly workItems: readonly {
    readonly id: number;
    readonly title: string;
    readonly description: string;
    readonly creatorUserId: number | null;
    readonly boardId: number | null;
    readonly categoryId: number;
    readonly stageId: number;
    readonly designElementId?: number | null;
    readonly importanceLevelId: number;
    readonly estimatedCost: number;
    readonly finalCost: number;
    readonly dueDate?: string | null;
    readonly isStory: boolean;
    readonly parentUserStoryId: number | null;
    readonly creationDate?: string;
    readonly updateDate?: string | null;
    readonly completionDate?: string | null;
  }[];
  readonly assignments: readonly { readonly workItemId: number; readonly userId: number }[];
  readonly subtasks: readonly {
    readonly id: number;
    readonly workItemId: number;
    readonly title: string;
    readonly isCompleted: boolean;
    /** Raw source metadata; this is not treated as an importable timestamp. */
    readonly creationDate?: string;
  }[];
  readonly tags: readonly { readonly id: number; readonly name: string }[];
  readonly workItemTags: readonly { readonly workItemId: number; readonly tagId: number }[];
  readonly dependencies: readonly {
    readonly workItemId: number;
    readonly dependencyWorkItemId: number;
  }[];
  readonly attachmentPlaceholders: readonly {
    readonly workItemId: number;
    readonly tokens: readonly string[];
  }[];
}

export interface ImportPlan {
  readonly schemaVersion: 1;
  readonly zipHash: string;
  readonly sourceProject: ProjectRow;
  readonly targetProject: PlannedTarget;
  readonly readyForExecution: boolean;
  readonly willCreate: {
    readonly project: number;
    readonly milestones: number;
    readonly boards: number;
    readonly workItems: number;
    readonly subtasks: number;
    readonly dependencies: number;
    readonly tags: number;
  };
  readonly mappings: {
    readonly masterData: MasterDataMappingResult | null;
    readonly project: Readonly<Record<string, number>>;
    readonly milestones: Readonly<Record<string, number>>;
    readonly boards: Readonly<Record<string, number>>;
    readonly users: Readonly<Record<string, number>>;
    readonly workItems: Readonly<Record<string, number>>;
  };
  readonly users: readonly {
    readonly sourceUserId: number;
    readonly sourceUsername: string;
    readonly sourceFullName: string;
    readonly resolvedEmail: string | null;
    readonly destinationUserId: number | null;
    readonly status: "mapped" | "unresolved";
  }[];
  readonly unresolvedAssignments: readonly {
    readonly sourceWorkItemId: number;
    readonly sourceWorkItemTitle: string;
    readonly sourceUserId: number;
    readonly username: string | null;
    readonly reason: string;
  }[];
  readonly attachmentPlaceholders: AttachmentPlaceholderReport;
  readonly unsupportedFields: readonly string[];
  readonly phases: readonly { readonly phase: number; readonly name: string; readonly items: number }[];
  readonly warnings: readonly PlanMessage[];
  readonly errors: readonly PlanMessage[];
  readonly dataset: PlannedImportDataset;
}

function hasLoadedShape(source: HacknPlanExport | LoadedExport): source is LoadedExport {
  return "model" in source && "zipHash" in source && "preflight" in source;
}

function compareById(left: { readonly id: number }, right: { readonly id: number }): number {
  return left.id - right.id;
}

function dateForDataset(
  date: ExportDateValue,
  label: string,
  sourceId: number,
  sourceTimezone: string | undefined,
  errors: PlanMessage[],
): string | null {
  const resolved = resolveImportDate(date, sourceTimezone);
  if (resolved.error !== null) {
    errors.push({ code: "SOURCE_DATE_REQUIRES_TIMEZONE", message: `${label}: ${resolved.error}`, sourceId });
  }
  return resolved.value;
}

function historicalDate(date: ExportDateValue): string | undefined {
  return date.raw.trim() === "" ? undefined : date.raw;
}

function makeDataset(
  model: HacknPlanExport,
  project: ProjectRow,
  zipHash: string,
  options: BuildImportPlanOptions,
  placeholders: AttachmentPlaceholderReport,
  errors: PlanMessage[],
): PlannedImportDataset {
  const users = [...model.projectUsers]
    .sort((left, right) => left.userId - right.userId)
    .map((user) => {
      const resolution = options.userResolutions?.[String(user.userId)];
      const joiningDate = historicalDate(user.joiningDate);
      return {
        id: user.userId,
        username: user.username,
        fullName: user.fullName,
        isActive: user.isActive,
        isAdmin: user.isAdmin,
        ...(joiningDate === undefined ? {} : { joiningDate }),
        ...(resolution?.resolvedEmail === undefined
          ? {}
          : { resolvedEmail: resolution.resolvedEmail }),
        ...(resolution?.destinationUserId === undefined
          ? {}
          : { destinationUserId: resolution.destinationUserId }),
      };
    });

  const projectCreationDate = historicalDate(project.creationDate);
  const effectiveProjectName =
    options.target?.mode === "create" && options.target.projectName !== undefined
      ? options.target.projectName
      : project.name;

  return {
    zipHash,
    sourceFeatureCounts: {
      worklogs: model.workItemWorklogs.length,
      designElementTypes: model.designElementTypes.length,
    },
    sourceProject: {
      id: project.projectId,
      // The normalized dataset describes what created-project verification must
      // expect. An explicit destination-name override therefore belongs here,
      // while ImportPlan.sourceProject continues to retain the shaped source row.
      name: effectiveProjectName,
      description: project.description,
      info: project.info,
      ...(project.costMetricId === null ? {} : { costMetricId: project.costMetricId }),
      ...(projectCreationDate === undefined ? {} : { creationDate: projectCreationDate }),
    },
    milestones: [...model.milestones]
      .sort((left, right) => left.milestoneId - right.milestoneId)
      .map((milestone) => {
        const creationDate = historicalDate(milestone.creationDate);
        return {
          id: milestone.milestoneId,
          name: milestone.name,
          info: milestone.info,
          startingDate: dateForDataset(
            milestone.startingDate,
            `Milestone ${milestone.milestoneId} StartingDate`,
            milestone.milestoneId,
            options.sourceTimezone,
            errors,
          ),
          dueDate: dateForDataset(
            milestone.dueDate,
            `Milestone ${milestone.milestoneId} DueDate`,
            milestone.milestoneId,
            options.sourceTimezone,
            errors,
          ),
          closingDate: historicalDate(milestone.closingDate) ?? null,
          ...(creationDate === undefined ? {} : { creationDate }),
        };
      }),
    boards: [...model.boards]
      .sort((left, right) => left.boardId - right.boardId)
      .map((board) => {
        const creationDate = historicalDate(board.creationDate);
        return {
          id: board.boardId,
          milestoneId: board.milestoneId,
          name: board.name,
          description: board.description,
          info: board.info,
          startingDate: dateForDataset(
            board.startingDate,
            `Board ${board.boardId} StartingDate`,
            board.boardId,
            options.sourceTimezone,
            errors,
          ),
          dueDate: dateForDataset(
            board.dueDate,
            `Board ${board.boardId} DueDate`,
            board.boardId,
            options.sourceTimezone,
            errors,
          ),
          closingDate: historicalDate(board.closingDate) ?? null,
          ...(creationDate === undefined ? {} : { creationDate }),
        };
      }),
    users,
    categories: model.categories
      .map((category) => ({ id: category.categoryId, name: category.name }))
      .sort(compareById),
    stages: model.stages
      .map((stage) => ({
        id: stage.stageId,
        name: stage.name,
        status: stage.status,
        isUnblocker: stage.isUnblocker,
      }))
      .sort(compareById),
    importanceLevels: model.importanceLevels
      .map((importance) => ({ id: importance.importanceLevelId, name: importance.name }))
      .sort(compareById),
    workItems: [...model.workItems]
      .sort((left, right) => left.workItemId - right.workItemId)
      .map((workItem) => {
        const creationDate = historicalDate(workItem.creationDate);
        return {
          id: workItem.workItemId,
          title: workItem.title,
          description: workItem.description,
          creatorUserId: workItem.creatorUserId,
          boardId: workItem.boardId,
          categoryId: workItem.categoryId,
          stageId: workItem.stageId,
          designElementId: workItem.designElementId,
          importanceLevelId: workItem.importanceLevelId,
          estimatedCost: workItem.estimatedCost,
          finalCost: workItem.finalCost,
          dueDate: dateForDataset(
            workItem.dueDate,
            `Work item ${workItem.workItemId} DueDate`,
            workItem.workItemId,
            options.sourceTimezone,
            errors,
          ),
          isStory: workItem.isStory,
          parentUserStoryId: workItem.parentUserStoryId,
          ...(creationDate === undefined ? {} : { creationDate }),
          updateDate: historicalDate(workItem.updateDate) ?? null,
          completionDate: historicalDate(workItem.completionDate) ?? null,
        };
      }),
    assignments: model.workItemUsers
      .map((assignment) => ({ workItemId: assignment.workItemId, userId: assignment.userId }))
      .sort(
        (left, right) => left.workItemId - right.workItemId || left.userId - right.userId,
      ),
    subtasks: model.subtasks
      .map((subtask) => {
        const creationDate = historicalDate(subtask.creationDate);
        return {
          id: subtask.subtaskId,
          workItemId: subtask.workItemId,
          title: subtask.title,
          isCompleted: subtask.isCompleted,
          ...(creationDate === undefined ? {} : { creationDate }),
        };
      })
      .sort((left, right) => left.workItemId - right.workItemId || left.id - right.id),
    tags: model.tags.map((tag) => ({ id: tag.tagId, name: tag.name })).sort(compareById),
    workItemTags: model.workItemTags
      .map((relation) => ({ workItemId: relation.workItemId, tagId: relation.tagId }))
      .sort((left, right) => left.workItemId - right.workItemId || left.tagId - right.tagId),
    dependencies: model.workItemDependencies
      .map((dependency) => ({
        workItemId: dependency.workItemId,
        dependencyWorkItemId: dependency.dependencyTaskId,
      }))
      .sort(
        (left, right) =>
          left.workItemId - right.workItemId ||
          left.dependencyWorkItemId - right.dependencyWorkItemId,
      ),
    attachmentPlaceholders: placeholders.workItems.map((item) => ({
      workItemId: item.sourceWorkItemId,
      tokens: item.occurrences.map((occurrence) => occurrence.token),
    })),
  };
}

function userPlan(
  model: HacknPlanExport,
  resolutions: Readonly<Record<string, UserResolutionInput>> | undefined,
) {
  return [...model.projectUsers]
    .sort((left, right) => left.userId - right.userId)
    .map((user) => {
      const resolution = resolutions?.[String(user.userId)];
      const destinationUserId = resolution?.destinationUserId ?? null;
      return {
        sourceUserId: user.userId,
        sourceUsername: user.username,
        sourceFullName: user.fullName,
        resolvedEmail: resolution?.resolvedEmail ?? null,
        destinationUserId,
        status: destinationUserId === null ? ("unresolved" as const) : ("mapped" as const),
      };
    });
}

export function buildImportPlan(
  source: LoadedExport,
  options?: BuildImportPlanOptions,
): ImportPlan;
export function buildImportPlan(
  source: HacknPlanExport,
  options: BuildImportPlanOptions & { readonly zipHash: string },
): ImportPlan;
export function buildImportPlan(
  source: HacknPlanExport | LoadedExport,
  options: BuildImportPlanOptions = {},
): ImportPlan {
  const model = hasLoadedShape(source) ? source.model : source;
  const zipHash = hasLoadedShape(source) ? source.zipHash : options.zipHash;
  if (zipHash === undefined || !/^[a-fA-F0-9]{64}$/.test(zipHash)) {
    throw new TypeError("buildImportPlan requires a 64-character hexadecimal ZIP hash");
  }
  const preflight = options.preflight ?? (hasLoadedShape(source) ? source.preflight : validateExport(model));
  const project = model.projects[0];
  if (project === undefined) {
    throw new TypeError("Cannot build an import plan without a parsed source project");
  }

  const target = options.target ?? ({ mode: "unspecified" } as const);
  const warnings: PlanMessage[] = preflight.warnings.map((issue) => ({
    code: issue.code,
    message: issue.message,
  }));
  const errors: PlanMessage[] = preflight.errors.map((issue) => ({
    code: issue.code,
    message: issue.message,
  }));
  if (target.mode === "unspecified") {
    errors.push({
      code: "TARGET_NOT_SELECTED",
      message: "Execution requires either create-project mode or an existing target project ID",
    });
  } else if (target.mode === "existing" && target.projectId === project.projectId) {
    errors.push({
      code: "SOURCE_PROJECT_TARGET_REJECTED",
      message: `Target project ${target.projectId} is the source project; the importer will never modify its source project`,
      sourceId: target.projectId,
    });
  } else if (target.mode === "create" && target.projectName?.trim() === "") {
    errors.push({ code: "TARGET_PROJECT_NAME_EMPTY", message: "Target project name cannot be empty" });
  } else if (
    target.mode === "existing" &&
    (target.workItemCount ?? 0) > 0 &&
    target.allowNonemptyTarget !== true &&
    target.resumeFromState !== true
  ) {
    errors.push({
      code: "NONEMPTY_TARGET_REJECTED",
      message: `Target project contains ${target.workItemCount ?? 0} work items; explicit nonempty-target approval is required`,
      sourceId: target.projectId,
    });
  }

  const masterData =
    options.destinationMasterData === undefined
      ? null
      : mapMasterData(model, options.destinationMasterData);
  if (masterData === null) {
    const message =
      target.mode === "create"
        ? "Destination categories, stages, and importance levels will be inspected after the target project is created and before any work items are written"
        : "Destination categories, stages, and importance levels must be inspected before execution";
    if (target.mode === "existing") {
      errors.push({ code: "MASTER_DATA_NOT_RESOLVED", message });
    } else {
      warnings.push({ code: "MASTER_DATA_RESOLUTION_DEFERRED", message });
    }
  } else {
    for (const [kind, mapping, available] of [
      ["category", masterData.categories, options.destinationMasterData?.categories ?? []],
      ["stage", masterData.stages, options.destinationMasterData?.stages ?? []],
      [
        "importance level",
        masterData.importanceLevels,
        options.destinationMasterData?.importanceLevels ?? [],
      ],
    ] as const) {
      const availableNames = [...available]
        .sort((left, right) => left.name.localeCompare(right.name, "en-US"))
        .map((destination) => JSON.stringify(destination.name))
        .join(", ");
      for (const unresolved of mapping.unresolved) {
        errors.push({
          code: "MASTER_DATA_MAPPING_UNRESOLVED",
          message: `Cannot map source ${kind} ${JSON.stringify(unresolved.sourceName)} by exact normalized name (${unresolved.reason}); available destination names: ${availableNames === "" ? "(none)" : availableNames}`,
          sourceId: unresolved.sourceId,
        });
      }
    }
  }

  const placeholders = scanAttachmentPlaceholders(model.workItems);
  if (placeholders.referenceCount > 0) {
    warnings.push({
      code: "ATTACHMENT_PLACEHOLDERS_PRESENT",
      message: `${placeholders.workItemCount} work items contain ${placeholders.referenceCount} attachment-style placeholder references; descriptions will be preserved exactly`,
    });
  }
  if (model.workItemWorklogs.length > 0) {
    warnings.push({
      code: "WORKLOG_IMPORT_UNSUPPORTED",
      message: `${model.workItemWorklogs.length} exported work logs require API capabilities outside the core import plan`,
    });
  }
  if (model.designElementTypes.length > 0) {
    warnings.push({
      code: "DESIGN_MODEL_IMPORT_UNSUPPORTED",
      message: `${model.designElementTypes.length} design element types are not included in the core import plan`,
    });
  }
  const designLinkedWorkItems = model.workItems.filter(
    (item) => item.designElementId !== null,
  ).length;
  if (designLinkedWorkItems > 0) {
    warnings.push({
      code: "DESIGN_ELEMENT_LINKS_UNSUPPORTED",
      message: `${designLinkedWorkItems} work items reference design elements that are not present in the supported CSV/API import model`,
    });
  }

  const dataset = makeDataset(model, project, zipHash.toLowerCase(), options, placeholders, errors);
  const users = userPlan(model, options.userResolutions);
  const userById = new Map(users.map((user) => [user.sourceUserId, user]));
  const workItemById = new Map(model.workItems.map((item) => [item.workItemId, item]));
  const unresolvedAssignments = dataset.assignments
    .filter(
      (assignment) =>
        (userById.get(assignment.userId)?.destinationUserId ?? null) === null,
    )
    .map((assignment) => {
      const user = userById.get(assignment.userId);
      const workItem = workItemById.get(assignment.workItemId);
      return {
        sourceWorkItemId: assignment.workItemId,
        sourceWorkItemTitle: workItem?.title ?? "",
        sourceUserId: assignment.userId,
        username: user?.sourceUsername ?? null,
        reason: "No confident destination-user mapping is available",
      };
    });

  return {
    schemaVersion: 1,
    zipHash: zipHash.toLowerCase(),
    sourceProject: project,
    targetProject:
      target.mode === "create" && target.projectName === undefined
        ? { mode: "create", projectName: project.name }
        : target,
    readyForExecution: errors.length === 0,
    willCreate: {
      project: target.mode === "create" ? 1 : 0,
      milestones: model.milestones.length,
      boards: model.boards.length,
      workItems: model.workItems.length,
      subtasks: model.subtasks.length,
      dependencies: model.workItemDependencies.length,
      tags: model.tags.length,
    },
    mappings: {
      masterData,
      project: {},
      milestones: {},
      boards: {},
      users: Object.fromEntries(
        users
          .filter((user) => user.destinationUserId !== null)
          .map((user) => [String(user.sourceUserId), user.destinationUserId as number]),
      ),
      workItems: {},
    },
    users,
    unresolvedAssignments,
    attachmentPlaceholders: placeholders,
    unsupportedFields: [
      "source IDs and immutable creation/update/completion timestamps",
      "historical creator identity",
      "source owner/module configuration (safe destination defaults are used)",
      "historical final/logged cost (the create API exposes estimated cost only)",
      "exact board card ordering",
      ...(model.subtasks.length === 0
        ? []
        : ["exact subtask ordering (the export contains no ordering field)"]),
      ...(model.workItemWorklogs.length === 0 ? [] : ["work logs through the core importer"]),
      ...(model.designElementTypes.length === 0 ? [] : ["design model"]),
      ...(designLinkedWorkItems === 0
        ? []
        : ["work-item design element relationships"]),
      ...(placeholders.referenceCount === 0
        ? []
        : ["attachment placeholder relinking without verified live attachment recovery"]),
    ],
    phases: [
      { phase: 0, name: "Parse and validate export", items: 1 },
      { phase: 1, name: "Authenticate and inspect source", items: 1 },
      { phase: 2, name: "Determine target project", items: 1 },
      { phase: 3, name: "Resolve target master data", items: model.categories.length + model.stages.length + model.importanceLevels.length },
      { phase: 4, name: "Resolve project users", items: model.projectUsers.length },
      { phase: 5, name: "Create milestone mappings", items: model.milestones.length },
      { phase: 6, name: "Create or reuse board mappings", items: model.boards.length },
      { phase: 7, name: "Create work items", items: model.workItems.length },
      { phase: 8, name: "Apply work-item stages", items: model.workItems.length },
      { phase: 9, name: "Restore assignments", items: model.workItemUsers.length },
      { phase: 10, name: "Restore supported relationships", items: model.subtasks.length + model.workItemTags.length + model.workItemDependencies.length },
      { phase: 11, name: "Optional attachment recovery", items: placeholders.workItemCount },
      { phase: 12, name: "Verify destination", items: model.workItems.length },
      { phase: 13, name: "Write reports", items: 1 },
    ],
    warnings,
    errors,
    dataset,
  };
}
