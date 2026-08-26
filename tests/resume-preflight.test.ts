import { describe, expect, it } from "vitest";

import { assessResumeState } from "../src/cli/main.js";
import type { LiveInspection } from "../src/cli/live-preflight.js";
import { createImportState } from "../src/state/index.js";
import { makeValidExport } from "./helpers/export-fixture.js";

const ZIP_HASH = "c".repeat(64);
const TARGET_PROJECT_ID = 500;
const DESTINATION_WORK_ITEM_ID = 9_001;

function liveInspection(workItemIds: readonly number[]): LiveInspection {
  return {
    authenticated: true,
    sourceUsers: [],
    targetProject: { id: TARGET_PROJECT_ID },
    targetWorkItemCount: workItemIds.length,
    targetWorkItems: workItemIds.map((workItemId) => ({ workItemId })),
    targetMilestones: [],
    targetBoards: [],
    userResolutions: {},
    warnings: [],
  } as unknown as LiveInspection;
}

function resumableState(createdProject = false) {
  const model = makeValidExport();
  const sourceProjectId = model.projects[0]!.projectId;
  const sourceWorkItemId = model.workItems[0]!.workItemId;
  const state = createImportState({
    zipHash: ZIP_HASH,
    sourceProjectId,
    toolVersion: "test",
  });
  state.destinationProjectId = TARGET_PROJECT_ID;
  state.destinationCreatedByImporter = createdProject;
  state.mappings.project[String(sourceProjectId)] = TARGET_PROJECT_ID;
  state.mappings.workItems[String(sourceWorkItemId)] = DESTINATION_WORK_ITEM_ID;
  return { model, state };
}

describe("CLI resume preflight", () => {
  it("accepts an existing-target resume only for an exact live mapping match", () => {
    const { model, state } = resumableState();

    const exact = assessResumeState(
      { createProject: false, targetProjectId: TARGET_PROJECT_ID },
      { model },
      liveInspection([DESTINATION_WORK_ITEM_ID]),
      state,
    );
    const unexpected = assessResumeState(
      { createProject: false, targetProjectId: TARGET_PROJECT_ID },
      { model },
      liveInspection([DESTINATION_WORK_ITEM_ID, 9_999]),
      state,
    );

    expect(exact).toMatchObject({
      safeExistingTargetResume: true,
      safeCreatedProjectResume: false,
      errors: [],
    });
    expect(unexpected.safeExistingTargetResume).toBe(false);
  });

  it("rejects a persisted destination mismatch instead of bypassing safety", () => {
    const { model, state } = resumableState();

    const assessment = assessResumeState(
      { createProject: false, targetProjectId: TARGET_PROJECT_ID + 1 },
      { model },
      liveInspection([DESTINATION_WORK_ITEM_ID]),
      state,
    );

    expect(assessment.safeExistingTargetResume).toBe(false);
    expect(assessment.errors).toContainEqual(
      expect.objectContaining({ code: "RESUME_STATE_TARGET_MISMATCH" }),
    );
  });

  it("recognizes a live importer-created project without requiring creation values again", () => {
    const { model, state } = resumableState(true);

    const assessment = assessResumeState(
      { createProject: true },
      { model },
      liveInspection([DESTINATION_WORK_ITEM_ID]),
      state,
    );

    expect(assessment).toMatchObject({
      safeCreatedProjectResume: true,
      errors: [],
    });
  });

  it("blocks an importer-created project with an unmapped possible retry duplicate", () => {
    const { model, state } = resumableState(true);

    const assessment = assessResumeState(
      { createProject: true },
      { model },
      liveInspection([DESTINATION_WORK_ITEM_ID, 9_999]),
      state,
    );

    expect(assessment.safeCreatedProjectResume).toBe(false);
    expect(assessment.errors).toContainEqual(
      expect.objectContaining({ code: "RESUME_STATE_LIVE_WORK_ITEMS_MISMATCH" }),
    );
  });

  it("rejects mappings for work items excluded from the selected import dataset", () => {
    const { model, state } = resumableState();
    const selectedModel = { ...model, workItems: [] };

    const assessment = assessResumeState(
      { createProject: false, targetProjectId: TARGET_PROJECT_ID },
      { model: selectedModel },
      liveInspection([DESTINATION_WORK_ITEM_ID]),
      state,
    );

    expect(assessment.safeExistingTargetResume).toBe(false);
    expect(assessment.errors).toContainEqual(
      expect.objectContaining({ code: "RESUME_STATE_WORK_ITEM_MAPPING_INVALID" }),
    );
  });
});
