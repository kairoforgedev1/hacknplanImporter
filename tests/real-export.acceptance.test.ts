import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { loadExport } from "../src/archive/load-export.js";
import { buildImportPlan } from "../src/planning/build-import-plan.js";

const archivePath =
  process.env["HACKNPLAN_TEST_EXPORT"] ?? "G:/downloads/Moderator Madness_exportdata.zip";
const describeWithRealExport = existsSync(archivePath) ? describe : describe.skip;

describeWithRealExport("Moderator Madness export acceptance", () => {
  it("matches the inspected archive and produces a complete zero-network import plan", async () => {
    const loaded = await loadExport(archivePath);

    expect(loaded.zipHash).toBe(
      "3baad8449320ed2113312cdc9391eec3fb7941e558296ff7d794ad1a56775afc",
    );
    expect(loaded.preflight.ok).toBe(true);
    expect(loaded.preflight.errors).toEqual([]);
    expect(loaded.preflight.counts).toEqual({
      projects: 1,
      boards: 2,
      milestones: 1,
      projectUsers: 7,
      workItems: 91,
      subtasks: 0,
      workItemAssignments: 81,
      dependencies: 0,
      workItemTags: 0,
      worklogs: 0,
      categories: 9,
      tags: 0,
      designElementTypes: 0,
      stages: 4,
      importanceLevels: 4,
      backlogWorkItems: 2,
      attachmentPlaceholderWorkItems: 27,
      attachmentPlaceholderReferences: 35,
    });
    expect(loaded.model.projects).toEqual([
      expect.objectContaining({ projectId: 240185, name: "Moderator Madness" }),
    ]);
    expect(loaded.model.milestones).toEqual([
      expect.objectContaining({
        milestoneId: 3,
        name: "KrazyNerdzProjects",
        info: "Feature complete version of the game.",
      }),
    ]);
    expect(loaded.model.boards.map(({ boardId, name, milestoneId }) => ({ boardId, name, milestoneId }))).toEqual([
      { boardId: 681099, name: "Moderator Madness", milestoneId: 3 },
      { boardId: 684725, name: "Nerd Herd", milestoneId: 3 },
    ]);
    expect(
      loaded.model.workItems.filter((workItem) => workItem.boardId === null).map((item) => item.workItemId),
    ).toEqual([74, 75]);

    const stageDistribution = Object.fromEntries(
      loaded.model.stages.map((stage) => [
        stage.name,
        loaded.model.workItems.filter((workItem) => workItem.stageId === stage.stageId).length,
      ]),
    );
    expect(stageDistribution).toEqual({
      Planned: 8,
      "In progress": 2,
      Testing: 0,
      Completed: 81,
    });

    const categoryDistribution = Object.fromEntries(
      loaded.model.categories.map((category) => [
        category.name,
        loaded.model.workItems.filter((workItem) => workItem.categoryId === category.categoryId)
          .length,
      ]),
    );
    expect(categoryDistribution).toEqual({
      "User story": 0,
      Programming: 50,
      Art: 0,
      Design: 0,
      Writing: 0,
      Marketing: 0,
      Sound: 0,
      Ideas: 6,
      Bug: 35,
    });

    expect(
      loaded.preflight.counts.attachmentPlaceholderWorkItems,
    ).toBe(27);
    const expectedPlaceholderItems = [
      [51, ["$1"]],
      [52, ["$1", "$2"]],
      [53, ["$1"]],
      [54, ["$1"]],
      [55, ["$1"]],
      [63, ["$1"]],
      [65, ["$1"]],
      [66, ["$3", "$4"]],
      [71, ["$1"]],
      [72, ["$1"]],
      [73, ["$1"]],
      [74, ["$1", "$2", "$3"]],
      [75, ["$1"]],
      [78, ["$1", "$2"]],
      [79, ["$1", "$2"]],
      [80, ["$1"]],
      [81, ["$1"]],
      [82, ["$1"]],
      [83, ["$1"]],
      [84, ["$1"]],
      [85, ["$1"]],
      [86, ["$1"]],
      [88, ["$1", "$2"]],
      [89, ["$1", "$2"]],
      [91, ["$1"]],
      [92, ["$1"]],
      [93, ["$1"]],
    ] as const;

    const plan = buildImportPlan(loaded, {
      target: { mode: "create" },
      destinationMasterData: {
        categories: loaded.model.categories.map((item, index) => ({
          id: 10_000 + index,
          name: item.name,
        })),
        stages: loaded.model.stages.map((item, index) => ({
          id: 20_000 + index,
          name: item.name,
        })),
        importanceLevels: loaded.model.importanceLevels.map((item, index) => ({
          id: 30_000 + index,
          name: item.name,
        })),
      },
    });

    expect(plan.readyForExecution).toBe(true);
    expect(plan.errors).toEqual([]);
    expect(plan.willCreate).toEqual({
      project: 1,
      milestones: 1,
      boards: 2,
      workItems: 91,
      subtasks: 0,
      dependencies: 0,
      tags: 0,
    });
    expect(
      plan.attachmentPlaceholders.workItems.map((item) => [
        item.sourceWorkItemId,
        item.occurrences.map((occurrence) => occurrence.token),
      ]),
    ).toEqual(expectedPlaceholderItems);
    expect(plan.dataset.workItems.filter((item) => item.boardId === null).map((item) => item.id)).toEqual([
      74,
      75,
    ]);
    expect(plan.dataset.assignments).toHaveLength(81);
    expect(plan.unresolvedAssignments).toHaveLength(81);
    expect(plan.dataset.workItems.every((item) => item.estimatedCost === 0 && item.finalCost === 0)).toBe(
      true,
    );
    expect(plan.dataset.workItems.every((item) => item.dueDate === null)).toBe(true);

    const sourceDescriptions = new Map(
      loaded.model.workItems.map((item) => [item.workItemId, item.description]),
    );
    expect(
      plan.dataset.workItems.every(
        (item) => item.description === sourceDescriptions.get(item.id),
      ),
    ).toBe(true);
  });
});
