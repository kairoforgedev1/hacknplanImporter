import { describe, expect, it } from "vitest";

import {
  applyEditManifest,
  createEditManifest,
  type EditManifestV1,
  type EditManifestV2,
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

function editedManifest(): EditManifestV2 {
  const source = editableSource();
  const manifest = createEditManifest(source);
  return {
    ...manifest,
    project: {
      name: "Renamed project",
      description: "Edited project description",
      info: "Edited project info",
    },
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
  it("emits canonical schema v2 with editable project data and immutable source identity", () => {
    const source = editableSource();
    const manifest = createEditManifest(source);

    expect(manifest.schemaVersion).toBe(2);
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
  });

  it("applies edits by immutable source ID and cascade-filters every work-item relation", () => {
    const source = editableSource();
    const applied = applyEditManifest(source, editedManifest());

    expect(applied.preflight.ok).toBe(true);
    expect(applied.manifest.schemaVersion).toBe(2);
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
    expect(applied.summary.editedBoards).toBe(2);
    expect(applied.summary.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining([
        "BOARDS_EXCLUDED",
        "WORK_ITEMS_EXCLUDED",
        "WORK_ITEM_RELATIONS_CASCADE_EXCLUDED",
      ]),
    );
  });

  it("accepts strict legacy schema v1 and canonicalizes it to unchanged project data in v2", () => {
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
      schemaVersion: 2,
      zipHash: current.zipHash,
      project: current.project,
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
        message: "Edit manifest does not match supported schema versions 1 or 2",
      }),
    );
    expect(() =>
      applyEditManifest(source, {
        ...manifest,
        project: { ...manifest.project, projectId: 999 },
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_MANIFEST" }));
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
