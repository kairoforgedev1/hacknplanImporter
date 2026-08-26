import { describe, expect, it } from "vitest";

import type { DestinationMasterData } from "../src/mapping/name-mapping.js";
import { createEmptyExport, type HacknPlanExport } from "../src/models/export.js";
import { buildImportPlan } from "../src/planning/build-import-plan.js";
import {
  scanAttachmentPlaceholders,
  scanDescriptionAttachmentPlaceholders,
} from "../src/planning/placeholders.js";
import { resolveImportDate } from "../src/planning/source-dates.js";
import { exportDate, makeValidExport, makeWorkItem } from "./helpers/export-fixture.js";

const ZIP_HASH = "A".repeat(64);

function destinationMasterData(model: HacknPlanExport): DestinationMasterData {
  return {
    categories: model.categories.map((item, index) => ({
      id: 1_000 + index,
      name: ` ${item.name.toUpperCase()} `,
    })),
    stages: model.stages.map((item, index) => ({
      id: 2_000 + index,
      name: item.name.toLowerCase(),
    })),
    importanceLevels: model.importanceLevels.map((item, index) => ({
      id: 3_000 + index,
      name: item.name,
    })),
  };
}

describe("import planning", () => {
  it("allows a state-validated nonempty target resume without a merge override", () => {
    const model = makeValidExport();
    const plan = buildImportPlan(model, {
      zipHash: ZIP_HASH,
      target: {
        mode: "existing",
        projectId: 500,
        workItemCount: 40,
        resumeFromState: true,
      },
      destinationMasterData: destinationMasterData(model),
    });

    expect(plan.errors).not.toContainEqual(
      expect.objectContaining({ code: "NONEMPTY_TARGET_REJECTED" }),
    );
  });

  it("preserves normal, backlog, completed, assigned, duplicate-title, and empty-description work items", () => {
    const base = makeValidExport();
    const plannedStage = {
      ...base.stages[0]!,
      stageId: 1,
      name: "Planned",
      status: 1,
    };
    const items = [
      makeWorkItem({ workItemId: 74, title: "Backlog one", boardId: null, stageId: 1 }),
      makeWorkItem({ workItemId: 75, title: "Backlog two", boardId: null, stageId: 1 }),
      makeWorkItem({ workItemId: 100, title: "Board task", description: "Normal text" }),
      makeWorkItem({
        workItemId: 101,
        title: "Completed task",
        completionDate: exportDate("8/1/2026 2:03:04 PM"),
      }),
      makeWorkItem({
        workItemId: 102,
        title: "Duplicate title",
        description: "Screenshot $1\r\nand another $2",
      }),
      makeWorkItem({ workItemId: 103, title: "Duplicate title", description: "" }),
    ];
    const model = makeValidExport({
      stages: [plannedStage, ...base.stages],
      workItems: items,
      workItemUsers: [{ projectId: 240185, workItemId: 100, userId: 30 }],
      subtasks: [
        {
          projectId: 240185,
          workItemId: 100,
          subtaskId: 501,
          title: "Child step",
          isCompleted: true,
          creationDate: exportDate("7/22/2026 9:00:00 AM"),
        },
      ],
    });

    const plan = buildImportPlan(model, {
      zipHash: ZIP_HASH,
      target: { mode: "create" },
      destinationMasterData: destinationMasterData(model),
      userResolutions: {
        "30": { destinationUserId: 3030, resolvedEmail: "owner@example.invalid" },
      },
    });

    expect(plan.readyForExecution).toBe(true);
    expect(plan.zipHash).toBe(ZIP_HASH.toLowerCase());
    expect(plan.targetProject).toEqual({ mode: "create", projectName: "Moderator Madness" });
    expect(plan.willCreate).toEqual(
      expect.objectContaining({ project: 1, workItems: 6, subtasks: 1 }),
    );
    expect(plan.dataset.workItems.map((item) => item.id)).toEqual([74, 75, 100, 101, 102, 103]);
    expect(plan.dataset.workItems.filter((item) => item.boardId === null).map((item) => item.id)).toEqual([
      74,
      75,
    ]);
    expect(plan.dataset.workItems.find((item) => item.id === 101)).toEqual(
      expect.objectContaining({ stageId: 2, completionDate: "8/1/2026 2:03:04 PM" }),
    );
    expect(plan.dataset.assignments).toEqual([{ workItemId: 100, userId: 30 }]);
    expect(plan.unresolvedAssignments).toEqual([]);
    expect(plan.mappings.users).toEqual({ "30": 3030 });
    expect(plan.dataset.workItems.filter((item) => item.title === "Duplicate title")).toHaveLength(2);
    expect(plan.dataset.workItems.find((item) => item.id === 103)?.description).toBe("");
    expect(plan.dataset.workItems.find((item) => item.id === 102)?.description).toBe(
      "Screenshot $1\r\nand another $2",
    );
    expect(plan.attachmentPlaceholders).toEqual(
      expect.objectContaining({ workItemCount: 1, referenceCount: 2 }),
    );
    expect(plan.dataset.attachmentPlaceholders).toEqual([
      { workItemId: 102, tokens: ["$1", "$2"] },
    ]);
    expect(plan.dataset.sourceProject.creationDate).toBe("7/20/2026 6:54:07 AM");
    expect(plan.dataset.milestones[0]).toEqual(
      expect.objectContaining({
        creationDate: "7/20/2026 7:00:00 AM",
        closingDate: "8/20/2026 1:00:00 PM",
      }),
    );
    expect(plan.dataset.boards[0]).toEqual(
      expect.objectContaining({
        creationDate: "7/20/2026 8:00:00 AM",
        closingDate: "8/21/2026 1:00:00 PM",
      }),
    );
    expect(plan.dataset.users[0]?.joiningDate).toBe("7/20/2026 6:55:00 AM");
    expect(plan.dataset.subtasks[0]?.creationDate).toBe("7/22/2026 9:00:00 AM");
  });

  it("treats create-project master-data resolution as deferred, not fatal", () => {
    const plan = buildImportPlan(makeValidExport(), {
      zipHash: ZIP_HASH,
      target: { mode: "create" },
    });

    expect(plan.readyForExecution).toBe(true);
    expect(plan.errors).toEqual([]);
    expect(plan.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "MASTER_DATA_RESOLUTION_DEFERRED" }),
      ]),
    );
  });

  it("uses an explicit create-project name as the destination dataset expectation", () => {
    const model = makeValidExport();
    const plan = buildImportPlan(model, {
      zipHash: ZIP_HASH,
      target: { mode: "create", projectName: "Renamed destination" },
      destinationMasterData: destinationMasterData(model),
    });

    expect(plan.sourceProject.name).toBe("Moderator Madness");
    expect(plan.targetProject).toEqual({
      mode: "create",
      projectName: "Renamed destination",
    });
    expect(plan.dataset.sourceProject.name).toBe("Renamed destination");
    expect(plan.readyForExecution).toBe(true);
  });

  it("requires master data for an existing target and rejects a nonempty target by default", () => {
    const plan = buildImportPlan(makeValidExport(), {
      zipHash: ZIP_HASH,
      target: { mode: "existing", projectId: 999, workItemCount: 2 },
    });

    expect(plan.readyForExecution).toBe(false);
    expect(plan.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "MASTER_DATA_NOT_RESOLVED" }),
        expect.objectContaining({ code: "NONEMPTY_TARGET_REJECTED" }),
      ]),
    );
  });

  it("never permits the source project itself as an existing target", () => {
    const model = makeValidExport();
    const plan = buildImportPlan(model, {
      zipHash: ZIP_HASH,
      target: {
        mode: "existing",
        projectId: 240185,
        allowNonemptyTarget: true,
      },
      destinationMasterData: destinationMasterData(model),
    });

    expect(plan.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "SOURCE_PROJECT_TARGET_REJECTED", sourceId: 240185 }),
      ]),
    );
  });

  it("reports a missing target while still producing a dry-run dataset", () => {
    const plan = buildImportPlan(makeValidExport(), { zipHash: ZIP_HASH });

    expect(plan.readyForExecution).toBe(false);
    expect(plan.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "TARGET_NOT_SELECTED" })]),
    );
    expect(plan.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "MASTER_DATA_RESOLUTION_DEFERRED" }),
      ]),
    );
    expect(plan.dataset.workItems).toHaveLength(1);
  });

  it("turns missing or ambiguous destination master values into fatal mapping errors", () => {
    const model = makeValidExport();
    const plan = buildImportPlan(model, {
      zipHash: ZIP_HASH,
      target: { mode: "existing", projectId: 999, workItemCount: 0 },
      destinationMasterData: {
        categories: [],
        stages: [
          { id: 1, name: "Completed" },
          { id: 2, name: " completed " },
        ],
        importanceLevels: [{ id: 3, name: "Normal" }],
      },
    });

    expect(plan.readyForExecution).toBe(false);
    expect(plan.errors.filter((error) => error.code === "MASTER_DATA_MAPPING_UNRESOLVED")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringMatching(/Programming.*available destination names: \(none\)/),
        }),
        expect.objectContaining({
          message: expect.stringMatching(/Completed.*available destination names:/),
        }),
      ]),
    );
    const stageError = plan.errors.find(
      (error) =>
        error.code === "MASTER_DATA_MAPPING_UNRESOLVED" && error.message.includes("Completed"),
    );
    expect(stageError?.message).toContain('"Completed"');
    expect(stageError?.message).toContain('" completed "');
  });

  it("reports unresolved assignments without failing an otherwise safe import", () => {
    const model = makeValidExport({
      workItemUsers: [{ projectId: 240185, workItemId: 100, userId: 30 }],
    });
    const plan = buildImportPlan(model, {
      zipHash: ZIP_HASH,
      target: { mode: "create" },
      destinationMasterData: destinationMasterData(model),
    });

    expect(plan.readyForExecution).toBe(true);
    expect(plan.unresolvedAssignments).toEqual([
      {
        sourceWorkItemId: 100,
        sourceWorkItemTitle: "Implement feature",
        sourceUserId: 30,
        username: "owner",
        reason: "No confident destination-user mapping is available",
      },
    ]);
  });

  it("requires an explicit source timezone only for importable local date-times", () => {
    const model = makeValidExport({
      workItems: [makeWorkItem({ dueDate: exportDate("7/22/2026 9:00:00 AM") })],
    });
    const withoutTimezone = buildImportPlan(model, {
      zipHash: ZIP_HASH,
      target: { mode: "create" },
      destinationMasterData: destinationMasterData(model),
    });
    const withTimezone = buildImportPlan(model, {
      zipHash: ZIP_HASH,
      target: { mode: "create" },
      destinationMasterData: destinationMasterData(model),
      sourceTimezone: " UTC ",
    });

    expect(withoutTimezone.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "SOURCE_DATE_REQUIRES_TIMEZONE", sourceId: 100 }),
      ]),
    );
    expect(withTimezone.errors).toEqual([]);
    expect(withTimezone.dataset.workItems[0]?.dueDate).toBe("2026-07-22T09:00:00.000Z");
  });

  it("validates ZIP hashes and requires a source project row", () => {
    expect(() =>
      buildImportPlan(makeValidExport(), {
        zipHash: "not-a-hash",
        target: { mode: "create" },
      }),
    ).toThrow(/64-character hexadecimal ZIP hash/);
    expect(() =>
      buildImportPlan(createEmptyExport(), {
        zipHash: ZIP_HASH,
        target: { mode: "create" },
      }),
    ).toThrow(/without a parsed source project/);
  });
});

describe("attachment placeholder scanning", () => {
  it("finds standalone positive $N tokens with stable offsets", () => {
    const description = "Start $1, then ($20); ignore word$3, $$4, $0 and $01.";

    expect(scanDescriptionAttachmentPlaceholders(description)).toEqual([
      { token: "$1", attachmentIndex: 1, characterOffset: 6 },
      { token: "$20", attachmentIndex: 20, characterOffset: 16 },
    ]);
  });

  it("sorts work items and preserves repeated occurrences", () => {
    const report = scanAttachmentPlaceholders([
      { workItemId: 20, title: "Later", description: "$2" },
      { workItemId: 10, title: "Earlier", description: "$1 and $1" },
    ]);

    expect(report.workItemCount).toBe(2);
    expect(report.referenceCount).toBe(3);
    expect(report.workItems.map((item) => item.sourceWorkItemId)).toEqual([10, 20]);
  });
});

describe("source date resolution", () => {
  it("passes explicit timestamps and date-only values without shifting them", () => {
    expect(resolveImportDate(exportDate("2026-08-25T12:00:00+08:00"))).toEqual({
      value: "2026-08-25T04:00:00.000Z",
      error: null,
    });
    expect(resolveImportDate(exportDate("2026-08-25"), "Asia/Singapore")).toEqual({
      value: "2026-08-25",
      error: null,
    });
  });

  it("reports invalid zones, daylight-saving gaps, and ambiguous local times", () => {
    expect(resolveImportDate(exportDate("7/22/2026 9:00:00 AM"), "Not/AZone").error).toMatch(
      /Invalid IANA source timezone/,
    );
    expect(resolveImportDate(exportDate("3/8/2026 2:30:00 AM"), "America/New_York").error).toMatch(
      /daylight-saving gap/,
    );
    expect(resolveImportDate(exportDate("11/1/2026 1:30:00 AM"), "America/New_York").error).toMatch(
      /ambiguous/,
    );
  });
});
