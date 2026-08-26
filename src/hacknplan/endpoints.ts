function resourceId(value: number, label: string, allowZero = false): string {
  const minimum = allowZero ? 0 : 1;
  if (!Number.isInteger(value) || value < minimum) {
    throw new RangeError(`${label} must be an integer greater than or equal to ${minimum}.`);
  }
  return String(value);
}

function projectRoot(projectId: number): string {
  return `/v0/projects/${resourceId(projectId, "projectId")}`;
}

/**
 * The only source of HacknPlan REST paths used by the client. Keeping the
 * beta-v0 surface here makes an eventual API-version migration mechanical.
 */
export const hacknPlanEndpoints = Object.freeze({
  currentUser: (): string => "/v0/users/me",
  projects: (): string => "/v0/projects",
  project: (projectId: number): string => projectRoot(projectId),

  projectUsers: (projectId: number): string => `${projectRoot(projectId)}/users`,
  projectUser: (projectId: number, userId: number): string =>
    `${projectRoot(projectId)}/users/${resourceId(userId, "userId")}`,

  milestones: (projectId: number): string => `${projectRoot(projectId)}/milestones`,
  milestone: (projectId: number, milestoneId: number): string =>
    `${projectRoot(projectId)}/milestones/${resourceId(milestoneId, "milestoneId")}`,

  boards: (projectId: number): string => `${projectRoot(projectId)}/boards`,
  board: (projectId: number, boardId: number): string =>
    `${projectRoot(projectId)}/boards/${resourceId(boardId, "boardId")}`,
  defaultBoard: (projectId: number): string => `${projectRoot(projectId)}/boards/default`,

  categories: (projectId: number): string => `${projectRoot(projectId)}/categories`,
  category: (projectId: number, categoryId: number): string =>
    `${projectRoot(projectId)}/categories/${resourceId(categoryId, "categoryId", true)}`,
  stages: (projectId: number): string => `${projectRoot(projectId)}/stages`,
  stage: (projectId: number, stageId: number): string =>
    `${projectRoot(projectId)}/stages/${resourceId(stageId, "stageId")}`,
  importanceLevels: (projectId: number): string =>
    `${projectRoot(projectId)}/importancelevels`,
  importanceLevel: (projectId: number, importanceLevelId: number): string =>
    `${projectRoot(projectId)}/importancelevels/${resourceId(
      importanceLevelId,
      "importanceLevelId",
    )}`,

  projectTags: (projectId: number): string => `${projectRoot(projectId)}/tags`,
  projectTag: (projectId: number, tagId: number): string =>
    `${projectRoot(projectId)}/tags/${resourceId(tagId, "tagId")}`,

  workItems: (projectId: number): string => `${projectRoot(projectId)}/workitems`,
  workItem: (projectId: number, workItemId: number): string =>
    `${projectRoot(projectId)}/workitems/${resourceId(workItemId, "workItemId")}`,
  workItemUsers: (projectId: number, workItemId: number): string =>
    `${hacknPlanEndpoints.workItem(projectId, workItemId)}/users`,
  workItemSubTasks: (projectId: number, workItemId: number): string =>
    `${hacknPlanEndpoints.workItem(projectId, workItemId)}/subtasks`,
  workItemSubTask: (projectId: number, workItemId: number, subTaskId: number): string =>
    `${hacknPlanEndpoints.workItemSubTasks(projectId, workItemId)}/${resourceId(
      subTaskId,
      "subTaskId",
    )}`,
  workItemDependencies: (projectId: number, workItemId: number): string =>
    `${hacknPlanEndpoints.workItem(projectId, workItemId)}/dependencies`,
  workItemTags: (projectId: number, workItemId: number): string =>
    `${hacknPlanEndpoints.workItem(projectId, workItemId)}/tags`,
  workItemAttachments: (projectId: number, workItemId: number): string =>
    `${hacknPlanEndpoints.workItem(projectId, workItemId)}/attachments`,
  workItemAttachment: (
    projectId: number,
    workItemId: number,
    attachmentId: number,
  ): string =>
    `${hacknPlanEndpoints.workItemAttachments(projectId, workItemId)}/${resourceId(
      attachmentId,
      "attachmentId",
    )}`,

  projectFiles: (projectId: number): string => `${projectRoot(projectId)}/files`,
  projectStorage: (projectId: number): string => `${projectRoot(projectId)}/storage`,
});

export function withQuery(
  path: string,
  values: Readonly<Record<string, string | number | boolean | undefined>>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) {
      query.set(key, String(value));
    }
  }
  const serialized = query.toString();
  return serialized.length === 0 ? path : `${path}?${serialized}`;
}
