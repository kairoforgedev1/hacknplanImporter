import type { ImportPhase, ImportState, ImportStateStore } from "../state/index.js";

export interface SourceProject {
  id: number;
  name: string;
  description: string;
  info: string;
  costMetricId?: number;
  creationDate?: string;
}

export interface SourceMilestone {
  id: number;
  name: string;
  info: string;
  startingDate?: string | null;
  dueDate?: string | null;
  closingDate?: string | null;
  creationDate?: string;
}

export interface SourceBoard {
  id: number;
  milestoneId: number | null;
  name: string;
  description: string;
  info: string;
  startingDate?: string | null;
  dueDate?: string | null;
  closingDate?: string | null;
  creationDate?: string;
}

export interface SourceNamedValue {
  id: number;
  name: string;
}

export interface SourceStage extends SourceNamedValue {
  status?: number;
  isUnblocker?: boolean;
}

export interface SourceUser {
  id: number;
  username: string;
  fullName: string;
  isActive: boolean;
  isAdmin: boolean;
  resolvedEmail?: string | null;
  destinationUserId?: number | null;
  joiningDate?: string;
}

export interface SourceWorkItem {
  id: number;
  title: string;
  description: string;
  creatorUserId: number | null;
  boardId: number | null;
  categoryId: number;
  stageId: number;
  designElementId?: number | null;
  importanceLevelId: number;
  estimatedCost: number;
  finalCost: number;
  dueDate?: string | null;
  startingDate?: string | null;
  isStory: boolean;
  parentUserStoryId: number | null;
  creationDate?: string;
  updateDate?: string | null;
  completionDate?: string | null;
}

export interface SourceAssignment {
  workItemId: number;
  userId: number;
}

export interface SourceSubtask {
  id: number;
  workItemId: number;
  title: string;
  isCompleted: boolean;
  order?: number;
  creationDate?: string;
}

export interface SourceTag extends SourceNamedValue {}

export interface SourceWorkItemTag {
  workItemId: number;
  tagId: number;
}

export interface SourceDependency {
  workItemId: number;
  dependencyWorkItemId: number;
}

export interface AttachmentPlaceholder {
  workItemId: number;
  tokens: string[];
}

export interface ImportDataset {
  zipHash: string;
  sourceProject: SourceProject;
  milestones: SourceMilestone[];
  boards: SourceBoard[];
  users: SourceUser[];
  categories: SourceNamedValue[];
  stages: SourceStage[];
  importanceLevels: SourceNamedValue[];
  workItems: SourceWorkItem[];
  assignments: SourceAssignment[];
  subtasks: SourceSubtask[];
  tags: SourceTag[];
  workItemTags: SourceWorkItemTag[];
  dependencies: SourceDependency[];
  attachmentPlaceholders: AttachmentPlaceholder[];
  sourceFeatureCounts?: {
    worklogs: number;
    designElementTypes: number;
  };
}

export type ImportTarget =
  | { kind: "create"; projectName?: string }
  | { kind: "existing"; projectId: number };

export interface ProjectCreationConfiguration {
  costMetric?: string;
  hoursPerDay?: number;
  workspaceId?: number;
}

export interface ImportOptions {
  execute: boolean;
  target: ImportTarget;
  allowNonemptyTarget?: boolean;
  allowMasterDataCreate?: boolean;
  inviteUsers?: boolean;
  createMissingTags?: boolean;
  copyAttachmentsFromSource?: boolean;
  attachmentMultipartField?: string;
  maximumAttachmentBytes?: number;
  appendSourceMetadata?: boolean;
  projectCreation?: ProjectCreationConfiguration;
  toolVersion?: string;
  verify?: boolean;
  onProgress?: (event: ImportProgressEvent) => void;
}

export interface ImportProgressEvent {
  phase: ImportPhase;
  operation: string;
  completed?: number;
  total?: number;
  sourceId?: number | string;
}

export interface ApiProject {
  id: number;
  name: string;
  description?: string;
  generalInfo?: string;
  costMetric?: string;
  hoursPerDay?: number;
  workspaceId?: number;
  defaultBoardId?: number | null;
}

export interface ApiMilestone {
  id: number;
  name: string;
  generalInfo?: string;
  startingDate?: string | null;
  dueDate?: string | null;
}

export interface ApiBoard {
  id: number;
  name: string;
  milestoneId?: number | null;
  description?: string;
  generalInfo?: string;
  workItemCount?: number;
  isDefault?: boolean;
  startingDate?: string | null;
  dueDate?: string | null;
}

export interface ApiNamedValue {
  id: number;
  name: string;
}

export interface ApiProjectUser {
  id: number;
  username?: string;
  fullName?: string;
  email?: string;
  isAdmin?: boolean;
  invitationPending?: boolean;
}

export interface ApiWorkItem {
  id: number;
  title: string;
  description: string;
  boardId: number;
  categoryId?: number;
  stageId?: number;
  importanceLevelId?: number;
  estimatedCost?: number;
  finalCost?: number;
  startingDate?: string | null;
  dueDate?: string | null;
  isStory?: boolean;
  parentUserStoryId?: number | null;
  assigneeIds?: number[];
}

export interface ApiSubtask {
  id: number;
  workItemId: number;
  title: string;
  isCompleted: boolean;
}

export interface ApiAttachment {
  id: number;
  workItemId: number;
  name: string;
  downloadUrl: string;
  size: number;
  contentType?: string;
  isCardPicture?: boolean;
}

export interface ApiProjectStorage {
  totalSpace: number;
  totalUsedSpace: number;
  projectUsedSpace: number;
  fileLimit: number;
}

export interface CreateProjectInput {
  name: string;
  description: string;
  generalInfo: string;
  costMetric: string;
  hoursPerDay?: number;
  workspaceId?: number;
}

export interface CreateMilestoneInput {
  name: string;
  generalInfo: string;
  startingDate?: string | null;
  dueDate?: string | null;
}

export interface CreateBoardInput extends CreateMilestoneInput {
  milestoneId?: number | null;
  description: string;
}

export interface CreateWorkItemInput {
  title: string;
  description: string;
  boardId: number;
  categoryId: number;
  importanceLevelId: number;
  estimatedCost: number;
  startingDate?: string;
  dueDate?: string;
  isStory: boolean;
}

export interface PatchWorkItemInput {
  stageId?: number;
  parentUserStoryId?: number;
}

export interface ImportClient {
  getProject(projectId: number): Promise<ApiProject>;
  listMilestones(projectId: number): Promise<ApiMilestone[]>;
  listBoards(projectId: number): Promise<ApiBoard[]>;
  listWorkItems(projectId: number): Promise<ApiWorkItem[]>;
  listProjectUsers(projectId: number): Promise<ApiProjectUser[]>;
  listCategories(projectId: number): Promise<ApiNamedValue[]>;
  listStages(projectId: number): Promise<ApiNamedValue[]>;
  listImportanceLevels(projectId: number): Promise<ApiNamedValue[]>;
  listTags(projectId: number): Promise<ApiNamedValue[]>;
  listSubtasks?(projectId: number): Promise<ApiSubtask[]>;
  listAttachments?(projectId: number, workItemId: number): Promise<ApiAttachment[]>;
  getProjectStorage?(projectId: number): Promise<ApiProjectStorage>;

  createProject(input: CreateProjectInput): Promise<ApiProject>;
  createMilestone(projectId: number, input: CreateMilestoneInput): Promise<ApiMilestone>;
  createBoard(projectId: number, input: CreateBoardInput): Promise<ApiBoard>;
  updateBoard(projectId: number, boardId: number, input: CreateBoardInput): Promise<ApiBoard>;
  createWorkItem(projectId: number, input: CreateWorkItemInput): Promise<ApiWorkItem>;
  patchWorkItem(
    projectId: number,
    workItemId: number,
    input: PatchWorkItemInput,
  ): Promise<ApiWorkItem | void>;
  addWorkItemAssignee(projectId: number, workItemId: number, userId: number): Promise<void>;
  inviteProjectUser(
    projectId: number,
    input: { email: string; isAdmin: boolean },
  ): Promise<{ id?: number; invitationPending?: boolean; email?: string }>;

  createCategory?(projectId: number, input: { name: string }): Promise<ApiNamedValue>;
  createStage?(
    projectId: number,
    input: { name: string; status?: number; isUnblocker?: boolean },
  ): Promise<ApiNamedValue>;
  createImportanceLevel?(projectId: number, input: { name: string }): Promise<ApiNamedValue>;
  createTag?(projectId: number, input: { name: string }): Promise<ApiNamedValue>;
  addWorkItemTag?(projectId: number, workItemId: number, tagId: number): Promise<void>;
  createSubtask?(
    projectId: number,
    workItemId: number,
    input: { title: string; isCompleted: boolean; order?: number },
  ): Promise<ApiSubtask>;
  addDependency?(
    projectId: number,
    workItemId: number,
    dependencyWorkItemId: number,
  ): Promise<void>;
  downloadAttachment?(input: {
    url: string;
    filename: string;
    expectedSize: number;
    maximumBytes: number;
  }): Promise<Uint8Array>;
  uploadAttachment?(
    projectId: number,
    workItemId: number,
    input: {
      multipartField: string;
      filename: string;
      contentType: string;
      data: Uint8Array;
      isCardPicture?: boolean;
    },
  ): Promise<ApiAttachment>;
}

export interface ImportWarning {
  phase: ImportPhase;
  code: string;
  message: string;
  sourceId?: string;
}

export interface UnresolvedAssignment {
  sourceWorkItemId: number;
  title: string;
  sourceUserId: number;
  username?: string;
  reason: string;
}

export interface UserMappingReportEntry {
  sourceUserId: number;
  sourceUsername: string;
  sourceFullName: string;
  resolvedEmail: string | null;
  destinationUserId: number | null;
  status: "mapped" | "invited" | "pending" | "unresolved";
}

export type ImportClassificationStatus =
  | "RESTORED"
  | "PARTIALLY RESTORED"
  | "NOT RESTORABLE THROUGH CURRENT API"
  | "NOT PRESENT IN EXPORT"
  | "SKIPPED BY SUBSCRIPTION LIMIT"
  | "UNRESOLVED";

export interface ImportClassification {
  subject: string;
  status: ImportClassificationStatus;
  detail: string;
  sourceCount?: number;
  restoredCount?: number;
}

export interface SourceTimestampReport {
  project: {
    sourceProjectId: number;
    creationDate: string | null;
  };
  milestones: Array<{ sourceMilestoneId: number; creationDate: string | null }>;
  boards: Array<{ sourceBoardId: number; creationDate: string | null }>;
  users: Array<{ sourceUserId: number; joiningDate: string | null }>;
  workItems: Array<{
    sourceWorkItemId: number;
    creationDate: string | null;
    updateDate: string | null;
    completionDate: string | null;
  }>;
  subtasks: Array<{ sourceSubtaskId: number; creationDate: string | null }>;
}

export interface ImportResultReport {
  mode: "dry-run" | "execute";
  zipHash: string;
  sourceProjectId: number;
  destinationProjectId: number | null;
  created: Record<string, number>;
  reused: Record<string, number>;
  skipped: Record<string, number>;
  warnings: ImportWarning[];
  completedPhases: ImportPhase[];
  classifications: ImportClassification[];
  sourceTimestamps: SourceTimestampReport;
}

export interface ImportReports {
  preflightReport: Record<string, unknown>;
  importPlan: Record<string, unknown>;
  idMapping: ImportState["mappings"];
  userMapping: UserMappingReportEntry[];
  unresolvedAssignments: UnresolvedAssignment[];
  attachmentPlaceholders: AttachmentPlaceholder[];
  importResult: ImportResultReport;
  verificationReport?: unknown;
}

export interface ImportExecutionResult {
  dryRun: boolean;
  state?: ImportState;
  reports: ImportReports;
}

export interface ExecuteImportDependencies {
  client: ImportClient;
  stateStore: ImportStateStore;
}
