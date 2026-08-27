import {
  decodeArray,
  decodeBoard,
  decodeBoardMutation,
  decodeMilestone,
  decodeMilestoneUpdate,
  decodePagedResult,
  decodeProject,
  decodeProjectCategory,
  decodeProjectFile,
  decodeProjectImportanceLevel,
  decodeProjectStage,
  decodeProjectStorageData,
  decodeProjectTag,
  decodeProjectUser,
  decodeUser,
  decodeWorkItem,
  decodeWorkItemAttachment,
  decodeWorkItemDependency,
  decodeWorkItemSubTask,
} from "./decoders.js";
import { hacknPlanEndpoints as endpoint, withQuery } from "./endpoints.js";
import {
  HacknPlanConfigurationError,
  HacknPlanError,
  HacknPlanInvalidResponseError,
  HacknPlanUnsafeDownloadError,
  redactString,
  redactValue,
  safeDiagnosticUrl,
} from "./errors.js";
import { RequestScheduler, systemClock, type HacknPlanClock } from "./scheduler.js";
import type {
  AddProjectUserResult,
  Board,
  CallOptions,
  CreateBoardValues,
  CreateMilestoneValues,
  CreateProjectCategoryValues,
  CreateProjectImportanceLevelValues,
  CreateProjectStageValues,
  CreateProjectTagValues,
  CreateProjectUserValues,
  CreateProjectValues,
  CreateWorkItemValues,
  DownloadAttachmentOptions,
  DownloadedAttachmentFile,
  Milestone,
  PageOptions,
  PagedResult,
  PaginationOptions,
  PatchBoardValues,
  PatchMilestoneValues,
  PatchProjectUserValues,
  PatchProjectValues,
  PatchWorkItemSubTaskValues,
  PatchWorkItemValues,
  Project,
  ProjectCategory,
  ProjectFile,
  ProjectImportanceLevel,
  ProjectStage,
  ProjectStorageData,
  ProjectTag,
  ProjectUser,
  UpdateBoardValues,
  UpdateMilestoneValues,
  UpdateProjectUserValues,
  UpdateProjectValues,
  UploadAttachmentOptions,
  User,
  WorkItem,
  WorkItemAttachment,
  WorkItemDependency,
  WorkItemListQuery,
  WorkItemSubTask,
} from "./types.js";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export type HacknPlanLogLevel = "debug" | "info" | "warn" | "error";

export interface HacknPlanLogger {
  debug?(message: string, context?: unknown): void;
  info?(message: string, context?: unknown): void;
  warn?(message: string, context?: unknown): void;
  error?(message: string, context?: unknown): void;
}

export interface HacknPlanClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: FetchLike;
  logger?: HacknPlanLogger;
  clock?: HacknPlanClock;
  random?: () => number;
  requestsPerSecond?: number;
  maxConcurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  multipartPartName?: string;
  allowedDownloadHosts?: Iterable<string>;
}

type SafeHttpMethod = "GET" | "POST" | "PUT" | "PATCH";

interface SendOptions extends CallOptions {
  method: SafeHttpMethod;
  url: URL;
  expectedStatuses: readonly number[];
  body?: BodyInit;
  jsonContentType?: boolean;
  authenticate?: boolean;
  accept?: string;
  redirect?: RequestRedirect;
}

interface JsonRequestOptions<T> extends Omit<SendOptions, "url"> {
  path: string;
  decode: (value: unknown) => T;
}

const DEFAULT_BASE_URL = "https://api.hacknplan.com";
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 4;
const DEFAULT_RETRY_BASE_DELAY_MS = 500;
const DEFAULT_RETRY_MAX_DELAY_MS = 30_000;
const DEFAULT_DOWNLOAD_LIMIT = 250 * 1024 * 1024;
const MAX_ERROR_BODY_LENGTH = 4_096;

export class HacknPlanClient {
  private readonly apiKey: string;
  private readonly baseUrl: URL;
  private readonly fetchImpl: FetchLike;
  private readonly logger: HacknPlanLogger;
  private readonly clock: HacknPlanClock;
  private readonly random: () => number;
  private readonly scheduler: RequestScheduler;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly multipartPartName: string | undefined;
  private readonly allowedDownloadHosts: ReadonlySet<string>;

  constructor(options: HacknPlanClientOptions) {
    const apiKey = options.apiKey.trim();
    if (apiKey.length === 0) {
      throw new HacknPlanConfigurationError("A non-empty HacknPlan API key is required.");
    }
    this.apiKey = apiKey;
    this.baseUrl = parseBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.logger = options.logger ?? {};
    this.clock = options.clock ?? systemClock;
    this.random = options.random ?? Math.random;
    this.timeoutMs = positiveFinite(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, "timeoutMs");
    this.maxRetries = nonNegativeInteger(options.maxRetries ?? DEFAULT_MAX_RETRIES, "maxRetries");
    this.retryBaseDelayMs = positiveFinite(
      options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
      "retryBaseDelayMs",
    );
    this.retryMaxDelayMs = positiveFinite(
      options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS,
      "retryMaxDelayMs",
    );
    this.multipartPartName = options.multipartPartName;
    if (this.multipartPartName !== undefined) {
      validateMultipartPartName(this.multipartPartName);
    }
    const allowedHosts = new Set<string>([this.baseUrl.host.toLowerCase()]);
    for (const host of options.allowedDownloadHosts ?? []) {
      const normalized = host.trim().toLowerCase();
      if (normalized.length === 0 || normalized.includes("/") || normalized.includes("@")) {
        throw new HacknPlanConfigurationError(
          "allowedDownloadHosts entries must be exact host names, optionally including a port.",
        );
      }
      allowedHosts.add(normalized);
    }
    this.allowedDownloadHosts = allowedHosts;
    this.scheduler = new RequestScheduler({
      requestsPerSecond: options.requestsPerSecond ?? 4,
      maxConcurrency: options.maxConcurrency ?? 1,
      clock: this.clock,
    });
  }

  async getCurrentUser(options: CallOptions = {}): Promise<User> {
    return this.getJson(endpoint.currentUser(), decodeUser, options);
  }

  async listProjects(options: CallOptions = {}): Promise<Project[]> {
    return this.getJson(
      endpoint.projects(),
      (value) => decodeArray(value, decodeProject, "projects"),
      options,
    );
  }

  async getProject(projectId: number, options: CallOptions = {}): Promise<Project> {
    return this.getJson(endpoint.project(projectId), decodeProject, options);
  }

  async createProject(values: CreateProjectValues, options: CallOptions = {}): Promise<Project> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.projects(),
      expectedStatuses: [201],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeProject,
      ...signalOption(options),
    });
  }

  async updateProject(
    projectId: number,
    values: UpdateProjectValues,
    options: CallOptions = {},
  ): Promise<Project> {
    return this.jsonRequest({
      method: "PUT",
      path: endpoint.project(projectId),
      expectedStatuses: [200],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeProject,
      ...signalOption(options),
    });
  }

  async patchProject(
    projectId: number,
    values: PatchProjectValues,
    options: CallOptions = {},
  ): Promise<Project> {
    return this.jsonRequest({
      method: "PATCH",
      path: endpoint.project(projectId),
      expectedStatuses: [200],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeProject,
      ...signalOption(options),
    });
  }

  async listProjectUsers(
    projectId: number,
    query: { includeInactive?: boolean; includeGuests?: boolean } = {},
    options: CallOptions = {},
  ): Promise<ProjectUser[]> {
    const path = withQuery(endpoint.projectUsers(projectId), query);
    return this.getJson(
      path,
      (value) => decodeArray(value, decodeProjectUser, "projectUsers"),
      options,
    );
  }

  async getProjectUser(
    projectId: number,
    userId: number,
    options: CallOptions = {},
  ): Promise<ProjectUser> {
    return this.getJson(endpoint.projectUser(projectId, userId), decodeProjectUser, options);
  }

  async addProjectUser(
    projectId: number,
    values: CreateProjectUserValues,
    options: CallOptions = {},
  ): Promise<AddProjectUserResult> {
    const response = await this.send({
      method: "POST",
      url: this.apiUrl(endpoint.projectUsers(projectId)),
      expectedStatuses: [200, 201],
      body: jsonBody(values),
      jsonContentType: true,
      authenticate: true,
      redirect: "error",
      ...signalOption(options),
    });
    if (response.status === 200) {
      return { kind: "invitation-sent" };
    }
    return { kind: "user-added", user: decodeProjectUser(await parseJson(response)) };
  }

  async updateProjectUser(
    projectId: number,
    userId: number,
    values: UpdateProjectUserValues,
    options: CallOptions = {},
  ): Promise<void> {
    await this.sendJsonVoid(
      "PUT",
      endpoint.projectUser(projectId, userId),
      values,
      [200],
      options,
    );
  }

  async patchProjectUser(
    projectId: number,
    userId: number,
    values: PatchProjectUserValues,
    options: CallOptions = {},
  ): Promise<void> {
    await this.sendJsonVoid(
      "PATCH",
      endpoint.projectUser(projectId, userId),
      values,
      [200],
      options,
    );
  }

  async listMilestones(
    projectId: number,
    query: { includeBoards?: boolean; includeClosed?: boolean } = {},
    options: CallOptions = {},
  ): Promise<Milestone[]> {
    return this.getJson(
      withQuery(endpoint.milestones(projectId), query),
      (value) => decodeArray(value, decodeMilestone, "milestones"),
      options,
    );
  }

  async getMilestone(
    projectId: number,
    milestoneId: number,
    options: CallOptions = {},
  ): Promise<Milestone> {
    return this.getJson(endpoint.milestone(projectId, milestoneId), decodeMilestone, options);
  }

  async createMilestone(
    projectId: number,
    values: CreateMilestoneValues,
    options: CallOptions = {},
  ): Promise<Milestone> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.milestones(projectId),
      expectedStatuses: [201],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeMilestone,
      ...signalOption(options),
    });
  }

  async updateMilestone(
    projectId: number,
    milestoneId: number,
    values: UpdateMilestoneValues,
    options: CallOptions = {},
  ): Promise<Milestone> {
    return this.jsonRequest({
      method: "PUT",
      path: endpoint.milestone(projectId, milestoneId),
      expectedStatuses: [200],
      body: jsonBody(values),
      jsonContentType: true,
      decode: (value) => decodeMilestoneUpdate(value, milestoneId),
      ...signalOption(options),
    });
  }

  async patchMilestone(
    projectId: number,
    milestoneId: number,
    values: PatchMilestoneValues,
    options: CallOptions = {},
  ): Promise<Milestone> {
    return this.jsonRequest({
      method: "PATCH",
      path: endpoint.milestone(projectId, milestoneId),
      expectedStatuses: [200],
      body: jsonBody(values),
      jsonContentType: true,
      decode: (value) => decodeMilestoneUpdate(value, milestoneId),
      ...signalOption(options),
    });
  }

  async listBoards(
    projectId: number,
    query: { includeClosed?: boolean } = {},
    options: CallOptions = {},
  ): Promise<Board[]> {
    return this.getJson(
      withQuery(endpoint.boards(projectId), query),
      (value) => decodeArray(value, decodeBoard, "boards"),
      options,
    );
  }

  async getBoard(
    projectId: number,
    boardId: number,
    options: CallOptions = {},
  ): Promise<Board> {
    const board = await this.getJson(
      endpoint.board(projectId, boardId),
      decodeBoard,
      options,
    );
    if (board.projectId !== projectId) {
      throw new HacknPlanInvalidResponseError(
        "board.projectId does not match the requested project.",
      );
    }
    if (board.boardId !== boardId) {
      throw new HacknPlanInvalidResponseError(
        "board.boardId does not match the requested board.",
      );
    }
    return board;
  }

  async createBoard(
    projectId: number,
    values: CreateBoardValues,
    options: CallOptions = {},
  ): Promise<Board> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.boards(projectId),
      expectedStatuses: [201],
      body: jsonBody(values),
      jsonContentType: true,
      decode: (value) => decodeBoardMutation(value, projectId),
      ...signalOption(options),
    });
  }

  async updateBoard(
    projectId: number,
    boardId: number,
    values: UpdateBoardValues,
    options: CallOptions = {},
  ): Promise<Board> {
    await this.sendJsonVoid(
      "PUT",
      endpoint.board(projectId, boardId),
      values,
      [200],
      options,
    );
    return this.getBoard(projectId, boardId, options);
  }

  async patchBoard(
    projectId: number,
    boardId: number,
    values: PatchBoardValues,
    options: CallOptions = {},
  ): Promise<Board> {
    await this.sendJsonVoid(
      "PATCH",
      endpoint.board(projectId, boardId),
      values,
      [200],
      options,
    );
    return this.getBoard(projectId, boardId, options);
  }

  async setDefaultBoard(
    projectId: number,
    boardId: number,
    options: CallOptions = {},
  ): Promise<void> {
    await this.sendJsonVoid(
      "POST",
      endpoint.defaultBoard(projectId),
      boardId,
      [200],
      options,
    );
  }

  async listProjectCategories(
    projectId: number,
    options: CallOptions = {},
  ): Promise<ProjectCategory[]> {
    return this.getJson(
      endpoint.categories(projectId),
      (value) => decodeArray(value, decodeProjectCategory, "projectCategories"),
      options,
    );
  }

  async createProjectCategory(
    projectId: number,
    values: CreateProjectCategoryValues,
    options: CallOptions = {},
  ): Promise<ProjectCategory> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.categories(projectId),
      expectedStatuses: [201],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeProjectCategory,
      ...signalOption(options),
    });
  }

  async listProjectStages(
    projectId: number,
    options: CallOptions = {},
  ): Promise<ProjectStage[]> {
    return this.getJson(
      endpoint.stages(projectId),
      (value) => decodeArray(value, decodeProjectStage, "projectStages"),
      options,
    );
  }

  async createProjectStage(
    projectId: number,
    values: CreateProjectStageValues,
    options: CallOptions = {},
  ): Promise<ProjectStage> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.stages(projectId),
      expectedStatuses: [201],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeProjectStage,
      ...signalOption(options),
    });
  }

  async listProjectImportanceLevels(
    projectId: number,
    options: CallOptions = {},
  ): Promise<ProjectImportanceLevel[]> {
    return this.getJson(
      endpoint.importanceLevels(projectId),
      (value) => decodeArray(value, decodeProjectImportanceLevel, "projectImportanceLevels"),
      options,
    );
  }

  async createProjectImportanceLevel(
    projectId: number,
    values: CreateProjectImportanceLevelValues,
    options: CallOptions = {},
  ): Promise<ProjectImportanceLevel> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.importanceLevels(projectId),
      expectedStatuses: [201],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeProjectImportanceLevel,
      ...signalOption(options),
    });
  }

  async listProjectTags(projectId: number, options: CallOptions = {}): Promise<ProjectTag[]> {
    return this.getJson(
      endpoint.projectTags(projectId),
      (value) => decodeArray(value, decodeProjectTag, "projectTags"),
      options,
    );
  }

  async createProjectTag(
    projectId: number,
    values: CreateProjectTagValues,
    options: CallOptions = {},
  ): Promise<ProjectTag> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.projectTags(projectId),
      expectedStatuses: [201],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeProjectTag,
      ...signalOption(options),
    });
  }

  async getWorkItem(
    projectId: number,
    workItemId: number,
    options: CallOptions = {},
  ): Promise<WorkItem> {
    return this.getJson(endpoint.workItem(projectId, workItemId), decodeWorkItem, options);
  }

  async listWorkItemsPage(
    projectId: number,
    query: WorkItemListQuery = {},
    page: PageOptions = {},
    options: CallOptions = {},
  ): Promise<PagedResult<WorkItem>> {
    const { offset, limit } = normalizedPage(page);
    const path = withQuery(endpoint.workItems(projectId), { ...query, offset, limit });
    return this.getJson(
      path,
      (value) => decodePagedResult(value, decodeWorkItem, "workItemPage"),
      options,
    );
  }

  async listAllWorkItems(
    projectId: number,
    query: WorkItemListQuery = {},
    options: PaginationOptions = {},
  ): Promise<WorkItem[]> {
    const pageSize = normalizedPageSize(options.pageSize);
    const items: WorkItem[] = [];
    let offset = 0;
    let expectedTotal = Number.POSITIVE_INFINITY;
    while (offset < expectedTotal) {
      const page = await this.listWorkItemsPage(
        projectId,
        query,
        { offset, limit: pageSize },
        signalOnly(options.signal),
      );
      validatePagedProgress(page, offset, "work items");
      expectedTotal = page.totalCount;
      items.push(...page.items);
      if (page.items.length === 0) {
        break;
      }
      offset += page.items.length;
    }
    if (items.length < expectedTotal) {
      throw new HacknPlanInvalidResponseError(
        `Work-item pagination ended at ${items.length} of ${expectedTotal} items.`,
      );
    }
    return items;
  }

  async createWorkItem(
    projectId: number,
    values: CreateWorkItemValues,
    options: CallOptions = {},
  ): Promise<WorkItem> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.workItems(projectId),
      expectedStatuses: [200, 201],
      body: jsonBody(values),
      jsonContentType: true,
      decode: decodeWorkItem,
      ...signalOption(options),
    });
  }

  async patchWorkItem(
    projectId: number,
    workItemId: number,
    values: PatchWorkItemValues,
    options: CallOptions = {},
  ): Promise<void> {
    await this.sendJsonVoid(
      "PATCH",
      endpoint.workItem(projectId, workItemId),
      values,
      [200],
      options,
    );
  }

  async assignWorkItemUser(
    projectId: number,
    workItemId: number,
    userId: number,
    options: CallOptions = {},
  ): Promise<void> {
    await this.sendJsonVoid(
      "POST",
      endpoint.workItemUsers(projectId, workItemId),
      userId,
      [200],
      options,
    );
  }

  async listWorkItemSubTasks(
    projectId: number,
    workItemId: number,
    options: CallOptions = {},
  ): Promise<WorkItemSubTask[]> {
    return this.getJson(
      endpoint.workItemSubTasks(projectId, workItemId),
      (value) => decodeArray(value, decodeWorkItemSubTask, "workItemSubTasks"),
      options,
    );
  }

  async createWorkItemSubTask(
    projectId: number,
    workItemId: number,
    title: string,
    options: CallOptions = {},
  ): Promise<WorkItemSubTask[]> {
    return this.jsonRequest({
      method: "POST",
      path: endpoint.workItemSubTasks(projectId, workItemId),
      expectedStatuses: [200],
      body: jsonBody(title),
      jsonContentType: true,
      decode: (value) => decodeArray(value, decodeWorkItemSubTask, "workItemSubTasks"),
      ...signalOption(options),
    });
  }

  async patchWorkItemSubTask(
    projectId: number,
    workItemId: number,
    subTaskId: number,
    values: PatchWorkItemSubTaskValues,
    options: CallOptions = {},
  ): Promise<void> {
    await this.sendJsonVoid(
      "PATCH",
      endpoint.workItemSubTask(projectId, workItemId, subTaskId),
      values,
      [200],
      options,
    );
  }

  async listWorkItemDependencies(
    projectId: number,
    workItemId: number,
    options: CallOptions = {},
  ): Promise<WorkItemDependency[]> {
    return this.getJson(
      endpoint.workItemDependencies(projectId, workItemId),
      (value) => decodeArray(value, decodeWorkItemDependency, "workItemDependencies"),
      options,
    );
  }

  async createWorkItemDependency(
    projectId: number,
    workItemId: number,
    dependencyId: number,
    options: CallOptions = {},
  ): Promise<void> {
    await this.sendJsonVoid(
      "POST",
      endpoint.workItemDependencies(projectId, workItemId),
      dependencyId,
      [201],
      options,
    );
  }

  async listWorkItemTags(
    projectId: number,
    workItemId: number,
    options: CallOptions = {},
  ): Promise<ProjectTag[]> {
    return this.getJson(
      endpoint.workItemTags(projectId, workItemId),
      (value) => decodeArray(value, decodeProjectTag, "workItemTags"),
      options,
    );
  }

  async assignWorkItemTag(
    projectId: number,
    workItemId: number,
    tagId: number,
    options: CallOptions = {},
  ): Promise<void> {
    await this.sendJsonVoid(
      "POST",
      endpoint.workItemTags(projectId, workItemId),
      tagId,
      [201],
      options,
    );
  }

  async getWorkItemAttachment(
    projectId: number,
    workItemId: number,
    attachmentId: number,
    options: CallOptions = {},
  ): Promise<WorkItemAttachment> {
    return this.getJson(
      endpoint.workItemAttachment(projectId, workItemId, attachmentId),
      decodeWorkItemAttachment,
      options,
    );
  }

  async listWorkItemAttachmentsPage(
    projectId: number,
    workItemId: number,
    page: PageOptions = {},
    options: CallOptions = {},
  ): Promise<PagedResult<WorkItemAttachment>> {
    const normalized = normalizedPage(page);
    return this.getJson(
      withQuery(endpoint.workItemAttachments(projectId, workItemId), normalized),
      (value) => decodePagedResult(value, decodeWorkItemAttachment, "attachmentPage"),
      options,
    );
  }

  async listAllWorkItemAttachments(
    projectId: number,
    workItemId: number,
    options: PaginationOptions = {},
  ): Promise<WorkItemAttachment[]> {
    const pageSize = normalizedPageSize(options.pageSize);
    const items: WorkItemAttachment[] = [];
    let offset = 0;
    let expectedTotal = Number.POSITIVE_INFINITY;
    while (offset < expectedTotal) {
      const page = await this.listWorkItemAttachmentsPage(
        projectId,
        workItemId,
        { offset, limit: pageSize },
        signalOnly(options.signal),
      );
      validatePagedProgress(page, offset, "attachments");
      expectedTotal = page.totalCount;
      items.push(...page.items);
      if (page.items.length === 0) {
        break;
      }
      offset += page.items.length;
    }
    if (items.length < expectedTotal) {
      throw new HacknPlanInvalidResponseError(
        `Attachment pagination ended at ${items.length} of ${expectedTotal} items.`,
      );
    }
    return items;
  }

  async uploadWorkItemAttachment(
    projectId: number,
    workItemId: number,
    file: Blob,
    fileName: string,
    options: UploadAttachmentOptions = {},
  ): Promise<WorkItemAttachment> {
    const partName = options.multipartPartName ?? this.multipartPartName;
    if (partName === undefined) {
      throw new HacknPlanConfigurationError(
        "Attachment upload requires an explicit multipartPartName because HacknPlan's v0 Swagger does not document the file-part name.",
      );
    }
    validateMultipartPartName(partName);
    if (fileName.length === 0 || /[\0\r\n]/u.test(fileName)) {
      throw new HacknPlanConfigurationError("Attachment fileName must be non-empty and contain no control characters.");
    }
    const form = new FormData();
    form.append(partName, file, fileName);
    return this.jsonRequest({
      method: "POST",
      path: endpoint.workItemAttachments(projectId, workItemId),
      expectedStatuses: [201],
      body: form,
      decode: decodeWorkItemAttachment,
      ...signalOption(options),
    });
  }

  /**
   * The v0 operation is a toggle with no desired-state body. Read-before-write
   * and read-after-write prevent accidentally unsetting an existing picture.
   */
  async ensureWorkItemAttachmentIsCardPicture(
    projectId: number,
    workItemId: number,
    attachmentId: number,
    options: CallOptions = {},
  ): Promise<WorkItemAttachment> {
    const before = await this.getWorkItemAttachment(
      projectId,
      workItemId,
      attachmentId,
      options,
    );
    if (before.isCardPicture) {
      return before;
    }
    await this.send({
      method: "PUT",
      url: this.apiUrl(endpoint.workItemAttachment(projectId, workItemId, attachmentId)),
      expectedStatuses: [200],
      authenticate: true,
      redirect: "error",
      ...signalOption(options),
    });
    const after = await this.getWorkItemAttachment(
      projectId,
      workItemId,
      attachmentId,
      options,
    );
    if (!after.isCardPicture) {
      throw new HacknPlanInvalidResponseError(
        "HacknPlan did not report the attachment as the card picture after the toggle operation.",
      );
    }
    return after;
  }

  async getProjectStorage(
    projectId: number,
    options: CallOptions = {},
  ): Promise<ProjectStorageData> {
    return this.getJson(endpoint.projectStorage(projectId), decodeProjectStorageData, options);
  }

  async listProjectFilesPage(
    projectId: number,
    page: PageOptions = {},
    options: CallOptions = {},
  ): Promise<ProjectFile[]> {
    const normalized = normalizedPage(page);
    return this.getJson(
      withQuery(endpoint.projectFiles(projectId), normalized),
      (value) => decodeArray(value, decodeProjectFile, "projectFiles"),
      options,
    );
  }

  async listAllProjectFiles(
    projectId: number,
    options: PaginationOptions = {},
  ): Promise<ProjectFile[]> {
    const pageSize = normalizedPageSize(options.pageSize);
    const files: ProjectFile[] = [];
    let offset = 0;
    for (;;) {
      const page = await this.listProjectFilesPage(
        projectId,
        { offset, limit: pageSize },
        signalOnly(options.signal),
      );
      files.push(...page);
      if (page.length < pageSize) {
        return files;
      }
      offset += page.length;
    }
  }

  /** Downloads an API-returned file URL without ever forwarding the API key. */
  async downloadAttachmentFile(
    file: Pick<ProjectFile, "url" | "name" | "size">,
    options: DownloadAttachmentOptions = {},
  ): Promise<DownloadedAttachmentFile> {
    const url = parseDownloadUrl(file.url, this.allowedDownloadHosts);
    const maxBytes = positiveFinite(options.maxBytes ?? DEFAULT_DOWNLOAD_LIMIT, "maxBytes");
    const expectedSize = options.expectedSize ?? file.size;
    if (expectedSize > maxBytes) {
      throw new HacknPlanUnsafeDownloadError(
        `Attachment size ${expectedSize} exceeds the configured download limit ${maxBytes}.`,
      );
    }
    const response = await this.send({
      method: "GET",
      url,
      expectedStatuses: [200],
      authenticate: false,
      accept: "*/*",
      redirect: "manual",
      ...signalOption(options),
    });
    const declaredLength = parseContentLength(response.headers.get("content-length"));
    if (declaredLength !== undefined && declaredLength > maxBytes) {
      throw new HacknPlanUnsafeDownloadError(
        `Attachment Content-Length ${declaredLength} exceeds the configured limit ${maxBytes}.`,
      );
    }
    const blob = await readBlobWithinLimit(response, maxBytes);
    if (expectedSize >= 0 && blob.size !== expectedSize) {
      throw new HacknPlanInvalidResponseError(
        `Downloaded attachment size ${blob.size} does not match expected size ${expectedSize}.`,
      );
    }
    return {
      blob,
      fileName: file.name,
      contentType: response.headers.get("content-type"),
      size: blob.size,
      sourceOrigin: url.origin,
    };
  }

  private async getJson<T>(
    path: string,
    decode: (value: unknown) => T,
    options: CallOptions,
  ): Promise<T> {
    return this.jsonRequest({
      method: "GET",
      path,
      expectedStatuses: [200],
      decode,
      ...signalOption(options),
    });
  }

  private async jsonRequest<T>(options: JsonRequestOptions<T>): Promise<T> {
    const response = await this.send({
      method: options.method,
      url: this.apiUrl(options.path),
      expectedStatuses: options.expectedStatuses,
      authenticate: true,
      redirect: "error",
      ...(options.body === undefined ? {} : { body: options.body }),
      ...(options.jsonContentType === undefined
        ? {}
        : { jsonContentType: options.jsonContentType }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    return options.decode(await parseJson(response));
  }

  private async sendJsonVoid(
    method: SafeHttpMethod,
    path: string,
    value: unknown,
    expectedStatuses: readonly number[],
    options: CallOptions,
  ): Promise<void> {
    await this.send({
      method,
      url: this.apiUrl(path),
      expectedStatuses,
      body: jsonBody(value),
      jsonContentType: true,
      authenticate: true,
      redirect: "error",
      ...signalOption(options),
    });
  }

  private async send(options: SendOptions): Promise<Response> {
    const diagnosticUrl = safeDiagnosticUrl(options.url);
    for (let retryIndex = 0; retryIndex <= this.maxRetries; retryIndex += 1) {
      let response: Response;
      try {
        response = await this.scheduler.schedule(
          () => this.fetchOnce(options),
          options.signal,
        );
      } catch (error) {
        const normalized = this.normalizeTransportError(error, options.signal);
        if (normalized.retryable && retryIndex < this.maxRetries) {
          await this.waitBeforeRetry(options, retryIndex, diagnosticUrl, normalized);
          continue;
        }
        this.log("error", "HacknPlan request failed", {
          method: options.method,
          url: diagnosticUrl,
          code: normalized.code,
        });
        throw normalized;
      }

      if (options.expectedStatuses.includes(response.status)) {
        this.log("debug", "HacknPlan request completed", {
          method: options.method,
          url: diagnosticUrl,
          status: response.status,
        });
        return response;
      }

      const responseBody = await readErrorBody(response, this.apiKey);
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && retryIndex < this.maxRetries) {
        const error = this.httpError(response.status, diagnosticUrl, responseBody, true);
        await this.waitBeforeRetry(options, retryIndex, diagnosticUrl, error, response);
        continue;
      }
      const error = this.httpError(response.status, diagnosticUrl, responseBody, retryable);
      this.log("error", "HacknPlan request failed", {
        method: options.method,
        url: diagnosticUrl,
        status: response.status,
        code: error.code,
      });
      throw error;
    }
    throw new HacknPlanError("HacknPlan request exhausted its retry policy.", {
      code: "network",
      retryable: true,
    });
  }

  private async fetchOnce(options: SendOptions): Promise<Response> {
    if (isSignalAborted(options.signal)) {
      throw cancelledError();
    }
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = (): void => controller.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = this.clock.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const headers = new Headers();
    headers.set("Accept", options.accept ?? "application/json");
    if (options.authenticate !== false) {
      headers.set("Authorization", `ApiKey ${this.apiKey}`);
    }
    if (
      options.jsonContentType === true ||
      (options.authenticate !== false && options.body === undefined)
    ) {
      headers.set("Content-Type", "application/json");
    }
    const init: RequestInit = {
      method: options.method,
      headers,
      signal: controller.signal,
      redirect: options.redirect ?? "error",
      ...(options.body === undefined ? {} : { body: options.body }),
    };
    try {
      return await this.fetchImpl(options.url, init);
    } catch (error) {
      if (isSignalAborted(options.signal)) {
        throw cancelledError();
      }
      if (timedOut) {
        throw new HacknPlanError(
          `HacknPlan request timed out after ${this.timeoutMs} ms.`,
          { code: "timeout", retryable: true },
        );
      }
      if (error instanceof HacknPlanError) {
        throw error;
      }
      const rawMessage =
        (error instanceof Error ? error.message : String(error)) + transportReason(error);
      const safeMessage = redactString(rawMessage, [this.apiKey]);
      throw new HacknPlanError(`HacknPlan network request failed: ${safeMessage}`, {
        code: "network",
        retryable: true,
        cause: new Error(safeMessage),
      });
    } finally {
      this.clock.clearTimeout(timer);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  private normalizeTransportError(error: unknown, signal: AbortSignal | undefined): HacknPlanError {
    if (signal?.aborted === true) {
      return cancelledError();
    }
    if (error instanceof HacknPlanError) {
      return error;
    }
    const message = redactString(
      (error instanceof Error ? error.message : String(error)) + transportReason(error),
      [this.apiKey],
    );
    return new HacknPlanError(`HacknPlan network request failed: ${message}`, {
      code: "network",
      retryable: true,
      cause: new Error(message),
    });
  }

  private httpError(
    status: number,
    diagnosticUrl: string,
    responseBody: string | undefined,
    retryable: boolean,
  ): HacknPlanError {
    const detail = responseBody === undefined || responseBody.length === 0
      ? ""
      : ` Response: ${responseBody}`;
    if (status === 401) {
      return new HacknPlanError(
        `HacknPlan authentication failed (401). Check that the API key is valid and has not been revoked.${detail}`,
        {
          code: "authentication",
          status,
          ...(responseBody === undefined ? {} : { responseBody }),
        },
      );
    }
    if (status === 403) {
      return new HacknPlanError(
        `HacknPlan authorization failed (403). Check API-key scopes and project permissions.${detail}`,
        {
          code: "authorization",
          status,
          ...(responseBody === undefined ? {} : { responseBody }),
        },
      );
    }
    const code = status === 404
      ? "not_found"
      : status === 409
        ? "conflict"
        : status === 429
          ? "rate_limit"
          : "http";
    return new HacknPlanError(
      `HacknPlan request to ${diagnosticUrl} failed with HTTP ${status}.${detail}`,
      {
        code,
        status,
        retryable,
        ...(responseBody === undefined ? {} : { responseBody }),
      },
    );
  }

  private async waitBeforeRetry(
    options: SendOptions,
    retryIndex: number,
    diagnosticUrl: string,
    error: HacknPlanError,
    response?: Response,
  ): Promise<void> {
    const delayMs = this.retryDelay(retryIndex, response?.headers.get("retry-after"));
    this.log("warn", "Retrying HacknPlan request", {
      method: options.method,
      url: diagnosticUrl,
      attempt: retryIndex + 1,
      delayMs,
      code: error.code,
      status: error.status,
    });
    try {
      await this.clock.sleep(delayMs, options.signal);
    } catch {
      if (options.signal?.aborted === true) {
        throw cancelledError();
      }
      throw new HacknPlanError("HacknPlan retry delay failed.", {
        code: "network",
        retryable: true,
      });
    }
  }

  private retryDelay(retryIndex: number, retryAfter: string | null | undefined): number {
    const exponential = Math.min(
      this.retryMaxDelayMs,
      this.retryBaseDelayMs * 2 ** retryIndex,
    );
    const random = Math.min(1, Math.max(0, this.random()));
    const jittered = Math.round(exponential * (0.5 + random * 0.5));
    const requested = parseRetryAfter(retryAfter, this.clock.now());
    return requested === undefined ? jittered : Math.max(jittered, requested);
  }

  private apiUrl(path: string): URL {
    return new URL(path, this.baseUrl);
  }

  private log(level: HacknPlanLogLevel, message: string, context?: unknown): void {
    const loggerMethod = this.logger[level];
    if (loggerMethod === undefined) {
      return;
    }
    const safeMessage = redactString(message, [this.apiKey]);
    const safeContext = context === undefined ? undefined : redactValue(context, [this.apiKey]);
    loggerMethod.call(this.logger, safeMessage, safeContext);
  }
}

/**
 * `fetch` collapses every transport fault into the opaque message
 * "fetch failed" and hides the real reason on `cause`. Surfacing that reason
 * is the difference between an operator seeing an unactionable string and
 * seeing ENOTFOUND, ECONNRESET, or a TLS failure they can respond to.
 */
function transportReason(error: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    const code = (current as NodeJS.ErrnoException).code;
    if (typeof code === "string" && code.length > 0 && !parts.includes(code)) {
      parts.push(code);
    }
    current = current.cause;
    if (current instanceof Error) {
      const message = current.message.trim();
      if (message.length > 0 && !parts.includes(message)) parts.push(message);
    }
  }
  return parts.length === 0 ? "" : ` (${parts.join("; ")})`;
}

function parseBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HacknPlanConfigurationError("baseUrl must be a valid absolute URL.");
  }
  if (url.protocol !== "https:") {
    throw new HacknPlanConfigurationError("baseUrl must use HTTPS.");
  }
  if (url.username.length > 0 || url.password.length > 0 || url.search.length > 0 || url.hash.length > 0) {
    throw new HacknPlanConfigurationError("baseUrl must not include credentials, query parameters, or a fragment.");
  }
  url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
  return url;
}

function parseDownloadUrl(value: string, allowedHosts: ReadonlySet<string>): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HacknPlanUnsafeDownloadError("Attachment download URL is not a valid absolute URL.");
  }
  if (url.protocol !== "https:") {
    throw new HacknPlanUnsafeDownloadError("Attachment download URL must use HTTPS.");
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new HacknPlanUnsafeDownloadError("Attachment download URL must not contain credentials.");
  }
  if (!allowedHosts.has(url.host.toLowerCase())) {
    throw new HacknPlanUnsafeDownloadError(
      `Attachment download host ${url.host} is not explicitly allowed.`,
    );
  }
  return url;
}

function jsonBody(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new HacknPlanConfigurationError("The request body cannot be serialized as JSON.");
  }
  return serialized;
}

async function parseJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.trim().length === 0) {
    throw new HacknPlanInvalidResponseError(
      `HacknPlan returned an empty body for HTTP ${response.status}, but JSON was required.`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new HacknPlanInvalidResponseError(
      `HacknPlan returned invalid JSON for HTTP ${response.status}.`,
      error,
    );
  }
}

async function readErrorBody(response: Response, apiKey: string): Promise<string | undefined> {
  try {
    const text = await response.text();
    if (text.length === 0) {
      return undefined;
    }
    return redactString(text.slice(0, MAX_ERROR_BODY_LENGTH), [apiKey]);
  } catch {
    return undefined;
  }
}

async function readBlobWithinLimit(response: Response, maxBytes: number): Promise<Blob> {
  if (response.body === null) {
    return new Blob([], { type: response.headers.get("content-type") ?? "" });
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The size violation remains the actionable error if cancellation fails.
        }
        throw new HacknPlanUnsafeDownloadError(
          `Downloaded attachment exceeds the configured limit ${maxBytes}.`,
        );
      }
      const copy = new Uint8Array(chunk.value.byteLength);
      copy.set(chunk.value);
      chunks.push(copy);
    }
  } finally {
    reader.releaseLock();
  }
  return new Blob(chunks, { type: response.headers.get("content-type") ?? "" });
}

function normalizedPage(page: PageOptions): { offset: number; limit: number } {
  const offset = page.offset ?? 0;
  const limit = normalizedPageSize(page.limit);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new RangeError("offset must be a non-negative integer.");
  }
  return { offset, limit };
}

function normalizedPageSize(value: number | undefined): number {
  const pageSize = value ?? 100;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new RangeError("Page size must be an integer from 1 through 100.");
  }
  return pageSize;
}

function validatePagedProgress<T>(page: PagedResult<T>, expectedOffset: number, label: string): void {
  if (page.offset !== expectedOffset) {
    throw new HacknPlanInvalidResponseError(
      `HacknPlan returned ${label} offset ${page.offset}; expected ${expectedOffset}.`,
    );
  }
  if (page.totalCount < 0 || page.limit < 1 || page.items.length > page.limit) {
    throw new HacknPlanInvalidResponseError(`HacknPlan returned invalid ${label} pagination metadata.`);
  }
}

function signalOption(options: CallOptions): { signal?: AbortSignal } {
  return options.signal === undefined ? {} : { signal: options.signal };
}

function signalOnly(signal: AbortSignal | undefined): CallOptions {
  return signal === undefined ? {} : { signal };
}

function positiveFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new HacknPlanConfigurationError(`${label} must be a positive finite number.`);
  }
  return value;
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new HacknPlanConfigurationError(`${label} must be a non-negative integer.`);
  }
  return value;
}

function validateMultipartPartName(value: string): void {
  if (!/^[A-Za-z0-9_.-]+$/u.test(value)) {
    throw new HacknPlanConfigurationError(
      "multipartPartName may contain only letters, digits, underscore, dot, and hyphen.",
    );
  }
}

function parseRetryAfter(value: string | null | undefined, now: number): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1_000);
  }
  const date = Date.parse(value);
  if (Number.isNaN(date)) {
    return undefined;
  }
  return Math.max(0, date - now);
}

function parseContentLength(value: string | null): number | undefined {
  if (value === null) {
    return undefined;
  }
  const length = Number(value);
  return Number.isInteger(length) && length >= 0 ? length : undefined;
}

function cancelledError(): HacknPlanError {
  return new HacknPlanError("HacknPlan request was cancelled.", {
    code: "cancelled",
  });
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted ?? false;
}
