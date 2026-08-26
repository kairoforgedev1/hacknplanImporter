import { describe, expect, it } from "vitest";

import { validateExport } from "../src/validation/validate-export.js";
import { exportDate, makeValidExport, makeWorkItem } from "./helpers/export-fixture.js";

describe("export relationship validation", () => {
  it("accepts a consistent export and counts empty relationship files", () => {
    const result = validateExport(makeValidExport());

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.sourceProjectId).toBe(240185);
    expect(result.counts).toEqual({
      projects: 1,
      boards: 1,
      milestones: 1,
      projectUsers: 1,
      workItems: 1,
      subtasks: 0,
      workItemAssignments: 0,
      dependencies: 0,
      workItemTags: 0,
      worklogs: 0,
      categories: 1,
      tags: 0,
      designElementTypes: 0,
      stages: 1,
      importanceLevels: 1,
      backlogWorkItems: 0,
      attachmentPlaceholderWorkItems: 0,
      attachmentPlaceholderReferences: 0,
    });
  });

  it("allows duplicate titles while still detecting duplicate IDs", () => {
    const first = makeWorkItem({ workItemId: 100, title: "Same title" });
    const second = makeWorkItem({ workItemId: 101, title: "Same title" });
    const duplicateId = makeWorkItem({ workItemId: 101, title: "Different title" });

    const duplicateTitles = validateExport(makeValidExport({ workItems: [first, second] }));
    const duplicateIds = validateExport(
      makeValidExport({ workItems: [first, second, duplicateId] }),
    );

    expect(duplicateTitles.ok).toBe(true);
    expect(duplicateTitles.issues.some((issue) => issue.code === "DUPLICATE_ID")).toBe(false);
    expect(duplicateIds.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "DUPLICATE_ID", file: "workitem_data.csv", row: 4 }),
      ]),
    );
  });

  it("reports project-ID mismatches across every project-owned table", () => {
    const invalid = makeValidExport({
      boards: [
        {
          ...makeValidExport().boards[0]!,
          projectId: 999,
        },
      ],
    });

    const result = validateExport(invalid);

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "PROJECT_ID_MISMATCH",
          file: "boards_data.csv",
          value: 999,
        }),
      ]),
    );
  });

  it("reports unknown board, category, stage, importance, parent, and assignment references", () => {
    const invalidWorkItem = makeWorkItem({
      workItemId: 101,
      boardId: 999,
      categoryId: 998,
      stageId: 997,
      importanceLevelId: 996,
      parentUserStoryId: 995,
    });
    const model = makeValidExport({
      workItems: [invalidWorkItem],
      workItemUsers: [
        { projectId: 240185, workItemId: 994, userId: 993 },
      ],
    });

    const result = validateExport(model);
    const danglingFields = result.errors
      .filter((issue) => issue.code === "DANGLING_REFERENCE")
      .map((issue) => issue.field);

    expect(danglingFields).toEqual(
      expect.arrayContaining([
        "BoardId",
        "CategoryId",
        "StageId",
        "ImportanceLevelId",
        "ParentUserStoryId",
        "WorkItemId",
        "UserId",
      ]),
    );
    expect(result.ok).toBe(false);
  });

  it("validates parent-story semantics and self relationships", () => {
    const notStory = makeWorkItem({ workItemId: 100, isStory: false });
    const child = makeWorkItem({ workItemId: 101, parentUserStoryId: 100 });
    const selfParent = makeWorkItem({ workItemId: 102, isStory: true, parentUserStoryId: 102 });
    const result = validateExport(
      makeValidExport({
        workItems: [notStory, child, selfParent],
        workItemDependencies: [
          { projectId: 240185, workItemId: 100, dependencyTaskId: 100 },
        ],
      }),
    );

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "PARENT_NOT_STORY", value: 100 }),
        expect.objectContaining({ code: "SELF_PARENT_REFERENCE", value: 102 }),
        expect.objectContaining({ code: "SELF_DEPENDENCY" }),
      ]),
    );
  });

  it("rejects cycles in otherwise resolvable parent-story relationships", () => {
    const result = validateExport(
      makeValidExport({
        workItems: [
          makeWorkItem({ workItemId: 100, isStory: true, parentUserStoryId: 101 }),
          makeWorkItem({ workItemId: 101, isStory: true, parentUserStoryId: 100 }),
        ],
      }),
    );

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "PARENT_CYCLE", field: "ParentUserStoryId" }),
      ]),
    );
  });

  it("rejects normalized master-data name collisions", () => {
    const model = makeValidExport({
      categories: [
        ...makeValidExport().categories,
        {
          projectId: 240185,
          categoryId: 2,
          name: " programming ",
          creationDate: exportDate(),
        },
      ],
    });

    const result = validateExport(model);

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "DUPLICATE_NORMALIZED_NAME",
          file: "categories_data.csv",
        }),
      ]),
    );
  });

  it("rejects board and milestone name collisions that would make reuse ambiguous", () => {
    const base = makeValidExport();
    const result = validateExport(
      makeValidExport({
        milestones: [
          ...base.milestones,
          { ...base.milestones[0]!, milestoneId: 21, name: " release " },
        ],
        boards: [
          ...base.boards,
          { ...base.boards[0]!, boardId: 11, name: " MAIN BOARD " },
        ],
      }),
    );

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "DUPLICATE_NORMALIZED_NAME",
          file: "milestones_data.csv",
        }),
        expect.objectContaining({
          code: "DUPLICATE_NORMALIZED_NAME",
          file: "boards_data.csv",
        }),
      ]),
    );
  });

  it("warns for inactive assignees and missing historical creators", () => {
    const inactiveUser = {
      ...makeValidExport().projectUsers[0]!,
      isActive: false,
    };
    const model = makeValidExport({
      projectUsers: [inactiveUser],
      workItems: [makeWorkItem({ creatorUserId: 999 })],
      workItemUsers: [{ projectId: 240185, workItemId: 100, userId: 30 }],
    });

    const result = validateExport(model);

    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "ASSIGNMENT_TO_INACTIVE_USER" }),
        expect.objectContaining({ code: "UNRESOLVED_CREATOR_REFERENCE" }),
      ]),
    );
  });

  it("counts backlog items and every attachment-placeholder occurrence", () => {
    const model = makeValidExport({
      workItems: [
        makeWorkItem({ workItemId: 74, boardId: null, description: "See $1 and $2." }),
        makeWorkItem({ workItemId: 75, boardId: null, description: "Again $1." }),
      ],
    });

    const result = validateExport(model);

    expect(result.counts).toEqual(
      expect.objectContaining({
        backlogWorkItems: 2,
        attachmentPlaceholderWorkItems: 2,
        attachmentPlaceholderReferences: 3,
      }),
    );
  });
});
