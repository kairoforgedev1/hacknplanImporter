import { z } from "zod";

import type { HacknPlanExport } from "../models/export.js";
import type { PreflightResult } from "../models/preflight.js";
import { validateExport } from "../validation/validate-export.js";

const safePositiveInteger = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger, "must be a safe integer");
const safeNonzeroInteger = z
  .number()
  .int()
  .refine(Number.isSafeInteger, "must be a safe integer")
  .refine((value) => value !== 0, "cannot be zero");
const editableText = z.string().max(1_000_000);
const editableName = editableText.refine((value) => value.trim() !== "", "cannot be empty");

const projectEditSchema = z
  .object({
    name: editableName,
    description: editableText,
    info: editableText,
  })
  .strict();

const boardEditSchema = z
  .object({
    id: safePositiveInteger,
    included: z.boolean(),
    name: editableName,
    description: editableText,
    info: editableText,
    milestoneId: safePositiveInteger.nullable(),
  })
  .strict();

const workItemEditSchema = z
  .object({
    id: safePositiveInteger,
    included: z.boolean(),
    title: editableName,
    description: editableText,
    boardId: safePositiveInteger.nullable(),
    stageId: safePositiveInteger,
    categoryId: safeNonzeroInteger,
    importanceLevelId: safePositiveInteger,
    estimatedCost: z.number().nonnegative().finite(),
  })
  .strict();

const editManifestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    zipHash: z.string().regex(/^[a-fA-F0-9]{64}$/u),
    sourceProjectId: safePositiveInteger,
    boards: z.array(boardEditSchema).max(100_000),
    workItems: z.array(workItemEditSchema).max(1_000_000),
  })
  .strict();

const editManifestV2Schema = z
  .object({
    schemaVersion: z.literal(2),
    zipHash: z.string().regex(/^[a-fA-F0-9]{64}$/u),
    sourceProjectId: safePositiveInteger,
    project: projectEditSchema,
    boards: z.array(boardEditSchema).max(100_000),
    workItems: z.array(workItemEditSchema).max(1_000_000),
  })
  .strict();

const supportedEditManifestSchema = z.discriminatedUnion("schemaVersion", [
  editManifestV1Schema,
  editManifestV2Schema,
]);

export interface EditManifestProject {
  readonly name: string;
  readonly description: string;
  readonly info: string;
}

export interface EditManifestBoard {
  /** Immutable source board ID. */
  readonly id: number;
  readonly included: boolean;
  readonly name: string;
  readonly description: string;
  readonly info: string;
  readonly milestoneId: number | null;
}

export interface EditManifestWorkItem {
  /** Immutable source work-item ID. */
  readonly id: number;
  readonly included: boolean;
  readonly title: string;
  readonly description: string;
  readonly boardId: number | null;
  readonly stageId: number;
  readonly categoryId: number;
  readonly importanceLevelId: number;
  readonly estimatedCost: number;
}

export interface EditManifestV1 {
  readonly schemaVersion: 1;
  /** SHA-256 of the complete source ZIP. */
  readonly zipHash: string;
  readonly sourceProjectId: number;
  readonly boards: readonly EditManifestBoard[];
  readonly workItems: readonly EditManifestWorkItem[];
}

export interface EditManifestV2 {
  readonly schemaVersion: 2;
  /** SHA-256 of the complete source ZIP. */
  readonly zipHash: string;
  readonly sourceProjectId: number;
  readonly project: EditManifestProject;
  readonly boards: readonly EditManifestBoard[];
  readonly workItems: readonly EditManifestWorkItem[];
}

/** Accepted manifest inputs. Newly generated and applied manifests are canonical schema v2. */
export type EditManifest = EditManifestV1 | EditManifestV2;

export type EditManifestErrorCode =
  | "INVALID_MANIFEST"
  | "ZIP_HASH_MISMATCH"
  | "SOURCE_PROJECT_MISMATCH"
  | "UNKNOWN_SOURCE_ID"
  | "DUPLICATE_SOURCE_ID"
  | "MISSING_SOURCE_ID"
  | "UNKNOWN_RELATIONSHIP_ID"
  | "EXCLUDED_BOARD_REFERENCE"
  | "EXCLUDED_PARENT_REFERENCE"
  | "TRANSFORMED_EXPORT_INVALID";

export class EditManifestError extends Error {
  readonly code: EditManifestErrorCode;
  readonly details: readonly string[];

  constructor(code: EditManifestErrorCode, message: string, details: readonly string[] = []) {
    super(message);
    this.name = "EditManifestError";
    this.code = code;
    this.details = details;
  }
}

export interface EditManifestCountChange {
  readonly source: number;
  readonly retained: number;
  readonly removed: number;
}

export interface AppliedEditSummary {
  readonly counts: {
    readonly boards: EditManifestCountChange;
    readonly workItems: EditManifestCountChange;
    readonly assignments: EditManifestCountChange;
    readonly subtasks: EditManifestCountChange;
    readonly dependencies: EditManifestCountChange;
    readonly workItemTags: EditManifestCountChange;
    readonly worklogs: EditManifestCountChange;
  };
  readonly editedProject: boolean;
  readonly editedBoards: number;
  readonly editedWorkItems: number;
  readonly warnings: readonly {
    readonly code: string;
    readonly message: string;
    readonly count: number;
  }[];
}

export interface AppliedEditManifest {
  readonly manifest: EditManifestV2;
  readonly model: HacknPlanExport;
  readonly preflight: PreflightResult;
  readonly summary: AppliedEditSummary;
}

export interface EditableExportSource {
  readonly model: HacknPlanExport;
  readonly zipHash: string;
}

function sourceProject(model: HacknPlanExport): HacknPlanExport["projects"][number] {
  const project = model.projects[0];
  if (model.projects.length !== 1 || project === undefined) {
    throw new EditManifestError(
      "SOURCE_PROJECT_MISMATCH",
      `Editable exports require exactly one source project; found ${String(model.projects.length)}`,
    );
  }
  return project;
}

export function createEditManifest(source: EditableExportSource): EditManifestV2 {
  const project = sourceProject(source.model);
  return {
    schemaVersion: 2,
    zipHash: source.zipHash.toLowerCase(),
    sourceProjectId: project.projectId,
    project: {
      name: project.name,
      description: project.description,
      info: project.info,
    },
    boards: source.model.boards.map((board) => ({
      id: board.boardId,
      included: true,
      name: board.name,
      description: board.description,
      info: board.info,
      milestoneId: board.milestoneId,
    })),
    workItems: source.model.workItems.map((workItem) => ({
      id: workItem.workItemId,
      included: true,
      title: workItem.title,
      description: workItem.description,
      boardId: workItem.boardId,
      stageId: workItem.stageId,
      categoryId: workItem.categoryId,
      importanceLevelId: workItem.importanceLevelId,
      estimatedCost: workItem.estimatedCost,
    })),
  };
}

function parseManifest(value: unknown): EditManifest {
  const parsed = supportedEditManifestSchema.safeParse(value);
  if (!parsed.success) {
    throw new EditManifestError(
      "INVALID_MANIFEST",
      "Edit manifest does not match supported schema versions 1 or 2",
      parsed.error.issues.map(
        (issue) => `${issue.path.map(String).join(".") || "manifest"}: ${issue.message}`,
      ),
    );
  }
  return {
    ...parsed.data,
    zipHash: parsed.data.zipHash.toLowerCase(),
  };
}

function canonicalManifest(
  manifest: EditManifest,
  project: HacknPlanExport["projects"][number],
): EditManifestV2 {
  if (manifest.schemaVersion === 2) return manifest;
  return {
    ...manifest,
    schemaVersion: 2,
    project: {
      name: project.name,
      description: project.description,
      info: project.info,
    },
  };
}

function exactEditsById<T extends { readonly id: number }>(
  edits: readonly T[],
  sourceIds: ReadonlySet<number>,
  kind: string,
): ReadonlyMap<number, T> {
  const byId = new Map<number, T>();
  for (const edit of edits) {
    if (!sourceIds.has(edit.id)) {
      throw new EditManifestError(
        "UNKNOWN_SOURCE_ID",
        `Edit manifest references unknown source ${kind} ID ${String(edit.id)}`,
      );
    }
    if (byId.has(edit.id)) {
      throw new EditManifestError(
        "DUPLICATE_SOURCE_ID",
        `Edit manifest repeats source ${kind} ID ${String(edit.id)}`,
      );
    }
    byId.set(edit.id, edit);
  }
  const missing = [...sourceIds].filter((id) => !byId.has(id)).sort((left, right) => left - right);
  if (missing.length > 0) {
    throw new EditManifestError(
      "MISSING_SOURCE_ID",
      `Edit manifest is missing ${String(missing.length)} source ${kind} row(s)`,
      missing.map(String),
    );
  }
  return byId;
}

function assertReference(
  ids: ReadonlySet<number>,
  id: number,
  relationship: string,
  ownerId: number,
): void {
  if (!ids.has(id)) {
    throw new EditManifestError(
      "UNKNOWN_RELATIONSHIP_ID",
      `Source work item ${String(ownerId)} references unknown ${relationship} ID ${String(id)}`,
    );
  }
}

function countChange(source: number, retained: number): EditManifestCountChange {
  return { source, retained, removed: source - retained };
}

function changedBoard(
  source: HacknPlanExport["boards"][number],
  edit: EditManifestBoard,
): boolean {
  return (
    !edit.included ||
    edit.name !== source.name ||
    edit.description !== source.description ||
    edit.info !== source.info ||
    edit.milestoneId !== source.milestoneId
  );
}

function changedWorkItem(
  source: HacknPlanExport["workItems"][number],
  edit: EditManifestWorkItem,
): boolean {
  return (
    !edit.included ||
    edit.title !== source.title ||
    edit.description !== source.description ||
    edit.boardId !== source.boardId ||
    edit.stageId !== source.stageId ||
    edit.categoryId !== source.categoryId ||
    edit.importanceLevelId !== source.importanceLevelId ||
    edit.estimatedCost !== source.estimatedCost
  );
}

export function applyEditManifest(
  source: EditableExportSource,
  value: unknown,
): AppliedEditManifest {
  const parsedManifest = parseManifest(value);
  const expectedHash = source.zipHash.toLowerCase();
  if (parsedManifest.zipHash !== expectedHash) {
    throw new EditManifestError(
      "ZIP_HASH_MISMATCH",
      `Edit manifest ZIP hash ${parsedManifest.zipHash} does not match source ZIP hash ${expectedHash}`,
    );
  }
  const sourceProjectRow = sourceProject(source.model);
  const expectedProjectId = sourceProjectRow.projectId;
  if (parsedManifest.sourceProjectId !== expectedProjectId) {
    throw new EditManifestError(
      "SOURCE_PROJECT_MISMATCH",
      `Edit manifest source project ${String(parsedManifest.sourceProjectId)} does not match export project ${String(expectedProjectId)}`,
    );
  }
  const manifest = canonicalManifest(parsedManifest, sourceProjectRow);

  const sourceBoardIds = new Set(source.model.boards.map((board) => board.boardId));
  const sourceWorkItemIds = new Set(source.model.workItems.map((item) => item.workItemId));
  const boardEdits = exactEditsById(manifest.boards, sourceBoardIds, "board");
  const workItemEdits = exactEditsById(manifest.workItems, sourceWorkItemIds, "work item");
  const milestoneIds = new Set(source.model.milestones.map((item) => item.milestoneId));
  const categoryIds = new Set(source.model.categories.map((item) => item.categoryId));
  const stageIds = new Set(source.model.stages.map((item) => item.stageId));
  const importanceIds = new Set(
    source.model.importanceLevels.map((item) => item.importanceLevelId),
  );

  for (const edit of manifest.boards) {
    if (edit.milestoneId !== null && !milestoneIds.has(edit.milestoneId)) {
      throw new EditManifestError(
        "UNKNOWN_RELATIONSHIP_ID",
        `Source board ${String(edit.id)} references unknown milestone ID ${String(edit.milestoneId)}`,
      );
    }
  }

  const includedBoardIds = new Set(
    manifest.boards.filter((board) => board.included).map((board) => board.id),
  );
  const includedWorkItemIds = new Set(
    manifest.workItems.filter((workItem) => workItem.included).map((workItem) => workItem.id),
  );
  for (const edit of manifest.workItems) {
    if (edit.boardId !== null) {
      assertReference(sourceBoardIds, edit.boardId, "board", edit.id);
    }
    assertReference(categoryIds, edit.categoryId, "category", edit.id);
    assertReference(stageIds, edit.stageId, "stage", edit.id);
    assertReference(importanceIds, edit.importanceLevelId, "importance level", edit.id);
    if (edit.included && edit.boardId !== null && !includedBoardIds.has(edit.boardId)) {
      throw new EditManifestError(
        "EXCLUDED_BOARD_REFERENCE",
        `Retained work item ${String(edit.id)} references excluded board ${String(edit.boardId)}`,
      );
    }
  }
  for (const sourceWorkItem of source.model.workItems) {
    if (
      includedWorkItemIds.has(sourceWorkItem.workItemId) &&
      sourceWorkItem.parentUserStoryId !== null &&
      !includedWorkItemIds.has(sourceWorkItem.parentUserStoryId)
    ) {
      throw new EditManifestError(
        "EXCLUDED_PARENT_REFERENCE",
        `Retained work item ${String(sourceWorkItem.workItemId)} references excluded parent story ${String(sourceWorkItem.parentUserStoryId)}`,
      );
    }
  }

  const boards = source.model.boards
    .filter((board) => boardEdits.get(board.boardId)?.included === true)
    .map((board) => {
      const edit = boardEdits.get(board.boardId);
      if (edit === undefined) throw new TypeError("Validated board edit disappeared");
      return {
        ...board,
        name: edit.name,
        description: edit.description,
        info: edit.info,
        milestoneId: edit.milestoneId,
      };
    });
  const workItems = source.model.workItems
    .filter((item) => workItemEdits.get(item.workItemId)?.included === true)
    .map((item) => {
      const edit = workItemEdits.get(item.workItemId);
      if (edit === undefined) throw new TypeError("Validated work-item edit disappeared");
      return {
        ...item,
        title: edit.title,
        description: edit.description,
        boardId: edit.boardId,
        stageId: edit.stageId,
        categoryId: edit.categoryId,
        importanceLevelId: edit.importanceLevelId,
        estimatedCost: edit.estimatedCost,
      };
    });
  const subtasks = source.model.subtasks.filter((row) => includedWorkItemIds.has(row.workItemId));
  const workItemUsers = source.model.workItemUsers.filter((row) =>
    includedWorkItemIds.has(row.workItemId),
  );
  const workItemDependencies = source.model.workItemDependencies.filter(
    (row) =>
      includedWorkItemIds.has(row.workItemId) &&
      includedWorkItemIds.has(row.dependencyTaskId),
  );
  const workItemTags = source.model.workItemTags.filter((row) =>
    includedWorkItemIds.has(row.workItemId),
  );
  const workItemWorklogs = source.model.workItemWorklogs.filter((row) =>
    includedWorkItemIds.has(row.workItemId),
  );
  const projects = source.model.projects.map((project) => ({
    ...project,
    name: manifest.project.name,
    description: manifest.project.description,
    info: manifest.project.info,
  }));
  const model: HacknPlanExport = {
    ...source.model,
    projects,
    boards,
    workItems,
    subtasks,
    workItemUsers,
    workItemDependencies,
    workItemTags,
    workItemWorklogs,
  };
  const preflight = validateExport(model);
  if (!preflight.ok) {
    throw new EditManifestError(
      "TRANSFORMED_EXPORT_INVALID",
      "Edited export failed relationship or uniqueness validation",
      preflight.errors.map((issue) => `${issue.code}: ${issue.message}`),
    );
  }

  const warnings: AppliedEditSummary["warnings"][number][] = [];
  const addRemovedWarning = (code: string, label: string, sourceCount: number, retained: number) => {
    const removed = sourceCount - retained;
    if (removed > 0) {
      warnings.push({
        code,
        message: `${String(removed)} ${label} excluded by the edit manifest`,
        count: removed,
      });
    }
  };
  addRemovedWarning("BOARDS_EXCLUDED", "board(s)", source.model.boards.length, boards.length);
  addRemovedWarning(
    "WORK_ITEMS_EXCLUDED",
    "work item(s)",
    source.model.workItems.length,
    workItems.length,
  );
  const cascadedSource =
    source.model.subtasks.length +
    source.model.workItemUsers.length +
    source.model.workItemDependencies.length +
    source.model.workItemTags.length +
    source.model.workItemWorklogs.length;
  const cascadedRetained =
    subtasks.length +
    workItemUsers.length +
    workItemDependencies.length +
    workItemTags.length +
    workItemWorklogs.length;
  addRemovedWarning(
    "WORK_ITEM_RELATIONS_CASCADE_EXCLUDED",
    "work-item relation row(s)",
    cascadedSource,
    cascadedRetained,
  );

  return {
    manifest,
    model,
    preflight,
    summary: {
      counts: {
        boards: countChange(source.model.boards.length, boards.length),
        workItems: countChange(source.model.workItems.length, workItems.length),
        assignments: countChange(source.model.workItemUsers.length, workItemUsers.length),
        subtasks: countChange(source.model.subtasks.length, subtasks.length),
        dependencies: countChange(
          source.model.workItemDependencies.length,
          workItemDependencies.length,
        ),
        workItemTags: countChange(source.model.workItemTags.length, workItemTags.length),
        worklogs: countChange(source.model.workItemWorklogs.length, workItemWorklogs.length),
      },
      editedProject:
        manifest.project.name !== sourceProjectRow.name ||
        manifest.project.description !== sourceProjectRow.description ||
        manifest.project.info !== sourceProjectRow.info,
      editedBoards: source.model.boards.filter((board) => {
        const edit = boardEdits.get(board.boardId);
        return edit !== undefined && changedBoard(board, edit);
      }).length,
      editedWorkItems: source.model.workItems.filter((item) => {
        const edit = workItemEdits.get(item.workItemId);
        return edit !== undefined && changedWorkItem(item, edit);
      }).length,
      warnings,
    },
  };
}
