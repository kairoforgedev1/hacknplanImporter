import { describe, expect, it } from "vitest";

import {
  descriptionForImport,
  type ApiBoard,
  type ApiMilestone,
  type ApiNamedValue,
  type ApiProject,
  type ApiWorkItem,
  type ImportDataset,
} from "../src/importer/index.js";
import { createImportState } from "../src/state/index.js";
import { verifyImport } from "../src/verification/index.js";

const HASH = "e".repeat(64);

describe("independent import verification", () => {
  it("verifies detailed fields, backlog, assignment, parent, distributions, and opt-in metadata", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, true);
    const target = exactTarget(dataset, true);

    const report = await verifyImport({
      dataset,
      state,
      client: target,
      now: new Date("2026-08-25T00:00:00.000Z"),
    });

    expect(report.ok).toBe(true);
    expect(report.counts).toEqual({
      milestones: { expected: 1, mapped: 1, found: 1 },
      boards: { expected: 1, mapped: 1, found: 1 },
      workItems: { expected: 2, mapped: 2, found: 2 },
    });
    expect(report.descriptionIntegrity).toEqual({
      exact: 2,
      lineEndingOnlyDifferences: 0,
      mismatches: 0,
    });
    expect(report.backlogIntegrity).toEqual({
      expectedSourceWorkItemIds: [2],
      foundSourceWorkItemIds: [2],
      mismatchedSourceWorkItemIds: [],
    });
    expect(report.assignmentIntegrity).toMatchObject({
      expected: 1,
      resolvable: 1,
      verified: 1,
      missing: 0,
    });
    expect(report.parentRelationshipIntegrity).toEqual({ expected: 1, verified: 1, missing: 0 });
    expect(report.distributions.categories).toEqual({
      expected: { Programming: 2 },
      actual: { Programming: 2 },
    });
    expect(report.sourceMetadata).toEqual({
      appendSourceMetadata: true,
      immutableTimestampsPersistedInState: true,
    });
    expect(report.fieldCoverage["work-item.parentUserStoryId"]).toMatchObject({
      compared: 2,
      matched: 2,
      mismatched: 0,
    });
  });

  it("reports assignment, backlog, description, parent, field, and distribution differences", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, true);
    const target = exactTarget(dataset, true);
    const task = target.workItems[1]!;
    task.description = "altered";
    task.boardId = 120;
    task.categoryId = 999;
    task.parentUserStoryId = null;
    task.assigneeIds = [];
    target.workItems[0]!.stageId = 999;

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(false);
    expect(report.descriptionIntegrity.mismatches).toBe(1);
    expect(report.backlogIntegrity.mismatchedSourceWorkItemIds).toEqual([2]);
    expect(report.assignmentIntegrity.missing).toBe(1);
    expect(report.parentRelationshipIntegrity).toEqual({ expected: 1, verified: 0, missing: 1 });
    expect(report.differences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entity: "work-item", field: "description" }),
        expect.objectContaining({ entity: "backlog", sourceId: "2" }),
        expect.objectContaining({ entity: "assignment", kind: "missing" }),
        expect.objectContaining({ entity: "parent-relationship", kind: "missing" }),
        expect.objectContaining({ entity: "distribution", sourceId: "category:Programming" }),
        expect.objectContaining({ entity: "distribution", sourceId: "stage:Completed" }),
      ]),
    );
    expect(report.fieldCoverage["work-item.categoryId"]?.mismatched).toBe(1);
  });

  it("expects original descriptions when metadata append was not selected", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, false);
    const target = exactTarget(dataset, false);

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(true);
    expect(report.descriptionIntegrity.exact).toBe(2);
    expect(target.workItems[0]?.description).toBe(dataset.workItems[0]?.description);
  });

  it("keeps verification successful when only nonessential assignments are unresolved", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, false);
    delete state.mappings.users["30"];
    const target = exactTarget(dataset, false);
    target.workItems[1]!.assigneeIds = [];

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(true);
    expect(report.assignmentIntegrity.unresolved).toBe(1);
    expect(report.differences).toContainEqual(
      expect.objectContaining({ kind: "unresolved", entity: "assignment" }),
    );
  });

  it("flags unexpected assignees even when a source work item expected none", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, false);
    const target = exactTarget(dataset, false);
    target.workItems[0]!.assigneeIds = [999];

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(false);
    expect(report.differences).toContainEqual(
      expect.objectContaining({
        kind: "unexpected",
        entity: "assignment",
        sourceId: "1",
      }),
    );
  });

  it("reports nonzero historical final cost as unsupported rather than a failed import", async () => {
    const dataset = sourceDataset();
    dataset.workItems[0]!.finalCost = 5;
    const state = mappedState(dataset, false);
    const target = exactTarget(dataset, false);
    target.workItems[0]!.finalCost = 0;

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(true);
    expect(report.differences).toContainEqual(
      expect.objectContaining({
        kind: "unsupported",
        entity: "work-item",
        sourceId: "1",
        field: "finalCost",
        expected: 5,
        actual: 0,
      }),
    );
    expect(report.fieldCoverage["work-item.finalCost"]?.unsupported).toBe(1);
  });

  it("accepts unavoidable line-ending normalization while reporting it", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, false);
    const target = exactTarget(dataset, false);
    target.workItems[1]!.description = target.workItems[1]!.description.replace(/\r\n/gu, "\n");

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(true);
    expect(report.descriptionIntegrity.lineEndingOnlyDifferences).toBe(1);
    expect(report.differences).toContainEqual(
      expect.objectContaining({ kind: "normalized", field: "description" }),
    );
  });

  it("retains missing backlog items in the expected backlog set", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, false);
    const target = exactTarget(dataset, false);
    target.workItems.splice(1, 1);

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(false);
    expect(report.backlogSourceWorkItemIds).toEqual([2]);
    expect(report.backlogIntegrity).toEqual({
      expectedSourceWorkItemIds: [2],
      foundSourceWorkItemIds: [],
      mismatchedSourceWorkItemIds: [2],
    });
  });

  it("treats existing-target project metadata as intentionally preserved", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, false);
    state.destinationCreatedByImporter = false;
    const target = exactTarget(dataset, false);
    target.project.name = "Manually prepared target";
    target.project.description = "Keep this";
    target.project.generalInfo = "Keep this too";

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(true);
    expect(report.differences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "unsupported",
          entity: "project",
          field: "name",
        }),
      ]),
    );
    expect(report.classifications).toContainEqual(
      expect.objectContaining({
        subject: "project metadata",
        status: "PARTIALLY RESTORED",
      }),
    );
  });

  it("flags unmapped work items in importer-created destinations as possible retry duplicates", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, false);
    const target = exactTarget(dataset, false);
    target.workItems.push({
      ...target.workItems[1]!,
      id: 1099,
      title: "Possible duplicate",
    });

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(false);
    expect(report.differences).toContainEqual(
      expect.objectContaining({
        kind: "unexpected",
        entity: "work-item",
        destinationId: 1099,
      }),
    );
  });

  it("flags unmapped boards and milestones in importer-created destinations", async () => {
    const dataset = sourceDataset();
    const state = mappedState(dataset, false);
    const target = exactTarget(dataset, false);
    target.milestones.push({ id: 119, name: "Possible duplicate milestone" });
    target.boards.push({ id: 129, name: "Unmapped automatic board" });

    const report = await verifyImport({ dataset, state, client: target });

    expect(report.ok).toBe(false);
    expect(report.differences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "unexpected",
          entity: "milestone",
          destinationId: 119,
        }),
        expect.objectContaining({
          kind: "unexpected",
          entity: "board",
          destinationId: 129,
        }),
      ]),
    );
  });
});

class VerificationClient {
  readonly project: ApiProject = {
    id: 100,
    name: "Source",
    description: "Project description",
    generalInfo: "Project info",
  };
  readonly milestones: ApiMilestone[] = [
    {
      id: 110,
      name: "Milestone",
      generalInfo: "Milestone info",
      startingDate: "2026-01-01T00:00:00+00:00",
      dueDate: "2026-02-01T00:00:00.000Z",
    },
  ];
  readonly boards: ApiBoard[] = [
    {
      id: 120,
      name: "Board",
      milestoneId: 110,
      description: "Board description",
      generalInfo: "Board info",
      startingDate: null,
      dueDate: null,
    },
  ];
  readonly workItems: ApiWorkItem[];
  readonly categories: ApiNamedValue[] = [{ id: 210, name: "Programming" }];
  readonly stages: ApiNamedValue[] = [{ id: 220, name: "Completed" }];
  readonly importanceLevels: ApiNamedValue[] = [{ id: 230, name: "Normal" }];

  constructor(dataset: ImportDataset, appendMetadata: boolean) {
    this.workItems = dataset.workItems.map((source) => ({
      id: source.id === 1 ? 1001 : 1002,
      title: source.title,
      description: descriptionForImport(source, appendMetadata),
      boardId: source.boardId === null ? 0 : 120,
      categoryId: 210,
      stageId: 220,
      importanceLevelId: 230,
      estimatedCost: source.estimatedCost,
      finalCost: source.finalCost,
      startingDate: source.startingDate ?? null,
      dueDate: source.dueDate ?? null,
      isStory: source.isStory,
      parentUserStoryId: source.parentUserStoryId === null ? null : 1001,
      assigneeIds: source.id === 2 ? [130] : [],
    }));
  }

  async getProject(): Promise<ApiProject> {
    return structuredClone(this.project);
  }

  async listMilestones(): Promise<ApiMilestone[]> {
    return structuredClone(this.milestones);
  }

  async listBoards(): Promise<ApiBoard[]> {
    return structuredClone(this.boards);
  }

  async listWorkItems(): Promise<ApiWorkItem[]> {
    return structuredClone(this.workItems);
  }

  async listCategories(): Promise<ApiNamedValue[]> {
    return structuredClone(this.categories);
  }

  async listStages(): Promise<ApiNamedValue[]> {
    return structuredClone(this.stages);
  }

  async listImportanceLevels(): Promise<ApiNamedValue[]> {
    return structuredClone(this.importanceLevels);
  }
}

function exactTarget(dataset: ImportDataset, appendMetadata: boolean): VerificationClient {
  return new VerificationClient(dataset, appendMetadata);
}

function mappedState(dataset: ImportDataset, appendSourceMetadata: boolean) {
  const state = createImportState({
    zipHash: HASH,
    sourceProjectId: 1,
    toolVersion: "test",
    sourceSnapshot: dataset,
    appendSourceMetadata,
  });
  state.destinationProjectId = 100;
  state.destinationCreatedByImporter = true;
  state.mappings.project["1"] = 100;
  state.mappings.milestones["10"] = 110;
  state.mappings.boards["20"] = 120;
  state.mappings.users["30"] = 130;
  state.mappings.categories["1"] = 210;
  state.mappings.stages["1"] = 220;
  state.mappings.importanceLevels["1"] = 230;
  state.mappings.workItems["1"] = 1001;
  state.mappings.workItems["2"] = 1002;
  return state;
}

function sourceDataset(): ImportDataset {
  return {
    zipHash: HASH,
    sourceProject: {
      id: 1,
      name: "Source",
      description: "Project description",
      info: "Project info",
      creationDate: "2020-01-01 12:00:00",
    },
    milestones: [
      {
        id: 10,
        name: "Milestone",
        info: "Milestone info",
        startingDate: "2026-01-01T00:00:00.000Z",
        dueDate: "2026-02-01T00:00:00.000Z",
        closingDate: null,
      },
    ],
    boards: [
      {
        id: 20,
        milestoneId: 10,
        name: "Board",
        description: "Board description",
        info: "Board info",
        startingDate: null,
        dueDate: null,
        closingDate: null,
      },
    ],
    users: [
      { id: 30, username: "user", fullName: "User", isActive: true, isAdmin: false },
    ],
    categories: [{ id: 1, name: "Programming" }],
    stages: [{ id: 1, name: "Completed" }],
    importanceLevels: [{ id: 1, name: "Normal" }],
    workItems: [
      {
        id: 1,
        title: "Story",
        description: "Story description",
        creatorUserId: 30,
        boardId: 20,
        categoryId: 1,
        stageId: 1,
        importanceLevelId: 1,
        estimatedCost: 0,
        finalCost: 0,
        startingDate: null,
        dueDate: null,
        isStory: true,
        parentUserStoryId: null,
        creationDate: "2020-01-01 12:00:00",
        updateDate: null,
        completionDate: null,
      },
      {
        id: 2,
        title: "Backlog task",
        description: "QA\r\nsteps\n$1",
        creatorUserId: 30,
        boardId: null,
        categoryId: 1,
        stageId: 1,
        importanceLevelId: 1,
        estimatedCost: 0,
        finalCost: 0,
        startingDate: null,
        dueDate: null,
        isStory: false,
        parentUserStoryId: 1,
        creationDate: "2020-01-02 12:00:00",
        updateDate: "2020-01-03 12:00:00",
        completionDate: "2020-01-04 12:00:00",
      },
    ],
    assignments: [{ workItemId: 2, userId: 30 }],
    subtasks: [],
    tags: [],
    workItemTags: [],
    dependencies: [],
    attachmentPlaceholders: [{ workItemId: 2, tokens: ["$1"] }],
  };
}
