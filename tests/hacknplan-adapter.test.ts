import { describe, expect, it, vi } from "vitest";

import { HacknPlanClient } from "../src/hacknplan/client.js";
import type {
  Board,
  Milestone,
  Project,
  ProjectCategory,
  ProjectImportanceLevel,
  ProjectStage,
  ProjectTag,
  ProjectUser,
  User,
  WorkItem,
  WorkItemAttachment,
  WorkItemSubTask,
} from "../src/hacknplan/types.js";
import { ImportSafetyError } from "../src/importer/errors.js";
import { HacknPlanImportAdapter } from "../src/importer/hacknplan-adapter.js";

const ISO = "2026-01-01T00:00:00Z";
const LATER = "2026-02-01T00:00:00Z";

function clientStub(methods: object): HacknPlanClient {
  return methods as unknown as HacknPlanClient;
}

function user(id: number): User {
  return {
    id,
    username: `user-${String(id)}`,
    email: `user-${String(id)}@example.invalid`,
    name: `User ${String(id)}`,
    creationDate: ISO,
  };
}

function projectFixture(overrides: Partial<Project> = {}): Project {
  return {
    id: 10,
    workspaceId: 5,
    name: "Destination",
    description: "Description",
    generalInfo: "General info",
    creationDate: ISO,
    owner: user(1),
    costMetric: "hours",
    isDemo: false,
    hoursPerDay: 7.5,
    moduleConfig: {} as Project["moduleConfig"],
    defaultBoardId: 20,
    ...overrides,
  };
}

function milestoneFixture(overrides: Partial<Milestone> = {}): Milestone {
  return {
    projectId: 10,
    milestoneId: 11,
    name: "Release",
    generalInfo: "Feature complete",
    startDate: ISO,
    dueDate: LATER,
    creationDate: ISO,
    ...overrides,
  };
}

function boardFixture(overrides: Partial<Board> = {}): Board {
  return {
    projectId: 10,
    boardId: 20,
    milestoneId: 11,
    name: "Main board",
    description: "Board description",
    generalInfo: "Board info",
    startDate: ISO,
    dueDate: LATER,
    creationDate: ISO,
    isDefault: true,
    ...overrides,
  };
}

function categoryFixture(): ProjectCategory {
  return {
    projectId: 10,
    categoryId: 30,
    name: "Programming",
    creationDate: ISO,
  };
}

function stageFixture(): ProjectStage {
  return {
    projectId: 10,
    stageId: 31,
    name: "In progress",
    status: "2",
    isUnblocker: false,
    creationDate: ISO,
  };
}

function importanceFixture(): ProjectImportanceLevel {
  return {
    projectId: 10,
    importanceLevelId: 32,
    name: "High",
    creationDate: ISO,
  };
}

function tagFixture(): ProjectTag {
  return {
    projectId: 10,
    tagId: 33,
    name: "Backend",
    displayIconOnly: false,
    creationDate: ISO,
  };
}

function projectUserFixture(id = 44): ProjectUser {
  return {
    projectId: 10,
    user: user(id),
    isAdmin: true,
    isGuest: false,
    isActive: true,
    creationDate: ISO,
    permissions: {},
  };
}

function workItemFixture(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    projectId: 10,
    workItemId: 90,
    parentStoryId: null,
    isStory: true,
    title: "Nested response",
    description: "Keep formatting exactly",
    category: categoryFixture(),
    stage: stageFixture(),
    estimatedCost: 13,
    loggedCost: 8,
    startDate: ISO,
    dueDate: null,
    creationDate: ISO,
    board: boardFixture(),
    assignedUsers: [projectUserFixture()],
    tags: [tagFixture()],
    importanceLevel: importanceFixture(),
    ...overrides,
  };
}

function subtaskFixture(id: number, overrides: Partial<WorkItemSubTask> = {}): WorkItemSubTask {
  return {
    projectId: 10,
    workItemId: 90,
    subTaskId: id,
    title: `Subtask ${String(id)}`,
    isCompleted: false,
    index: id,
    creationDate: ISO,
    ...overrides,
  };
}

function attachmentFixture(isCardPicture = false): WorkItemAttachment {
  return {
    projectId: 10,
    workItemId: 90,
    attachmentId: 70,
    file: {
      projectId: 10,
      fileId: 71,
      name: "evidence.bin",
      url: "https://api.test/files/evidence.bin",
      size: 3,
      isImage: false,
      creationDate: ISO,
    },
    isCardPicture,
    creationDate: ISO,
  };
}

describe("HacknPlanImportAdapter response mappings", () => {
  it("preserves HacknPlan's negative IDs for built-in categories", async () => {
    const adapter = new HacknPlanImportAdapter(
      clientStub({
        listProjectCategories: vi.fn(async () => [
          { ...categoryFixture(), categoryId: -1, name: "User story" },
        ]),
      }),
    );

    await expect(adapter.listCategories(10)).resolves.toEqual([
      { id: -1, name: "User story" },
    ]);
  });

  it("carries authoritative project, date, user, and nested work-item fields", async () => {
    const adapter = new HacknPlanImportAdapter(
      clientStub({
        getProject: vi.fn(async () => projectFixture()),
        listMilestones: vi.fn(async () => [milestoneFixture()]),
        listBoards: vi.fn(async () => [boardFixture()]),
        listAllWorkItems: vi.fn(async () => [workItemFixture()]),
        listProjectUsers: vi.fn(async () => [projectUserFixture()]),
      }),
    );

    await expect(adapter.getProject(10)).resolves.toEqual({
      id: 10,
      name: "Destination",
      description: "Description",
      generalInfo: "General info",
      costMetric: "hours",
      hoursPerDay: 7.5,
      workspaceId: 5,
      defaultBoardId: 20,
    });
    await expect(adapter.listMilestones(10)).resolves.toEqual([
      {
        id: 11,
        name: "Release",
        generalInfo: "Feature complete",
        startingDate: ISO,
        dueDate: LATER,
      },
    ]);
    await expect(adapter.listBoards(10)).resolves.toEqual([
      {
        id: 20,
        name: "Main board",
        milestoneId: 11,
        description: "Board description",
        generalInfo: "Board info",
        isDefault: true,
        startingDate: ISO,
        dueDate: LATER,
      },
    ]);
    await expect(adapter.listProjectUsers(10)).resolves.toEqual([
      {
        id: 44,
        username: "user-44",
        fullName: "User 44",
        email: "user-44@example.invalid",
        isAdmin: true,
      },
    ]);
    await expect(adapter.listWorkItems(10)).resolves.toEqual([
      {
        id: 90,
        title: "Nested response",
        description: "Keep formatting exactly",
        boardId: 20,
        categoryId: 30,
        stageId: 31,
        importanceLevelId: 32,
        estimatedCost: 13,
        finalCost: 8,
        startingDate: ISO,
        dueDate: null,
        isStory: true,
        parentUserStoryId: null,
        assigneeIds: [44],
      },
    ]);
  });

  it("keeps backlog and absent nested values explicit without inventing IDs", async () => {
    const bareWorkItem: WorkItem = {
      projectId: 10,
      workItemId: 90,
      isStory: true,
      title: "Nested response",
      description: "Keep formatting exactly",
      category: null,
      stage: null,
      estimatedCost: 13,
      creationDate: ISO,
      board: null,
      importanceLevel: null,
    };
    const adapter = new HacknPlanImportAdapter(
      clientStub({
        listAllWorkItems: vi.fn(async () => [bareWorkItem]),
      }),
    );

    await expect(adapter.listWorkItems(10)).resolves.toEqual([
      {
        id: 90,
        title: "Nested response",
        description: "Keep formatting exactly",
        boardId: 0,
        estimatedCost: 13,
        isStory: true,
      },
    ]);
  });
});

describe("HacknPlanImportAdapter request mappings", () => {
  it("translates importer names into the live v0 create and patch payloads", async () => {
    const createProject = vi.fn(async () => projectFixture());
    const createMilestone = vi.fn(async () => milestoneFixture());
    const createBoard = vi.fn(async () => boardFixture());
    const createWorkItem = vi.fn(async () => workItemFixture());
    const patchWorkItem = vi.fn(async () => undefined);
    const adapter = new HacknPlanImportAdapter(
      clientStub({ createProject, createMilestone, createBoard, createWorkItem, patchWorkItem }),
    );

    await adapter.createProject({
      name: "Imported",
      description: "Description",
      generalInfo: "Info",
      costMetric: "hours",
      hoursPerDay: 8,
      workspaceId: 5,
    });
    await adapter.createMilestone(10, {
      name: "Release",
      generalInfo: "Info",
      startingDate: ISO,
      dueDate: LATER,
    });
    await adapter.createBoard(10, {
      name: "Board",
      description: "Description",
      generalInfo: "Info",
      startingDate: ISO,
      dueDate: LATER,
      milestoneId: 11,
    });
    await adapter.createWorkItem(10, {
      title: "Task",
      description: "Description",
      boardId: 0,
      categoryId: 30,
      importanceLevelId: 32,
      estimatedCost: 5,
      startingDate: ISO,
      dueDate: LATER,
      isStory: false,
    });
    await adapter.patchWorkItem(10, 90, { stageId: 31, parentUserStoryId: 80 });

    expect(createProject).toHaveBeenCalledWith({
      name: "Imported",
      description: "Description",
      generalInfo: "Info",
      costMetric: "hours",
      hoursPerDay: 8,
      workspaceId: 5,
    });
    expect(createMilestone).toHaveBeenCalledWith(10, {
      name: "Release",
      generalInfo: "Info",
      startDate: ISO,
      dueDate: LATER,
    });
    expect(createBoard).toHaveBeenCalledWith(10, {
      name: "Board",
      description: "Description",
      generalInfo: "Info",
      startDate: ISO,
      dueDate: LATER,
      milestoneId: 11,
    });
    expect(createWorkItem).toHaveBeenCalledWith(10, {
      title: "Task",
      description: "Description",
      boardId: 0,
      categoryId: 30,
      importanceLevelId: 32,
      estimatedCost: 5,
      isStory: false,
      startDate: ISO,
      dueDate: LATER,
    });
    expect(patchWorkItem).toHaveBeenCalledWith(10, 90, {
      stageId: 31,
      parentId: 80,
    });
  });

  it("uses full board replacement and omits source-null optional fields", async () => {
    const updateBoard = vi.fn(async () =>
      boardFixture({ milestoneId: null, startDate: null, dueDate: null }),
    );
    const adapter = new HacknPlanImportAdapter(clientStub({ updateBoard }));

    await adapter.updateBoard(10, 20, {
      name: "Board",
      description: "",
      generalInfo: "",
      milestoneId: null,
      startingDate: null,
      dueDate: null,
    });

    expect(updateBoard).toHaveBeenCalledWith(10, 20, {
      name: "Board",
      description: "",
      generalInfo: "",
    });
  });

  it("refuses stage creation because v0 does not define the accepted status values", async () => {
    const createProjectStage = vi.fn(async () => stageFixture());
    const adapter = new HacknPlanImportAdapter(clientStub({ createProjectStage }));

    await expect(adapter.createStage(10, { name: "Testing", status: 2 })).rejects.toBeInstanceOf(
      ImportSafetyError,
    );
    await expect(
      adapter.createStage(10, { name: "Testing", status: 2, isUnblocker: false }),
    ).rejects.toThrow(/does not define the accepted status values/iu);
    expect(createProjectStage).not.toHaveBeenCalled();
  });

  it("uses primitive relation operations and resolves a newly created subtask", async () => {
    const assignWorkItemUser = vi.fn(async () => undefined);
    const assignWorkItemTag = vi.fn(async () => undefined);
    const createWorkItemDependency = vi.fn(async () => undefined);
    const before = subtaskFixture(1);
    const created = subtaskFixture(2, { title: "New" });
    const listWorkItemSubTasks = vi
      .fn()
      .mockResolvedValueOnce([before])
      .mockResolvedValueOnce([
        before,
        subtaskFixture(2, { title: "New", isCompleted: true, index: 4 }),
      ]);
    const createWorkItemSubTask = vi.fn(async () => [before, created]);
    const patchWorkItemSubTask = vi.fn(async () => undefined);
    const adapter = new HacknPlanImportAdapter(
      clientStub({
        assignWorkItemUser,
        assignWorkItemTag,
        createWorkItemDependency,
        listWorkItemSubTasks,
        createWorkItemSubTask,
        patchWorkItemSubTask,
      }),
    );

    await adapter.addWorkItemAssignee(10, 90, 44);
    await adapter.addWorkItemTag(10, 90, 33);
    await adapter.addDependency(10, 90, 89);
    await expect(
      adapter.createSubtask(10, 90, { title: "New", isCompleted: true, order: 4 }),
    ).resolves.toEqual({ id: 2, workItemId: 90, title: "New", isCompleted: true });

    expect(assignWorkItemUser).toHaveBeenCalledWith(10, 90, 44);
    expect(assignWorkItemTag).toHaveBeenCalledWith(10, 90, 33);
    expect(createWorkItemDependency).toHaveBeenCalledWith(10, 90, 89);
    expect(createWorkItemSubTask).toHaveBeenCalledWith(10, 90, "New");
    expect(patchWorkItemSubTask).toHaveBeenCalledWith(10, 90, 2, {
      isCompleted: true,
      index: 4,
    });
  });
});

describe("HacknPlanImportAdapter invitations and attachments", () => {
  it("distinguishes a pending invitation from an immediately added member", async () => {
    const addProjectUser = vi
      .fn()
      .mockResolvedValueOnce({ kind: "invitation-sent" })
      .mockResolvedValueOnce({ kind: "user-added", user: projectUserFixture(45) });
    const adapter = new HacknPlanImportAdapter(clientStub({ addProjectUser }));

    await expect(
      adapter.inviteProjectUser(10, { email: "pending@example.invalid", isAdmin: false }),
    ).resolves.toEqual({ invitationPending: true, email: "pending@example.invalid" });
    await expect(
      adapter.inviteProjectUser(10, { email: "user-45@example.invalid", isAdmin: true }),
    ).resolves.toEqual({
      id: 45,
      invitationPending: false,
      email: "user-45@example.invalid",
    });
    expect(addProjectUser).toHaveBeenNthCalledWith(1, 10, {
      email: "pending@example.invalid",
      isAdmin: false,
      isGuest: false,
    });
  });

  it("maps attachment metadata and never forwards the API key through the adapter", async () => {
    const listAllWorkItemAttachments = vi.fn(async () => [attachmentFixture()]);
    const downloadAttachmentFile = vi.fn(async () => ({
      blob: new Blob([new Uint8Array([1, 2, 3])]),
      fileName: "evidence.bin",
      contentType: "application/octet-stream",
      size: 3,
      sourceOrigin: "https://api.test",
    }));
    const adapter = new HacknPlanImportAdapter(
      clientStub({ listAllWorkItemAttachments, downloadAttachmentFile }),
    );

    await expect(adapter.listAttachments(10, 90)).resolves.toEqual([
      {
        id: 70,
        workItemId: 90,
        name: "evidence.bin",
        downloadUrl: "https://api.test/files/evidence.bin",
        size: 3,
        isCardPicture: false,
      },
    ]);
    await expect(
      adapter.downloadAttachment({
        url: "https://api.test/files/evidence.bin?signature=sensitive",
        filename: "evidence.bin",
        expectedSize: 3,
        maximumBytes: 1024,
      }),
    ).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(downloadAttachmentFile).toHaveBeenCalledWith(
      {
        url: "https://api.test/files/evidence.bin?signature=sensitive",
        name: "evidence.bin",
        size: 3,
      },
      { expectedSize: 3, maxBytes: 1024 },
    );
  });

  it("exposes project storage limits for attachment preflight", async () => {
    const getProjectStorage = vi.fn(async () => ({
      projectId: 10,
      totalSpace: 10_000,
      totalUsedSpace: 4_000,
      projectUsedSpace: 2_000,
      fileLimit: 5_000,
    }));
    const adapter = new HacknPlanImportAdapter(clientStub({ getProjectStorage }));

    await expect(adapter.getProjectStorage(10)).resolves.toEqual({
      totalSpace: 10_000,
      totalUsedSpace: 4_000,
      projectUsedSpace: 2_000,
      fileLimit: 5_000,
    });
    expect(getProjectStorage).toHaveBeenCalledWith(10);
  });

  it("copies any SharedArrayBuffer-backed bytes into a safe BlobPart before upload", async () => {
    let uploadedBytes: Uint8Array | undefined;
    const uploadWorkItemAttachment = vi.fn(
      async (_projectId, _workItemId, file: Blob, fileName: string, options) => {
        uploadedBytes = new Uint8Array(await file.arrayBuffer());
        expect(file.type).toBe("application/octet-stream");
        expect(fileName).toBe("evidence.bin");
        expect(options).toEqual({ multipartPartName: "verified-file-field" });
        return attachmentFixture(false);
      },
    );
    const ensureWorkItemAttachmentIsCardPicture = vi.fn(async () => attachmentFixture(true));
    const adapter = new HacknPlanImportAdapter(
      clientStub({ uploadWorkItemAttachment, ensureWorkItemAttachmentIsCardPicture }),
    );
    const data = new Uint8Array(new SharedArrayBuffer(3));
    data.set([1, 2, 3]);

    await expect(
      adapter.uploadAttachment(10, 90, {
        multipartField: "verified-file-field",
        filename: "evidence.bin",
        contentType: "application/octet-stream",
        data,
        isCardPicture: true,
      }),
    ).resolves.toMatchObject({ id: 70, isCardPicture: true });
    expect(uploadedBytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(ensureWorkItemAttachmentIsCardPicture).toHaveBeenCalledWith(10, 90, 70);
  });

  it("exposes no destructive operation", () => {
    const names = Object.getOwnPropertyNames(HacknPlanImportAdapter.prototype);
    expect(names.some((name) => /delete|remove|unassign|clear/iu.test(name))).toBe(false);
  });
});
