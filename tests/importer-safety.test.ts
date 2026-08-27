import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  executeImport,
  importDatasetMutationSemantics,
  ImportSafetyError,
  type ApiBoard,
  type ApiMilestone,
  type ApiNamedValue,
  type ApiProject,
  type ApiProjectUser,
  type ApiWorkItem,
  type CreateBoardInput,
  type CreateMilestoneInput,
  type CreateProjectInput,
  type CreateWorkItemInput,
  type ImportClient,
  type ImportDataset,
  type PatchWorkItemInput,
} from "../src/importer/index.js";
import {
  createImportState,
  JsonFileImportStateStore,
  MemoryImportStateStore,
  readImportStateFile,
} from "../src/state/index.js";

const ZIP_HASH = "a".repeat(64);
const SOURCE_PROJECT_ID = 1;
const TARGET_PROJECT_ID = 100;

class FakeImportClient implements ImportClient {
  readonly mutations: string[] = [];
  readonly projects = new Map<number, ApiProject>();
  readonly milestones: ApiMilestone[] = [];
  readonly boards: ApiBoard[] = [];
  readonly workItems: ApiWorkItem[] = [];
  readonly categories: ApiNamedValue[] = [{ id: 101, name: "Programming" }];
  readonly stages: ApiNamedValue[] = [{ id: 201, name: "Planned" }];
  readonly importanceLevels: ApiNamedValue[] = [{ id: 301, name: "Normal" }];
  readonly sourceUsers: ApiProjectUser[] = [
    { id: 30, username: "source-user", fullName: "Source User", email: "source@example.test" },
  ];
  readonly targetUsers: ApiProjectUser[] = [
    { id: 330, username: "target-user", fullName: "Target User", email: "source@example.test" },
  ];
  createWorkItemCalls = 0;
  crashOnCreateCall: number | undefined = undefined;
  updateBoardErrorAfterCommit: Error | undefined = undefined;
  createAutomaticBoard = false;
  externalWorkItemOnProjectCreate = false;
  sourceDefaultBoardId: number | null | undefined = 20;
  lastDownloadMaximumBytes?: number;
  downloadedAttachment = new Uint8Array([1, 2, 3]);
  uploadedAttachments = 0;
  lastCreateProjectInput: CreateProjectInput | undefined = undefined;
  createProjectErrorAfterCommit: Error | undefined = undefined;
  sourceAttachments: Array<{
    id: number;
    workItemId: number;
    name: string;
    downloadUrl: string;
    size: number;
  }> = [];

  constructor() {
    this.projects.set(SOURCE_PROJECT_ID, {
      id: SOURCE_PROJECT_ID,
      name: "Source",
      costMetric: "Points",
      ...(this.sourceDefaultBoardId === undefined
        ? {}
        : { defaultBoardId: this.sourceDefaultBoardId }),
    });
    this.projects.set(TARGET_PROJECT_ID, { id: TARGET_PROJECT_ID, name: "Target" });
  }

  async getProject(projectId: number): Promise<ApiProject> {
    const project = this.projects.get(projectId);
    if (project === undefined) throw new Error(`project ${String(projectId)} not found`);
    if (projectId === SOURCE_PROJECT_ID) {
      return {
        ...project,
        ...(this.sourceDefaultBoardId === undefined
          ? {}
          : { defaultBoardId: this.sourceDefaultBoardId }),
      };
    }
    return { ...project };
  }

  async listMilestones(projectId: number): Promise<ApiMilestone[]> {
    return projectId === TARGET_PROJECT_ID ? structuredClone(this.milestones) : [];
  }

  async listBoards(projectId: number): Promise<ApiBoard[]> {
    return projectId === TARGET_PROJECT_ID ? structuredClone(this.boards) : [];
  }

  async listWorkItems(projectId: number): Promise<ApiWorkItem[]> {
    return projectId === TARGET_PROJECT_ID ? structuredClone(this.workItems) : [];
  }

  async listProjectUsers(projectId: number): Promise<ApiProjectUser[]> {
    return structuredClone(
      projectId === SOURCE_PROJECT_ID ? this.sourceUsers : this.targetUsers,
    );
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

  async listTags(): Promise<ApiNamedValue[]> {
    return [];
  }

  async createProject(input: CreateProjectInput): Promise<ApiProject> {
    this.mutations.push("createProject");
    this.lastCreateProjectInput = structuredClone(input);
    const project = { id: TARGET_PROJECT_ID, name: input.name, description: input.description, generalInfo: input.generalInfo };
    this.projects.set(TARGET_PROJECT_ID, project);
    if (this.createAutomaticBoard) {
      this.boards.push({ id: 900, name: "Automatic" });
    }
    if (this.externalWorkItemOnProjectCreate) {
      this.workItems.push(apiWorkItem(9999, "External", 900));
    }
    if (this.createProjectErrorAfterCommit !== undefined) {
      throw this.createProjectErrorAfterCommit;
    }
    return project;
  }

  async createMilestone(_projectId: number, input: CreateMilestoneInput): Promise<ApiMilestone> {
    this.mutations.push("createMilestone");
    const value: ApiMilestone = {
      id: 500 + this.milestones.length,
      name: input.name,
      generalInfo: input.generalInfo,
      startingDate: input.startingDate ?? null,
      dueDate: input.dueDate ?? null,
    };
    this.milestones.push(value);
    return structuredClone(value);
  }

  async createBoard(_projectId: number, input: CreateBoardInput): Promise<ApiBoard> {
    this.mutations.push(`createBoard:${input.name}`);
    const value = boardFromInput(600 + this.boards.length, input);
    this.boards.push(value);
    return structuredClone(value);
  }

  async updateBoard(_projectId: number, boardId: number, input: CreateBoardInput): Promise<ApiBoard> {
    this.mutations.push(`updateBoard:${input.name}`);
    const value = boardFromInput(boardId, input);
    const index = this.boards.findIndex((board) => board.id === boardId);
    if (index >= 0) this.boards[index] = value;
    const error = this.updateBoardErrorAfterCommit;
    this.updateBoardErrorAfterCommit = undefined;
    if (error !== undefined) throw error;
    return structuredClone(value);
  }

  async createWorkItem(_projectId: number, input: CreateWorkItemInput): Promise<ApiWorkItem> {
    this.createWorkItemCalls += 1;
    if (this.createWorkItemCalls === this.crashOnCreateCall) throw new Error("simulated crash");
    this.mutations.push(`createWorkItem:${input.title}`);
    const value: ApiWorkItem = {
      id: 1000 + this.workItems.length,
      title: input.title,
      description: input.description,
      boardId: input.boardId,
      categoryId: input.categoryId,
      stageId: 201,
      importanceLevelId: input.importanceLevelId,
      estimatedCost: input.estimatedCost,
      finalCost: 0,
      startingDate: input.startingDate ?? null,
      dueDate: input.dueDate ?? null,
      isStory: input.isStory,
      parentUserStoryId: null,
      assigneeIds: [],
    };
    this.workItems.push(value);
    return structuredClone(value);
  }

  async patchWorkItem(_projectId: number, workItemId: number, input: PatchWorkItemInput): Promise<void> {
    this.mutations.push(`patchWorkItem:${String(workItemId)}`);
    const target = this.workItems.find((item) => item.id === workItemId);
    if (target === undefined) throw new Error("work item not found");
    if (input.stageId !== undefined) target.stageId = input.stageId;
    if (input.parentUserStoryId !== undefined) target.parentUserStoryId = input.parentUserStoryId;
  }

  async addWorkItemAssignee(_projectId: number, workItemId: number, userId: number): Promise<void> {
    this.mutations.push(`assign:${String(workItemId)}:${String(userId)}`);
    const target = this.workItems.find((item) => item.id === workItemId);
    if (target === undefined) throw new Error("work item not found");
    target.assigneeIds = [...(target.assigneeIds ?? []), userId];
  }

  async inviteProjectUser(): Promise<{ invitationPending: boolean }> {
    this.mutations.push("inviteProjectUser");
    return { invitationPending: true };
  }

  async listAttachments(projectId: number): Promise<typeof this.sourceAttachments> {
    return projectId === SOURCE_PROJECT_ID ? structuredClone(this.sourceAttachments) : [];
  }

  async getProjectStorage(): Promise<{
    totalSpace: number;
    totalUsedSpace: number;
    projectUsedSpace: number;
    fileLimit: number;
  }> {
    return {
      totalSpace: 50 * 1024 * 1024,
      totalUsedSpace: 0,
      projectUsedSpace: 0,
      fileLimit: 10 * 1024 * 1024,
    };
  }

  async downloadAttachment(input: {
    url: string;
    filename: string;
    expectedSize: number;
    maximumBytes: number;
  }): Promise<Uint8Array> {
    this.lastDownloadMaximumBytes = input.maximumBytes;
    return this.downloadedAttachment;
  }

  async uploadAttachment(
    _projectId: number,
    workItemId: number,
    input: {
      multipartField: string;
      filename: string;
      contentType: string;
      data: Uint8Array;
    },
  ): Promise<{
    id: number;
    workItemId: number;
    name: string;
    downloadUrl: string;
    size: number;
  }> {
    this.mutations.push("uploadAttachment");
    this.uploadedAttachments += 1;
    return {
      id: 700 + this.uploadedAttachments,
      workItemId,
      name: input.filename,
      downloadUrl: "https://example.test/destination",
      size: input.data.byteLength,
    };
  }
}

class VerificationMismatchClient extends FakeImportClient {
  override async listWorkItems(projectId: number): Promise<ApiWorkItem[]> {
    const workItems = await super.listWorkItems(projectId);
    if (
      projectId === TARGET_PROJECT_ID &&
      this.mutations.some((operation) => operation.startsWith("createWorkItem:")) &&
      workItems[0] !== undefined
    ) {
      workItems[0].description = "destination verification mismatch";
    }
    return workItems;
  }
}

describe("importer production safety", () => {
  it("canonicalizes mutation semantics and ignores live-enriched user resolution", () => {
    const original = dataset(2);
    const reordered = reorderObjectProperties(original) as ImportDataset;
    reordered.users[0]!.resolvedEmail = "resolved-live@example.test";
    reordered.users[0]!.destinationUserId = 987_654;
    reordered.workItems.reverse();

    expect(importDatasetMutationSemantics(reordered, false)).toBe(
      importDatasetMutationSemantics(original, false),
    );
  });

  it("performs a dry run with zero remote mutation calls", async () => {
    const client = new FakeImportClient();
    const result = await executeImport(
      dataset(2),
      { execute: false, target: { kind: "existing", projectId: TARGET_PROJECT_ID } },
      { client, stateStore: new MemoryImportStateStore() },
    );

    expect(result.dryRun).toBe(true);
    expect(client.mutations).toEqual([]);
  });

  it("persists and resumes built-in negative destination category IDs", async () => {
    const client = new FakeImportClient();
    client.categories.unshift({ id: -1, name: "User story" });
    const source = dataset();
    source.categories.unshift({ id: -1, name: "User story" });
    source.workItems[0]!.categoryId = -1;
    const stateStore = new MemoryImportStateStore();

    await executeImport(
      source,
      {
        execute: true,
        target: { kind: "existing", projectId: TARGET_PROJECT_ID },
        verify: false,
      },
      { client, stateStore },
    );

    const state = await stateStore.load(ZIP_HASH);
    expect(state?.mappings.categories).toEqual({ "1": 101, "-1": -1 });
    expect(client.workItems[0]?.categoryId).toBe(-1);

    // A second run exercises the normal resume path and must reuse the saved
    // negative mapping without creating another work item.
    await executeImport(
      source,
      {
        execute: true,
        target: { kind: "existing", projectId: TARGET_PROJECT_ID },
        verify: false,
      },
      { client, stateStore },
    );
    expect(client.workItems).toHaveLength(1);
  });

  it("classifies exported fidelity limits without claiming unsupported restoration", async () => {
    const client = new FakeImportClient();
    const source = dataset();
    source.sourceFeatureCounts = { worklogs: 2, designElementTypes: 1 };
    source.workItems[0]!.finalCost = 3;
    source.subtasks.push({
      id: 70,
      workItemId: 1,
      title: "Source-order unknown",
      isCompleted: false,
    });

    const result = await executeImport(
      source,
      { execute: false, target: { kind: "existing", projectId: TARGET_PROJECT_ID } },
      { client, stateStore: new MemoryImportStateStore() },
    );
    const classifications = result.reports.importResult.classifications;

    expect(classifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subject: "source numeric identifiers",
          status: "NOT RESTORABLE THROUGH CURRENT API",
        }),
        expect.objectContaining({
          subject: "final/logged cost",
          status: "NOT RESTORABLE THROUGH CURRENT API",
          sourceCount: 1,
        }),
        expect.objectContaining({
          subject: "work logs",
          status: "NOT RESTORABLE THROUGH CURRENT API",
          sourceCount: 2,
        }),
        expect.objectContaining({
          subject: "design model",
          status: "NOT RESTORABLE THROUGH CURRENT API",
          sourceCount: 1,
        }),
        expect.objectContaining({
          subject: "exact subtask ordering",
          status: "NOT PRESENT IN EXPORT",
        }),
        expect.objectContaining({
          subject: "attachment binaries in export ZIP",
          status: "NOT PRESENT IN EXPORT",
        }),
      ]),
    );
    expect(client.mutations).toEqual([]);
  });

  it("uses independent verification classifications in the execution result", async () => {
    const client = new VerificationMismatchClient();
    const result = await executeImport(
      dataset(),
      {
        execute: true,
        target: { kind: "existing", projectId: TARGET_PROJECT_ID },
        verify: true,
      },
      { client, stateStore: new MemoryImportStateStore() },
    );

    expect(result.reports.verificationReport).toMatchObject({ ok: false });
    expect(result.reports.importResult.classifications).toContainEqual(
      expect.objectContaining({
        subject: "work items",
        status: "UNRESOLVED",
      }),
    );
    expect(result.reports.importResult.classifications).toContainEqual(
      expect.objectContaining({
        subject: "work logs",
        status: "NOT PRESENT IN EXPORT",
      }),
    );
  });

  it("rejects malformed source feature counts before execution", async () => {
    const client = new FakeImportClient();
    const source = dataset();
    source.sourceFeatureCounts = { worklogs: -1, designElementTypes: 0 };

    await expect(
      executeImport(
        source,
        { execute: false, target: { kind: "existing", projectId: TARGET_PROJECT_ID } },
        { client, stateStore: new MemoryImportStateStore() },
      ),
    ).rejects.toThrow("source work-log row count");
    expect(client.mutations).toEqual([]);
  });

  it("rejects a nonempty existing target before mutations", async () => {
    const client = new FakeImportClient();
    client.workItems.push(apiWorkItem(999, "Existing", 0));

    await expect(
      executeImport(
        dataset(),
        { execute: true, target: { kind: "existing", projectId: TARGET_PROJECT_ID }, verify: false },
        { client, stateStore: new MemoryImportStateStore() },
      ),
    ).rejects.toBeInstanceOf(ImportSafetyError);
    expect(client.mutations).toEqual([]);
  });

  it("never permits the source project as the destination", async () => {
    const client = new FakeImportClient();
    await expect(
      executeImport(
        dataset(),
        { execute: true, target: { kind: "existing", projectId: SOURCE_PROJECT_ID }, verify: false },
        { client, stateStore: new MemoryImportStateStore() },
      ),
    ).rejects.toBeInstanceOf(ImportSafetyError);
    expect(client.mutations).toEqual([]);
  });

  it("resumes after 40 saved work items without duplicating them", async () => {
    const client = new FakeImportClient();
    const stateStore = new MemoryImportStateStore();
    client.crashOnCreateCall = 41;
    const source = dataset(45);
    const options = {
      execute: true,
      target: { kind: "existing", projectId: TARGET_PROJECT_ID } as const,
      verify: false,
    };

    await expect(executeImport(source, options, { client, stateStore })).rejects.toThrow(
      "simulated crash",
    );
    const afterCrash = await stateStore.load(ZIP_HASH);
    expect(Object.keys(afterCrash?.mappings.workItems ?? {})).toHaveLength(40);

    client.crashOnCreateCall = undefined;
    await executeImport(source, options, { client, stateStore });

    expect(client.workItems).toHaveLength(45);
    expect(client.createWorkItemCalls).toBe(46);
    expect(new Set(client.workItems.map((item) => item.title)).size).toBe(45);
  });

  it("durably blocks duplicate project creation after an ambiguous response and supports explicit-ID recovery", async () => {
    const directory = await mkdtemp(join(tmpdir(), "hacknplan-create-intent-test-"));
    const statePath = join(directory, "resume.json");
    try {
      const firstClient = new FakeImportClient();
      firstClient.createProjectErrorAfterCommit = new Error(
        "simulated connection loss after project creation",
      );

      await expect(
        executeImport(
          dataset(),
          { execute: true, target: { kind: "create" }, verify: false },
          { client: firstClient, stateStore: new JsonFileImportStateStore(statePath) },
        ),
      ).rejects.toThrow("simulated connection loss");
      expect(firstClient.mutations.filter((value) => value === "createProject")).toHaveLength(1);

      const afterAmbiguousResponse = await readImportStateFile(statePath);
      expect(afterAmbiguousResponse.destinationProjectId).toBeUndefined();
      expect(afterAmbiguousResponse.projectCreationAttempt).toMatchObject({
        projectName: "Source",
        status: "ambiguous",
      });

      // A new executor invocation with a new store instance must fail closed;
      // this models a CLI/UI restart or re-upload using the same state file.
      const restartedClient = new FakeImportClient();
      await expect(
        executeImport(
          dataset(),
          { execute: true, target: { kind: "create" }, verify: false },
          { client: restartedClient, stateStore: new JsonFileImportStateStore(statePath) },
        ),
      ).rejects.toThrow(/ambiguous outcome.*Inspect HacknPlan/iu);
      expect(restartedClient.mutations).not.toContain("createProject");

      // Once the user has inspected HacknPlan and supplies the confirmed ID,
      // bind it atomically and resume without another project-creation POST.
      const recoveryClient = new FakeImportClient();
      await executeImport(
        dataset(),
        {
          execute: true,
          target: { kind: "existing", projectId: TARGET_PROJECT_ID },
          verify: false,
        },
        {
          client: recoveryClient,
          stateStore: new JsonFileImportStateStore(statePath),
        },
      );
      const recovered = await readImportStateFile(statePath);
      expect(recovered.destinationProjectId).toBe(TARGET_PROJECT_ID);
      expect(recovered.mappings.project[String(SOURCE_PROJECT_ID)]).toBe(TARGET_PROJECT_ID);
      expect(recovered.destinationCreatedByImporter).toBe(true);
      expect(recovered.projectCreationAttempt).toBeUndefined();
      expect(recoveryClient.mutations).not.toContain("createProject");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects project or board renames after only the destination project mapping exists", async () => {
    for (const rename of [
      (source: ImportDataset) => {
        source.sourceProject.name = "Changed project name";
      },
      (source: ImportDataset) => {
        source.boards[0]!.name = "Changed board name";
      },
    ]) {
      const client = new FakeImportClient();
      const stateStore = new MemoryImportStateStore();
      const original = dataset();
      const state = createImportState({
        zipHash: original.zipHash,
        sourceProjectId: original.sourceProject.id,
        toolVersion: "test",
        sourceSnapshot: original,
      });
      state.destinationProjectId = TARGET_PROJECT_ID;
      state.destinationCreatedByImporter = true;
      state.mappings.project[String(SOURCE_PROJECT_ID)] = TARGET_PROJECT_ID;
      await stateStore.save(state);
      const changed = structuredClone(original);
      rename(changed);

      await expect(
        executeImport(
          changed,
          { execute: true, target: { kind: "create" }, verify: false },
          { client, stateStore },
        ),
      ).rejects.toThrow("normalized import data differs from the persisted source snapshot");
      expect(client.mutations).toEqual([]);
    }
  });

  it("uses authoritative email before a conflicting unique username", async () => {
    const client = new FakeImportClient();
    client.targetUsers.splice(
      0,
      client.targetUsers.length,
      { id: 331, username: "source-user", email: "different@example.test" },
      { id: 332, username: "someone-else", email: "source@example.test" },
    );

    const result = await executeImport(
      dataset(),
      { execute: false, target: { kind: "existing", projectId: TARGET_PROJECT_ID } },
      { client, stateStore: new MemoryImportStateStore() },
    );

    expect(result.reports.userMapping[0]?.destinationUserId).toBe(332);
  });

  it("does not PATCH-reuse an automatic board when a fresh listing finds work items", async () => {
    const client = new FakeImportClient();
    client.projects.delete(TARGET_PROJECT_ID);
    client.createAutomaticBoard = true;
    client.externalWorkItemOnProjectCreate = true;

    await expect(
      executeImport(
        dataset(),
        { execute: true, target: { kind: "create" }, verify: false },
        { client, stateStore: new MemoryImportStateStore() },
      ),
    ).rejects.toThrow("cannot be reused");
    expect(client.mutations.some((operation) => operation.startsWith("updateBoard:"))).toBe(false);
  });

  it("prefers the live source default board when reusing an automatic board", async () => {
    const client = new FakeImportClient();
    client.projects.delete(TARGET_PROJECT_ID);
    client.createAutomaticBoard = true;
    client.sourceDefaultBoardId = 21;
    const source = dataset();
    source.boards.push({
      id: 21,
      milestoneId: 10,
      name: "Live default",
      description: "",
      info: "",
      startingDate: null,
      dueDate: null,
      closingDate: null,
    });

    await executeImport(
      source,
      { execute: true, target: { kind: "create" }, verify: false },
      { client, stateStore: new MemoryImportStateStore() },
    );

    expect(client.mutations.find((operation) => operation.startsWith("updateBoard:"))).toBe(
      "updateBoard:Live default",
    );
  });

  it("replaces the sole automatic board even when its name already matches", async () => {
    const client = new FakeImportClient();
    client.projects.delete(TARGET_PROJECT_ID);
    client.createAutomaticBoard = true;
    const source = dataset();
    source.boards[0]!.name = "Automatic";
    source.boards[0]!.description = "Must be restored";

    await executeImport(
      source,
      { execute: true, target: { kind: "create" }, verify: false },
      { client, stateStore: new MemoryImportStateStore() },
    );

    expect(client.mutations).toContain("updateBoard:Automatic");
    expect(client.boards[0]).toMatchObject({
      name: "Automatic",
      description: "Must be restored",
      milestoneId: 500,
    });
  });

  it("resumes without duplicating a board after its update committed but its response failed", async () => {
    const client = new FakeImportClient();
    const stateStore = new MemoryImportStateStore();
    client.projects.delete(TARGET_PROJECT_ID);
    client.createAutomaticBoard = true;
    client.updateBoardErrorAfterCommit = new Error("board.boardId must be an integer.");
    const source = dataset();

    await expect(
      executeImport(
        source,
        { execute: true, target: { kind: "create" }, verify: false },
        { client, stateStore },
      ),
    ).rejects.toThrow("board.boardId must be an integer");

    const interrupted = stateStore.states.get(ZIP_HASH);
    expect(interrupted?.destinationProjectId).toBe(TARGET_PROJECT_ID);
    expect(interrupted?.mappings.boards).toEqual({});
    expect(client.boards).toHaveLength(1);
    expect(client.workItems).toHaveLength(0);

    const resumed = await executeImport(
      source,
      { execute: true, target: { kind: "create" }, verify: false },
      { client, stateStore },
    );

    expect(resumed.state?.mappings.boards).toEqual({ "20": 900 });
    expect(client.boards).toHaveLength(1);
    expect(client.workItems).toHaveLength(1);
    expect(client.mutations.filter((operation) => operation === "createProject")).toHaveLength(1);
  });

  it("reapplies a mapped board when its phase is incomplete", async () => {
    const client = new FakeImportClient();
    const stateStore = new MemoryImportStateStore();
    client.projects.delete(TARGET_PROJECT_ID);
    client.createAutomaticBoard = true;
    const source = dataset();

    await executeImport(
      source,
      { execute: true, target: { kind: "create" }, verify: false },
      { client, stateStore },
    );

    const state = stateStore.states.get(ZIP_HASH);
    if (state === undefined) throw new Error("expected saved import state");
    state.completedPhases = state.completedPhases.filter((phase) => phase !== "boards");
    client.boards[0]!.dueDate = "2026-09-25T00:00:00Z";
    const updatesBeforeResume = client.mutations.filter((value) =>
      value.startsWith("updateBoard:"),
    ).length;

    await executeImport(
      source,
      { execute: true, target: { kind: "create" }, verify: false },
      { client, stateStore },
    );

    expect(client.boards).toHaveLength(1);
    expect(client.boards[0]?.dueDate).toBeNull();
    expect(
      client.mutations.filter((value) => value.startsWith("updateBoard:")).length,
    ).toBe(updatesBeforeResume + 1);
  });

  it("gives explicit project-creation configuration precedence over live source values", async () => {
    const client = new FakeImportClient();
    const stateStore = new MemoryImportStateStore();
    client.projects.delete(TARGET_PROJECT_ID);
    const liveSource = client.projects.get(SOURCE_PROJECT_ID)!;
    liveSource.workspaceId = 99;
    liveSource.hoursPerDay = 8;

    await executeImport(
      dataset(),
      {
        execute: true,
        target: { kind: "create" },
        projectCreation: { costMetric: "Hours", hoursPerDay: 6, workspaceId: 44 },
        verify: false,
      },
      { client, stateStore },
    );

    expect(client.lastCreateProjectInput).toMatchObject({
      costMetric: "Hours",
      hoursPerDay: 6,
      workspaceId: 44,
    });
    const completedState = await stateStore.load(ZIP_HASH);
    expect(completedState).toMatchObject({
      destinationProjectId: TARGET_PROJECT_ID,
      destinationCreatedByImporter: true,
    });
    expect(completedState?.projectCreationAttempt).toBeUndefined();
  });

  it("reuses the exported cost metric before the live source value", async () => {
    const client = new FakeImportClient();
    const stateStore = new MemoryImportStateStore();
    client.projects.delete(TARGET_PROJECT_ID);
    const source = dataset();
    source.sourceProject.costMetricId = 1;

    await executeImport(
      source,
      { execute: true, target: { kind: "create" }, verify: false },
      { client, stateStore },
    );

    expect(client.lastCreateProjectInput).toMatchObject({ costMetric: "hours" });
  });

  it("rejects invalid explicit project-creation values before mutation", async () => {
    const client = new FakeImportClient();

    await expect(
      executeImport(
        dataset(),
        {
          execute: true,
          target: { kind: "create" },
          projectCreation: { costMetric: "Points", hoursPerDay: 0, workspaceId: 44 },
          verify: false,
        },
        { client, stateStore: new MemoryImportStateStore() },
      ),
    ).rejects.toThrow("hours per day");
    expect(client.mutations).toEqual([]);
  });

  it("rejects incompatible name-only board reuse before creating work items", async () => {
    const client = new FakeImportClient();
    client.boards.push({
      id: 610,
      name: "Board",
      milestoneId: 999,
      description: "Unrelated board",
      generalInfo: "",
    });

    await expect(
      executeImport(
        dataset(),
        { execute: true, target: { kind: "existing", projectId: TARGET_PROJECT_ID }, verify: false },
        { client, stateStore: new MemoryImportStateStore() },
      ),
    ).rejects.toThrow("refusing name-only reuse");
    expect(client.mutations.some((operation) => operation.startsWith("createWorkItem:"))).toBe(
      false,
    );
  });

  it("appends immutable source metadata only with explicit opt-in", async () => {
    const withoutClient = new FakeImportClient();
    await executeImport(
      dataset(),
      { execute: true, target: { kind: "existing", projectId: TARGET_PROJECT_ID }, verify: false },
      { client: withoutClient, stateStore: new MemoryImportStateStore() },
    );
    expect(withoutClient.workItems[0]?.description).toBe("Keep $1 exactly");

    const withClient = new FakeImportClient();
    await executeImport(
      dataset(),
      {
        execute: true,
        target: { kind: "existing", projectId: TARGET_PROJECT_ID },
        appendSourceMetadata: true,
        verify: false,
      },
      { client: withClient, stateStore: new MemoryImportStateStore() },
    );
    expect(withClient.workItems[0]?.description).toContain("Keep $1 exactly");
    expect(withClient.workItems[0]?.description).toContain(
      "HacknPlan source metadata (immutable)",
    );
    expect(withClient.workItems[0]?.description).toContain("CreationDate: 2020-01-01 09:00:00");
  });

  it("does not duplicate a visible pending invitation or map it for assignment", async () => {
    const client = new FakeImportClient();
    client.targetUsers.splice(0, client.targetUsers.length, {
      id: 333,
      username: "source-user",
      email: "source@example.test",
      invitationPending: true,
    });

    const result = await executeImport(
      dataset(),
      {
        execute: true,
        target: { kind: "existing", projectId: TARGET_PROJECT_ID },
        inviteUsers: true,
        verify: false,
      },
      { client, stateStore: new MemoryImportStateStore() },
    );

    expect(client.mutations).not.toContain("inviteProjectUser");
    expect(result.reports.userMapping[0]).toMatchObject({
      destinationUserId: null,
      status: "pending",
    });
    expect(result.reports.unresolvedAssignments).toHaveLength(1);
  });

  it("skips upload on downloaded attachment size mismatch and defaults to 5 MiB", async () => {
    const client = new FakeImportClient();
    client.sourceAttachments.push({
      id: 8,
      workItemId: 1,
      name: "proof.png",
      downloadUrl: "https://example.test/proof.png",
      size: 4,
    });

    const result = await executeImport(
      dataset(),
      {
        execute: true,
        target: { kind: "existing", projectId: TARGET_PROJECT_ID },
        copyAttachmentsFromSource: true,
        attachmentMultipartField: "file",
        verify: false,
      },
      { client, stateStore: new MemoryImportStateStore() },
    );

    expect(client.lastDownloadMaximumBytes).toBe(5 * 1024 * 1024);
    expect(client.uploadedAttachments).toBe(0);
    expect(result.reports.importResult.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "ATTACHMENT_SIZE_MISMATCH" }),
      ]),
    );
  });

  it("rejects offset-less date-times before any API access", async () => {
    const client = new FakeImportClient();
    const source = dataset();
    source.milestones[0]!.startingDate = "2026-08-25T12:00:00";

    await expect(
      executeImport(
        source,
        { execute: false, target: { kind: "existing", projectId: TARGET_PROJECT_ID } },
        { client, stateStore: new MemoryImportStateStore() },
      ),
    ).rejects.toThrow("--source-timezone");
    expect(client.mutations).toEqual([]);
  });
});

function reorderObjectProperties(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => reorderObjectProperties(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .reverse()
        .map(([key, item]) => [key, reorderObjectProperties(item)]),
    );
  }
  return value;
}

function dataset(workItemCount = 1): ImportDataset {
  return {
    zipHash: ZIP_HASH,
    sourceProject: { id: SOURCE_PROJECT_ID, name: "Source", description: "Description", info: "Info", creationDate: "2020-01-01 09:00:00" },
    milestones: [{ id: 10, name: "Milestone", info: "Info", startingDate: null, dueDate: null, closingDate: null }],
    boards: [{ id: 20, milestoneId: 10, name: "Board", description: "", info: "", startingDate: null, dueDate: null, closingDate: null }],
    users: [{ id: 30, username: "source-user", fullName: "Source User", isActive: true, isAdmin: false }],
    categories: [{ id: 1, name: "Programming" }],
    stages: [{ id: 1, name: "Planned", status: 1, isUnblocker: false }],
    importanceLevels: [{ id: 1, name: "Normal" }],
    workItems: Array.from({ length: workItemCount }, (_, index) => ({
      id: index + 1,
      title: `Task ${String(index + 1)}`,
      description: index === 0 ? "Keep $1 exactly" : "",
      creatorUserId: 30,
      boardId: 20,
      categoryId: 1,
      stageId: 1,
      importanceLevelId: 1,
      estimatedCost: 0,
      finalCost: 0,
      startingDate: null,
      dueDate: null,
      isStory: false,
      parentUserStoryId: null,
      creationDate: "2020-01-01 09:00:00",
      updateDate: null,
      completionDate: null,
    })),
    assignments: workItemCount === 0 ? [] : [{ workItemId: 1, userId: 30 }],
    subtasks: [],
    tags: [],
    workItemTags: [],
    dependencies: [],
    attachmentPlaceholders: workItemCount === 0 ? [] : [{ workItemId: 1, tokens: ["$1"] }],
  };
}

function apiWorkItem(id: number, title: string, boardId: number): ApiWorkItem {
  return {
    id,
    title,
    description: "",
    boardId,
    categoryId: 101,
    stageId: 201,
    importanceLevelId: 301,
    estimatedCost: 0,
    finalCost: 0,
    isStory: false,
    parentUserStoryId: null,
    assigneeIds: [],
  };
}

function boardFromInput(id: number, input: CreateBoardInput): ApiBoard {
  return {
    id,
    name: input.name,
    milestoneId: input.milestoneId ?? null,
    description: input.description,
    generalInfo: input.generalInfo,
    startingDate: input.startingDate ?? null,
    dueDate: input.dueDate ?? null,
    workItemCount: 0,
  };
}
