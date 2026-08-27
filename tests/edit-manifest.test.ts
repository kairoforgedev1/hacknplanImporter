import { describe, expect, it } from "vitest";

import { validateImportDataset } from "../src/importer/preflight.js";
import type { ImportDataset } from "../src/importer/types.js";
import { buildImportPlan } from "../src/planning/build-import-plan.js";
import {
  applyEditManifest,
  createEditManifest,
  type EditManifestV1,
  type EditManifestV2,
  type EditManifestV3,
  type EditManifestV4,
} from "../src/planning/edit-manifest.js";
import { exportDate, makeValidExport, makeWorkItem } from "./helpers/export-fixture.js";

const ZIP_HASH = "a".repeat(64);

function editableSource() {
  const base = makeValidExport();
  return {
    zipHash: ZIP_HASH,
    model: makeValidExport({
      boards: [
        ...(base.boards ?? []),
        {
          ...base.boards[0]!,
          boardId: 11,
          name: "Secondary board",
        },
      ],
      stages: [
        ...base.stages,
        {
          ...base.stages[0]!,
          stageId: 4,
          name: "Planned",
          status: 1,
        },
      ],
      workItems: [
        makeWorkItem({ workItemId: 1, title: "First", boardId: 10 }),
        makeWorkItem({ workItemId: 2, title: "Second", boardId: 11 }),
      ],
      subtasks: [
        {
          projectId: 240185,
          workItemId: 1,
          subtaskId: 101,
          title: "First subtask",
          isCompleted: false,
          creationDate: exportDate(),
        },
        {
          projectId: 240185,
          workItemId: 2,
          subtaskId: 102,
          title: "Second subtask",
          isCompleted: false,
          creationDate: exportDate(),
        },
      ],
      workItemUsers: [
        { projectId: 240185, workItemId: 1, userId: 30 },
        { projectId: 240185, workItemId: 2, userId: 30 },
      ],
      tags: [
        {
          projectId: 240185,
          tagId: 50,
          name: "UI",
          creationDate: exportDate(),
        },
      ],
      workItemTags: [
        { projectId: 240185, workItemId: 1, tagId: 50, tagName: "UI" },
        { projectId: 240185, workItemId: 2, tagId: 50, tagName: "UI" },
      ],
      workItemDependencies: [
        { projectId: 240185, workItemId: 1, dependencyTaskId: 2 },
      ],
      workItemWorklogs: [
        {
          projectId: 240185,
          workItemId: 1,
          worklogId: 201,
          userId: 30,
          value: 1,
          parsedValue: "1h",
          comment: "First log",
          creationDate: exportDate(),
        },
        {
          projectId: 240185,
          workItemId: 2,
          worklogId: 202,
          userId: 30,
          value: 1,
          parsedValue: "1h",
          comment: "Second log",
          creationDate: exportDate(),
        },
      ],
    }),
  };
}

function editedManifest(): EditManifestV4 {
  const source = editableSource();
  const manifest = createEditManifest(source);
  return {
    ...manifest,
    project: {
      name: "Renamed project",
      description: "Edited project description",
      info: "Edited project info",
    },
    milestones: manifest.milestones.map((milestone) => ({
      ...milestone,
      name: "Renamed release",
    })),
    boards: manifest.boards.map((board) =>
      board.id === 10
        ? { ...board, name: "Renamed primary board" }
        : { ...board, included: false },
    ),
    workItems: manifest.workItems.map((item) =>
      item.id === 1
        ? {
            ...item,
            title: "Edited first",
            stageId: 4,
            estimatedCost: 3.5,
          }
        : { ...item, included: false },
    ),
  };
}

describe("edit manifest", () => {
  it("emits canonical schema v4 with editable structure, users, assignments, and immutable source identity", () => {
    const source = editableSource();
    const manifest = createEditManifest(source);

    expect(manifest.schemaVersion).toBe(4);
    expect(manifest.sourceProjectId).toBe(source.model.projects[0]?.projectId);
    expect(manifest.project).toEqual({
      name: "Moderator Madness",
      description: "Project description",
      info: "General info",
    });
    expect(manifest.boards.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: 10, name: "Main board" },
      { id: 11, name: "Secondary board" },
    ]);
    expect(manifest.milestones).toEqual([{ id: 20, name: "Release" }]);
    expect(manifest.users).toEqual([{ id: 30, included: true }]);
    expect(manifest.includeAssignments).toBe(true);
  });

  it("applies edits by immutable source ID and cascade-filters every work-item relation", () => {
    const source = editableSource();
    const applied = applyEditManifest(source, editedManifest());

    expect(applied.preflight.ok).toBe(true);
    expect(applied.manifest.schemaVersion).toBe(4);
    expect(applied.model.projects[0]).toEqual(
      expect.objectContaining({
        projectId: 240185,
        name: "Renamed project",
        description: "Edited project description",
        info: "Edited project info",
      }),
    );
    expect(applied.model.boards.map(({ boardId, name }) => ({ boardId, name }))).toEqual([
      { boardId: 10, name: "Renamed primary board" },
    ]);
    expect(applied.model.milestones[0]?.name).toBe("Renamed release");
    expect(applied.model.workItems).toHaveLength(1);
    expect(applied.model.workItems[0]).toEqual(
      expect.objectContaining({
        workItemId: 1,
        title: "Edited first",
        stageId: 4,
        estimatedCost: 3.5,
      }),
    );
    expect(applied.model.subtasks.map((row) => row.workItemId)).toEqual([1]);
    expect(applied.model.workItemUsers.map((row) => row.workItemId)).toEqual([1]);
    expect(applied.model.workItemTags.map((row) => row.workItemId)).toEqual([1]);
    expect(applied.model.workItemWorklogs.map((row) => row.workItemId)).toEqual([1]);
    expect(applied.model.workItemDependencies).toEqual([]);
    expect(applied.summary.counts.workItems).toEqual({ source: 2, retained: 1, removed: 1 });
    expect(applied.summary.editedProject).toBe(true);
    expect(applied.summary.editedMilestones).toBe(1);
    expect(applied.summary.editedBoards).toBe(2);
    expect(applied.summary.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining([
        "BOARDS_EXCLUDED",
        "WORK_ITEMS_EXCLUDED",
        "WORK_ITEM_RELATIONS_CASCADE_EXCLUDED",
      ]),
    );
  });

  it("accepts strict legacy schema v1 and canonicalizes it to unchanged project data in v4", () => {
    const source = editableSource();
    const current = createEditManifest(source);
    const legacy: EditManifestV1 = {
      schemaVersion: 1,
      zipHash: current.zipHash.toUpperCase(),
      sourceProjectId: current.sourceProjectId,
      boards: current.boards,
      workItems: current.workItems,
    };

    const applied = applyEditManifest(source, legacy);

    expect(applied.manifest).toEqual({
      ...legacy,
      schemaVersion: 4,
      zipHash: current.zipHash,
      project: current.project,
      milestones: current.milestones,
      users: current.users,
      includeAssignments: true,
    });
    expect(applied.model.projects).toEqual(source.model.projects);
    expect(applied.summary.editedProject).toBe(false);
    expect(() =>
      applyEditManifest(source, { ...legacy, project: current.project }),
    ).toThrow(expect.objectContaining({ code: "INVALID_MANIFEST" }));
  });

  it("rejects blank project names and project identity fields inside editable project data", () => {
    const source = editableSource();
    const manifest = createEditManifest(source);

    expect(() =>
      applyEditManifest(source, {
        ...manifest,
        project: { ...manifest.project, name: "   " },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "INVALID_MANIFEST",
        message: "Edit manifest does not match supported schema versions 1, 2, 3, or 4",
      }),
    );
    expect(() =>
      applyEditManifest(source, {
        ...manifest,
        project: { ...manifest.project, projectId: 999 },
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_MANIFEST" }));
  });

  it("accepts schema v2 and defaults milestone and user edits to unchanged/included", () => {
    const source = editableSource();
    const current = createEditManifest(source);
    const legacy: EditManifestV2 = {
      schemaVersion: 2,
      zipHash: current.zipHash,
      sourceProjectId: current.sourceProjectId,
      project: current.project,
      boards: current.boards,
      workItems: current.workItems,
    };

    const applied = applyEditManifest(source, legacy);

    expect(applied.manifest).toEqual({
      ...legacy,
      schemaVersion: 4,
      milestones: current.milestones,
      users: current.users,
      includeAssignments: true,
    });
    expect(applied.model.projectUsers).toEqual(source.model.projectUsers);
  });

  it("accepts schema v3 and preserves its milestone/user edits while restoring assignments", () => {
    const source = editableSource();
    const current = createEditManifest(source);
    const legacy: EditManifestV3 = {
      schemaVersion: 3,
      zipHash: current.zipHash,
      sourceProjectId: current.sourceProjectId,
      project: { ...current.project, name: "Legacy v3 project" },
      milestones: current.milestones.map((milestone) => ({
        ...milestone,
        name: "Legacy v3 milestone",
      })),
      boards: current.boards,
      users: current.users.map((user) => ({ ...user, included: false })),
      workItems: current.workItems,
    };

    const applied = applyEditManifest(source, legacy);

    expect(applied.manifest).toEqual({
      ...legacy,
      schemaVersion: 4,
      includeAssignments: true,
    });
    expect(applied.model.projects[0]?.name).toBe("Legacy v3 project");
    expect(applied.model.milestones[0]?.name).toBe("Legacy v3 milestone");
    expect(applied.model.projectUsers).toEqual([]);
  });

  it("retains only selected project users and cascades their assignments and worklogs", () => {
    const source = editableSource();
    const originalUser = source.model.projectUsers[0]!;
    source.model = makeValidExport({
      ...source.model,
      projectUsers: [
        originalUser,
        { ...originalUser, userId: 31, username: "selected", fullName: "Selected Person" },
      ],
      workItemUsers: [
        ...source.model.workItemUsers,
        { projectId: 240185, workItemId: 1, userId: 31 },
      ],
      workItemWorklogs: [
        ...source.model.workItemWorklogs,
        {
          projectId: 240185,
          workItemId: 1,
          worklogId: 203,
          userId: 31,
          value: 2,
          parsedValue: "2h",
          comment: "Selected log",
          creationDate: exportDate(),
        },
      ],
    });
    const manifest = createEditManifest(source);
    const applied = applyEditManifest(source, {
      ...manifest,
      users: manifest.users.map((user) => ({ ...user, included: user.id === 31 })),
    });

    expect(applied.model.projectUsers.map((user) => user.userId)).toEqual([31]);
    expect(applied.model.workItems.every((item) => item.creatorUserId === null)).toBe(true);
    expect(applied.model.workItemUsers.map((row) => row.userId)).toEqual([31]);
    expect(applied.model.workItemWorklogs.map((row) => row.userId)).toEqual([31]);
    expect(applied.summary.counts.projectUsers).toEqual({ source: 2, retained: 1, removed: 1 });
    expect(applied.summary.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "PROJECT_USERS_EXCLUDED", count: 1 }),
        expect.objectContaining({
          code: "WORK_ITEM_CREATOR_REFERENCES_CLEARED",
          count: 2,
        }),
      ]),
    );
    const plan = buildImportPlan(applied.model, {
      zipHash: source.zipHash,
      preflight: applied.preflight,
      target: { mode: "create", projectName: "Selected people test" },
    });
    expect(() =>
      validateImportDataset(structuredClone(plan.dataset) as ImportDataset),
    ).not.toThrow();
  });

  it("can retain selected project users while removing every ticket assignment", () => {
    const source = editableSource();
    const manifest = createEditManifest(source);
    const applied = applyEditManifest(source, {
      ...manifest,
      includeAssignments: false,
    });

    expect(applied.model.projectUsers).toHaveLength(1);
    expect(applied.model.workItemUsers).toEqual([]);
    expect(applied.model.workItemWorklogs).toHaveLength(2);
    expect(applied.summary.counts.assignments).toEqual({ source: 2, retained: 0, removed: 2 });
    expect(applied.summary.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "WORK_ITEM_ASSIGNMENTS_EXCLUDED", count: 2 }),
      ]),
    );
    const plan = buildImportPlan(applied.model, {
      zipHash: source.zipHash,
      preflight: applied.preflight,
      target: { mode: "create", projectName: "Unassigned tickets test" },
    });
    expect(plan.dataset.assignments).toEqual([]);
    expect(() =>
      validateImportDataset(structuredClone(plan.dataset) as ImportDataset),
    ).not.toThrow();
  });

  it("rejects ZIP/project mismatches and unknown, duplicate, or missing source IDs", () => {
    const source = editableSource();
    const manifest = createEditManifest(source);

    expect(() => applyEditManifest(source, { ...manifest, zipHash: "b".repeat(64) })).toThrow(
      expect.objectContaining({ code: "ZIP_HASH_MISMATCH" }),
    );
    expect(() =>
      applyEditManifest(source, { ...manifest, sourceProjectId: 99 }),
    ).toThrow(expect.objectContaining({ code: "SOURCE_PROJECT_MISMATCH" }));
    expect(() =>
      applyEditManifest(source, {
        ...manifest,
        boards: [...manifest.boards, { ...manifest.boards[0]!, id: 999 }],
      }),
    ).toThrow(expect.objectContaining({ code: "UNKNOWN_SOURCE_ID" }));
    expect(() =>
      applyEditManifest(source, {
        ...manifest,
        workItems: [...manifest.workItems, manifest.workItems[0]!],
      }),
    ).toThrow(expect.objectContaining({ code: "DUPLICATE_SOURCE_ID" }));
    expect(() =>
      applyEditManifest(source, { ...manifest, workItems: manifest.workItems.slice(1) }),
    ).toThrow(expect.objectContaining({ code: "MISSING_SOURCE_ID" }));
  });

  it("rejects unknown master IDs and retained items on excluded boards", () => {
    const source = editableSource();
    const manifest = createEditManifest(source);

    expect(() =>
      applyEditManifest(source, {
        ...manifest,
        workItems: manifest.workItems.map((item) =>
          item.id === 1 ? { ...item, stageId: 999 } : item,
        ),
      }),
    ).toThrow(expect.objectContaining({ code: "UNKNOWN_RELATIONSHIP_ID" }));

    expect(() =>
      applyEditManifest(source, {
        ...manifest,
        boards: manifest.boards.map((board) =>
          board.id === 11 ? { ...board, included: false } : board,
        ),
      }),
    ).toThrow(expect.objectContaining({ code: "EXCLUDED_BOARD_REFERENCE" }));
  });

  it("rejects a retained child whose source parent story was excluded", () => {
    const source = editableSource();
    source.model = makeValidExport({
      ...source.model,
      workItems: [
        makeWorkItem({ workItemId: 1, parentUserStoryId: 2 }),
        makeWorkItem({ workItemId: 2, title: "Parent", isStory: true }),
      ],
      subtasks: [],
      workItemUsers: [],
      workItemDependencies: [],
      workItemTags: [],
      workItemWorklogs: [],
    });
    const manifest = createEditManifest(source);

    expect(() =>
      applyEditManifest(source, {
        ...manifest,
        workItems: manifest.workItems.map((item) =>
          item.id === 2 ? { ...item, included: false } : item,
        ),
      }),
    ).toThrow(expect.objectContaining({ code: "EXCLUDED_PARENT_REFERENCE" }));
  });

});
