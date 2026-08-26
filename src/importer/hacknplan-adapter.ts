import { HacknPlanClient } from "../hacknplan/client.js";
import type {
  Board,
  Milestone,
  Project,
  ProjectCategory,
  ProjectImportanceLevel,
  ProjectStage,
  ProjectTag,
  ProjectUser,
  WorkItem,
  WorkItemAttachment,
  WorkItemSubTask,
} from "../hacknplan/types.js";
import { ImportSafetyError, StateConsistencyError } from "./errors.js";
import type {
  ApiAttachment,
  ApiBoard,
  ApiMilestone,
  ApiNamedValue,
  ApiProject,
  ApiProjectStorage,
  ApiProjectUser,
  ApiSubtask,
  ApiWorkItem,
  CreateBoardInput,
  CreateMilestoneInput,
  CreateProjectInput,
  CreateWorkItemInput,
  ImportClient,
  PatchWorkItemInput,
} from "./types.js";

/** Adapts the strongly typed HTTP client to the execution engine's narrow port. */
export class HacknPlanImportAdapter implements ImportClient {
  constructor(readonly client: HacknPlanClient) {}

  async getProject(projectId: number): Promise<ApiProject> {
    return project(await this.client.getProject(projectId));
  }

  async listMilestones(projectId: number): Promise<ApiMilestone[]> {
    return (await this.client.listMilestones(projectId, { includeClosed: true })).map(milestone);
  }

  async listBoards(projectId: number): Promise<ApiBoard[]> {
    return (await this.client.listBoards(projectId, { includeClosed: true })).map(board);
  }

  async listWorkItems(projectId: number): Promise<ApiWorkItem[]> {
    return (await this.client.listAllWorkItems(projectId)).map(workItem);
  }

  async listProjectUsers(projectId: number): Promise<ApiProjectUser[]> {
    return (
      await this.client.listProjectUsers(projectId, {
        includeInactive: true,
        includeGuests: true,
      })
    ).map(projectUser);
  }

  async listCategories(projectId: number): Promise<ApiNamedValue[]> {
    return (await this.client.listProjectCategories(projectId)).map(category);
  }

  async listStages(projectId: number): Promise<ApiNamedValue[]> {
    return (await this.client.listProjectStages(projectId)).map(stage);
  }

  async listImportanceLevels(projectId: number): Promise<ApiNamedValue[]> {
    return (await this.client.listProjectImportanceLevels(projectId)).map(importance);
  }

  async listTags(projectId: number): Promise<ApiNamedValue[]> {
    return (await this.client.listProjectTags(projectId)).map(tag);
  }

  async listSubtasks(projectId: number): Promise<ApiSubtask[]> {
    const result: ApiSubtask[] = [];
    for (const item of await this.client.listAllWorkItems(projectId)) {
      const subtasks = await this.client.listWorkItemSubTasks(projectId, item.workItemId);
      result.push(...subtasks.map(subtask));
    }
    return result;
  }

  async listAttachments(projectId: number, workItemId: number): Promise<ApiAttachment[]> {
    return (await this.client.listAllWorkItemAttachments(projectId, workItemId)).map(attachment);
  }

  async getProjectStorage(projectId: number): Promise<ApiProjectStorage> {
    const storage = await this.client.getProjectStorage(projectId);
    return {
      totalSpace: storage.totalSpace,
      totalUsedSpace: storage.totalUsedSpace,
      projectUsedSpace: storage.projectUsedSpace,
      fileLimit: storage.fileLimit,
    };
  }

  async createProject(input: CreateProjectInput): Promise<ApiProject> {
    return project(
      await this.client.createProject({
        name: input.name,
        description: input.description,
        generalInfo: input.generalInfo,
        costMetric: input.costMetric,
        ...(input.hoursPerDay === undefined ? {} : { hoursPerDay: input.hoursPerDay }),
        ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
      }),
    );
  }

  async createMilestone(
    projectId: number,
    input: CreateMilestoneInput,
  ): Promise<ApiMilestone> {
    return milestone(
      await this.client.createMilestone(projectId, {
        name: input.name,
        generalInfo: input.generalInfo,
        ...(input.startingDate === undefined ? {} : { startDate: input.startingDate }),
        ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
      }),
    );
  }

  async createBoard(projectId: number, input: CreateBoardInput): Promise<ApiBoard> {
    return board(await this.client.createBoard(projectId, boardValues(input)));
  }

  async patchBoard(
    projectId: number,
    boardId: number,
    input: CreateBoardInput,
  ): Promise<ApiBoard> {
    return board(await this.client.patchBoard(projectId, boardId, boardValues(input)));
  }

  async createWorkItem(projectId: number, input: CreateWorkItemInput): Promise<ApiWorkItem> {
    return workItem(
      await this.client.createWorkItem(projectId, {
        title: input.title,
        description: input.description,
        boardId: input.boardId,
        categoryId: input.categoryId,
        importanceLevelId: input.importanceLevelId,
        estimatedCost: input.estimatedCost,
        isStory: input.isStory,
        ...(input.startingDate === undefined ? {} : { startDate: input.startingDate }),
        ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
      }),
    );
  }

  async patchWorkItem(
    projectId: number,
    workItemId: number,
    input: PatchWorkItemInput,
  ): Promise<void> {
    await this.client.patchWorkItem(projectId, workItemId, {
      ...(input.stageId === undefined ? {} : { stageId: input.stageId }),
      ...(input.parentUserStoryId === undefined
        ? {}
        : { parentId: input.parentUserStoryId }),
    });
  }

  async addWorkItemAssignee(
    projectId: number,
    workItemId: number,
    userId: number,
  ): Promise<void> {
    await this.client.assignWorkItemUser(projectId, workItemId, userId);
  }

  async inviteProjectUser(
    projectId: number,
    input: { email: string; isAdmin: boolean },
  ): Promise<{ id?: number; invitationPending?: boolean; email?: string }> {
    const result = await this.client.addProjectUser(projectId, {
      email: input.email,
      isAdmin: input.isAdmin,
      isGuest: false,
    });
    if (result.kind === "invitation-sent") {
      return { invitationPending: true, email: input.email };
    }
    return {
      id: result.user.user.id,
      invitationPending: false,
      email: result.user.user.email,
    };
  }

  async createCategory(projectId: number, input: { name: string }): Promise<ApiNamedValue> {
    return category(await this.client.createProjectCategory(projectId, input));
  }

  async createStage(
    _projectId: number,
    _input: { name: string; status?: number; isUnblocker?: boolean },
  ): Promise<ApiNamedValue> {
    throw new ImportSafetyError(
      "Refusing to create a HacknPlan stage because the v0 Swagger does not define the accepted status values",
    );
  }

  async createImportanceLevel(
    projectId: number,
    input: { name: string },
  ): Promise<ApiNamedValue> {
    return importance(await this.client.createProjectImportanceLevel(projectId, input));
  }

  async createTag(projectId: number, input: { name: string }): Promise<ApiNamedValue> {
    return tag(
      await this.client.createProjectTag(projectId, {
        name: input.name,
        displayIconOnly: false,
      }),
    );
  }

  async addWorkItemTag(projectId: number, workItemId: number, tagId: number): Promise<void> {
    await this.client.assignWorkItemTag(projectId, workItemId, tagId);
  }

  async createSubtask(
    projectId: number,
    workItemId: number,
    input: { title: string; isCompleted: boolean; order?: number },
  ): Promise<ApiSubtask> {
    const before = new Set(
      (await this.client.listWorkItemSubTasks(projectId, workItemId)).map(
        (item) => item.subTaskId,
      ),
    );
    const after = await this.client.createWorkItemSubTask(projectId, workItemId, input.title);
    const created = after.filter((item) => !before.has(item.subTaskId));
    if (created.length !== 1 || created[0] === undefined) {
      throw new StateConsistencyError(
        "Subtask creation response did not identify exactly one new subtask",
      );
    }
    let final = created[0];
    if (input.isCompleted || input.order !== undefined) {
      await this.client.patchWorkItemSubTask(
        projectId,
        workItemId,
        created[0].subTaskId,
        {
          isCompleted: input.isCompleted,
          ...(input.order === undefined ? {} : { index: input.order }),
        },
      );
      const refreshed = (await this.client.listWorkItemSubTasks(projectId, workItemId)).filter(
        (item) => item.subTaskId === final.subTaskId,
      );
      if (refreshed.length !== 1 || refreshed[0] === undefined) {
        throw new StateConsistencyError(
          "The patched subtask could not be re-read uniquely from HacknPlan",
        );
      }
      final = refreshed[0];
    }
    return subtask(final);
  }

  async addDependency(
    projectId: number,
    workItemId: number,
    dependencyWorkItemId: number,
  ): Promise<void> {
    await this.client.createWorkItemDependency(projectId, workItemId, dependencyWorkItemId);
  }

  async downloadAttachment(input: {
    url: string;
    filename: string;
    expectedSize: number;
    maximumBytes: number;
  }): Promise<Uint8Array> {
    const downloaded = await this.client.downloadAttachmentFile(
      { url: input.url, name: input.filename, size: input.expectedSize },
      { expectedSize: input.expectedSize, maxBytes: input.maximumBytes },
    );
    return new Uint8Array(await downloaded.blob.arrayBuffer());
  }

  async uploadAttachment(
    projectId: number,
    workItemId: number,
    input: {
      multipartField: string;
      filename: string;
      contentType: string;
      data: Uint8Array;
      isCardPicture?: boolean;
    },
  ): Promise<ApiAttachment> {
    // Uint8Array's backing store can be a SharedArrayBuffer, which is not a
    // valid DOM BlobPart. Copy into a fresh ArrayBuffer-backed view first.
    const attachmentBytes = new Uint8Array(input.data.byteLength);
    attachmentBytes.set(input.data);
    let result = await this.client.uploadWorkItemAttachment(
      projectId,
      workItemId,
      new Blob([attachmentBytes], { type: input.contentType }),
      input.filename,
      { multipartPartName: input.multipartField },
    );
    if (input.isCardPicture === true) {
      result = await this.client.ensureWorkItemAttachmentIsCardPicture(
        projectId,
        workItemId,
        result.attachmentId,
      );
    }
    return attachment(result);
  }
}

function project(value: Project): ApiProject {
  return {
    id: value.id,
    name: value.name,
    costMetric: value.costMetric,
    workspaceId: value.workspaceId,
    ...(value.description == null ? {} : { description: value.description }),
    ...(value.generalInfo == null ? {} : { generalInfo: value.generalInfo }),
    ...(value.hoursPerDay == null ? {} : { hoursPerDay: value.hoursPerDay }),
    ...(value.defaultBoardId === undefined ? {} : { defaultBoardId: value.defaultBoardId }),
  };
}

function milestone(value: Milestone): ApiMilestone {
  return {
    id: value.milestoneId,
    name: value.name,
    ...(value.generalInfo == null ? {} : { generalInfo: value.generalInfo }),
    ...(value.startDate === undefined ? {} : { startingDate: value.startDate }),
    ...(value.dueDate === undefined ? {} : { dueDate: value.dueDate }),
  };
}

function board(value: Board): ApiBoard {
  return {
    id: value.boardId,
    name: value.name,
    ...(value.milestoneId === undefined ? {} : { milestoneId: value.milestoneId }),
    ...(value.description == null ? {} : { description: value.description }),
    ...(value.generalInfo == null ? {} : { generalInfo: value.generalInfo }),
    ...(value.isDefault == null ? {} : { isDefault: value.isDefault }),
    ...(value.startDate === undefined ? {} : { startingDate: value.startDate }),
    ...(value.dueDate === undefined ? {} : { dueDate: value.dueDate }),
  };
}

function projectUser(value: ProjectUser): ApiProjectUser {
  return {
    id: value.user.id,
    username: value.user.username,
    fullName: value.user.name,
    email: value.user.email,
    isAdmin: value.isAdmin,
  };
}

function category(value: ProjectCategory): ApiNamedValue {
  return { id: value.categoryId, name: value.name };
}

function stage(value: ProjectStage): ApiNamedValue {
  return { id: value.stageId, name: value.name };
}

function importance(value: ProjectImportanceLevel): ApiNamedValue {
  return { id: value.importanceLevelId, name: value.name };
}

function tag(value: ProjectTag): ApiNamedValue {
  return { id: value.tagId, name: value.name };
}

function workItem(value: WorkItem): ApiWorkItem {
  return {
    id: value.workItemId,
    title: value.title,
    description: value.description ?? "",
    boardId: value.board?.boardId ?? 0,
    ...(value.category == null ? {} : { categoryId: value.category.categoryId }),
    ...(value.stage == null ? {} : { stageId: value.stage.stageId }),
    ...(value.importanceLevel == null
      ? {}
      : { importanceLevelId: value.importanceLevel.importanceLevelId }),
    estimatedCost: value.estimatedCost,
    isStory: value.isStory,
    ...(value.loggedCost == null ? {} : { finalCost: value.loggedCost }),
    ...(value.startDate === undefined ? {} : { startingDate: value.startDate }),
    ...(value.dueDate === undefined ? {} : { dueDate: value.dueDate }),
    ...(value.parentStoryId === undefined
      ? {}
      : { parentUserStoryId: value.parentStoryId }),
    ...(value.assignedUsers == null
      ? {}
      : { assigneeIds: value.assignedUsers.map((user) => user.user.id) }),
  };
}

function subtask(value: WorkItemSubTask): ApiSubtask {
  return {
    id: value.subTaskId,
    workItemId: value.workItemId,
    title: value.title,
    isCompleted: value.isCompleted,
  };
}

function attachment(value: WorkItemAttachment): ApiAttachment {
  return {
    id: value.attachmentId,
    workItemId: value.workItemId,
    name: value.file.name,
    downloadUrl: value.file.url,
    size: value.file.size,
    isCardPicture: value.isCardPicture,
  };
}

function boardValues(input: CreateBoardInput) {
  return {
    name: input.name,
    description: input.description,
    generalInfo: input.generalInfo,
    ...(input.startingDate === undefined ? {} : { startDate: input.startingDate }),
    ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
    ...(input.milestoneId === undefined ? {} : { milestoneId: input.milestoneId }),
  };
}
