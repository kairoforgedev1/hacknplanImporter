export type IsoDateTime = string;
export type JsonObject = Readonly<Record<string, unknown>>;

export interface User {
  id: number;
  username: string;
  email: string;
  name: string;
  creationDate: IsoDateTime;
}

/** Compact user representation embedded in work-item responses. */
export interface WorkItemUser {
  id: number;
  username: string;
  name: string;
  email?: string;
  creationDate?: IsoDateTime;
}

/** Project membership representation embedded in a work item's assignee list. */
export interface WorkItemProjectUser {
  projectId: number;
  user: WorkItemUser;
  isAdmin: boolean;
  isGuest: boolean;
  isActive: boolean;
  creationDate: IsoDateTime;
}

export interface ProjectModuleConfig {
  workItems: boolean;
  workItemCategories: boolean;
  workItemDates: boolean;
  workItemCosts: boolean;
  workItemSubTasks: boolean;
  workItemDependencies: boolean;
  workItemAttachments: boolean;
  workItemComments: boolean;
  workItemTags: boolean;
  gameDesignModel: boolean;
  gameDesignModelTypes: boolean;
  gameDesignModelDates: boolean;
  gameDesignModelAttachments: boolean;
  gameDesignModelComments: boolean;
  calendar: boolean;
  burndownChart: boolean;
  ganttChart: boolean;
  metrics: boolean;
  activity: boolean;
  notifications: boolean;
  forceWorkItemDesignElement: boolean;
  forceWorkItemBoard: boolean;
  forceWorkItemEstimatedCost: boolean;
  forceWorkItemDueDate: boolean;
  forceWorkItemDescription: boolean;
  forceWorkItemUser: boolean;
  forceWorkItemTag: boolean;
}

export interface ProjectTemplateOptions {
  templateProjectId: number;
  copyUsers: boolean;
  copyGameDesignModel: boolean;
  copyBoards: boolean;
  copyWorkItems: boolean;
}

export interface Project {
  id: number;
  workspaceId: number;
  name: string;
  description?: string | null;
  generalInfo?: string | null;
  closingDate?: IsoDateTime | null;
  creationDate: IsoDateTime;
  owner: User;
  costMetric: string;
  isDemo: boolean;
  hoursPerDay?: number | null;
  moduleConfig: ProjectModuleConfig;
  defaultBoardId?: number | null;
}

export interface CreateProjectValues {
  workspaceId?: number;
  name: string;
  description?: string | null;
  generalInfo?: string | null;
  costMetric: string;
  hoursPerDay?: number;
  template?: ProjectTemplateOptions;
  moduleConfig?: ProjectModuleConfig;
}

export interface UpdateProjectValues {
  name: string;
  description?: string | null;
  generalInfo?: string | null;
  costMetric: string;
  hoursPerDay: number;
  preserveProportion?: boolean;
}

export interface PatchProjectValues {
  name?: string;
  description?: string | null;
  generalInfo?: string | null;
  costMetric?: string;
  hoursPerDay?: number;
  preserveProportion?: boolean;
}

export type ProjectUserPermissions = JsonObject;
export type SetProjectUserPermissionsValues = JsonObject;

export interface ProjectRole {
  projectId: number;
  roleId: number;
  name: string;
  isAdmin: boolean;
  creationDate: IsoDateTime;
  permissions?: JsonObject;
}

export interface ProjectUser {
  projectId: number;
  user: User;
  isAdmin: boolean;
  isGuest: boolean;
  isActive: boolean;
  creationDate: IsoDateTime;
  permissions: ProjectUserPermissions;
  role?: ProjectRole | null;
}

export interface CreateProjectUserValues {
  email: string;
  isAdmin: boolean;
  isGuest: boolean;
  permissions?: SetProjectUserPermissionsValues;
  roleId?: number;
}

export interface UpdateProjectUserValues {
  isAdmin: boolean;
  isGuest: boolean;
  permissions: SetProjectUserPermissionsValues;
  roleId?: number | null;
}

export interface PatchProjectUserValues {
  isAdmin?: boolean;
  isGuest?: boolean;
  permissions?: SetProjectUserPermissionsValues;
  roleId?: number | null;
}

export type AddProjectUserResult =
  | { kind: "invitation-sent" }
  | { kind: "user-added"; user: ProjectUser };

export interface Milestone {
  projectId: number;
  milestoneId: number;
  name: string;
  generalInfo?: string | null;
  creator?: User | null;
  startDate?: IsoDateTime | null;
  dueDate?: IsoDateTime | null;
  closingDate?: IsoDateTime | null;
  creationDate: IsoDateTime;
  boards?: Board[] | null;
}

export interface CreateMilestoneValues {
  name: string;
  generalInfo?: string | null;
  startDate?: IsoDateTime | null;
  dueDate?: IsoDateTime | null;
}

export interface UpdateMilestoneValues extends CreateMilestoneValues {}
export interface PatchMilestoneValues extends Partial<CreateMilestoneValues> {}

export interface Board {
  projectId: number;
  boardId: number;
  milestoneId?: number | null;
  name: string;
  description?: string | null;
  generalInfo?: string | null;
  startDate?: IsoDateTime | null;
  dueDate?: IsoDateTime | null;
  closingDate?: IsoDateTime | null;
  creationDate: IsoDateTime;
  creator?: User | null;
  isDefault?: boolean;
}

export interface CreateBoardValues {
  name: string;
  description?: string | null;
  generalInfo?: string | null;
  startDate?: IsoDateTime | null;
  dueDate?: IsoDateTime | null;
  milestoneId?: number | null;
}

export interface UpdateBoardValues extends CreateBoardValues {}
export interface PatchBoardValues extends Partial<CreateBoardValues> {}

export interface ProjectCategory {
  projectId: number;
  categoryId: number;
  name: string;
  icon?: string | null;
  color?: string | null;
  creationDate: IsoDateTime;
}

export interface CreateProjectCategoryValues {
  name: string;
  icon?: string | null;
  color?: string | null;
}

export interface ProjectStage {
  projectId: number;
  stageId: number;
  name: string;
  icon?: string | null;
  color?: string | null;
  status: string;
  isUnblocker: boolean;
  creationDate: IsoDateTime;
}

export interface CreateProjectStageValues {
  name: string;
  icon?: string | null;
  color?: string | null;
  status: string;
  isUnblocker: boolean;
}

export interface ProjectImportanceLevel {
  projectId: number;
  importanceLevelId: number;
  name: string;
  icon?: string | null;
  color?: string | null;
  isDefault?: boolean;
  creationDate: IsoDateTime;
}

export interface CreateProjectImportanceLevelValues {
  name: string;
  icon?: string | null;
  color?: string | null;
  isDefault?: boolean;
}

export interface ProjectTag {
  projectId: number;
  tagId: number;
  name: string;
  icon?: string | null;
  color?: string | null;
  displayIconOnly: boolean;
  creationDate: IsoDateTime;
}

export interface CreateProjectTagValues {
  name: string;
  icon?: string | null;
  color?: string | null;
  displayIconOnly: boolean;
}

export interface WorkItemAttachment {
  projectId: number;
  workItemId: number;
  attachmentId: number;
  file: ProjectFile;
  user?: User | null;
  isCardPicture: boolean;
  creationDate: IsoDateTime;
}

export interface WorkItem {
  projectId: number;
  workItemId: number;
  parentStoryId?: number | null;
  isStory: boolean;
  title: string;
  description?: string | null;
  category?: ProjectCategory | null;
  stage?: ProjectStage | null;
  estimatedCost: number;
  loggedCost?: number;
  storyTasksEstimatedCost?: number;
  storyTasksLoggedCost?: number;
  boardIndex?: number | null;
  designElementIndex?: number | null;
  designElement?: JsonObject | null;
  startDate?: IsoDateTime | null;
  dueDate?: IsoDateTime | null;
  updateDate?: IsoDateTime | null;
  closingDate?: IsoDateTime | null;
  creationDate: IsoDateTime;
  user?: WorkItemUser | null;
  board?: Board | null;
  assignedUsers?: WorkItemProjectUser[];
  tags?: ProjectTag[];
  importanceLevel?: ProjectImportanceLevel | null;
  picture?: WorkItemAttachment | null;
  hasDependencies?: boolean;
  isBlocked?: boolean;
}

export interface CreateWorkItemValues {
  title: string;
  description?: string | null;
  parentId?: number | null;
  isStory: boolean;
  categoryId?: number | null;
  estimatedCost: number;
  importanceLevelId: number;
  boardId?: number | null;
  designElementId?: number | null;
  startDate?: IsoDateTime | null;
  dueDate?: IsoDateTime | null;
  assignedUserIds?: readonly number[];
  tagIds?: readonly number[];
  subTasks?: readonly string[];
  dependencyIds?: readonly number[];
}

export interface PatchWorkItemValues {
  title?: string;
  description?: string | null;
  parentId?: number | null;
  isStory?: boolean;
  categoryId?: number | null;
  estimatedCost?: number;
  importanceLevelId?: number;
  boardId?: number | null;
  designElementId?: number | null;
  stageId?: number;
  startDate?: IsoDateTime | null;
  dueDate?: IsoDateTime | null;
  boardIndex?: number;
  designElementIndex?: number;
}

export interface WorkItemListQuery {
  boardId?: number;
  milestoneId?: number;
  categoryId?: number;
  userId?: number;
  designElementId?: number;
  stageId?: number;
  importanceLevelId?: number;
  parentStoryId?: number;
  searchTerms?: string;
  sortField?:
    | "id"
    | "name"
    | "duedate"
    | "updatedate"
    | "closingdate"
    | "board"
    | "designelement"
    | "stage"
    | "category"
    | "importancelevel";
  sortMode?: "asc" | "desc";
}

export interface WorkItemSubTask {
  projectId: number;
  workItemId: number;
  subTaskId: number;
  title: string;
  isCompleted: boolean;
  index: number;
  creationDate: IsoDateTime;
}

export interface PatchWorkItemSubTaskValues {
  title?: string;
  isCompleted?: boolean;
  index?: number;
}

export interface WorkItemDependency {
  workItem: WorkItem;
  isResolved: boolean;
}

export interface ProjectFile {
  projectId: number;
  fileId: number;
  name: string;
  thumbName?: string | null;
  url: string;
  thumbUrl?: string | null;
  size: number;
  isImage: boolean;
  user?: User | null;
  creationDate: IsoDateTime;
}

export interface ProjectStorageData {
  projectId: number;
  totalSpace: number;
  totalUsedSpace: number;
  projectUsedSpace: number;
  fileLimit: number;
}

export interface PagedResult<T> {
  totalCount: number;
  offset: number;
  limit: number;
  items: T[];
}

export interface PageOptions {
  offset?: number;
  limit?: number;
}

export interface PaginationOptions {
  pageSize?: number;
  signal?: AbortSignal;
}

export interface CallOptions {
  signal?: AbortSignal;
}

export interface UploadAttachmentOptions extends CallOptions {
  multipartPartName?: string;
}

export interface DownloadAttachmentOptions extends CallOptions {
  expectedSize?: number;
  maxBytes?: number;
}

export interface DownloadedAttachmentFile {
  blob: Blob;
  fileName: string;
  contentType: string | null;
  size: number;
  sourceOrigin: string;
}
