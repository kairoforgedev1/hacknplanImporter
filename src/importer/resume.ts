import type { ImportState, MappingKind } from "../state/index.js";
import { StateConsistencyError } from "./errors.js";
import { assertDestinationIsNotSource } from "./safety.js";
import type { ImportClient, ImportDataset } from "./types.js";

export async function validateMappedResources(input: {
  state: ImportState;
  dataset: ImportDataset;
  client: ImportClient;
}): Promise<void> {
  const destinationProjectId = input.state.destinationProjectId;
  if (destinationProjectId === undefined) {
    if (hasAnyMappings(input.state)) {
      throw new StateConsistencyError("State has resource mappings but no destination project ID");
    }
    return;
  }

  assertDestinationIsNotSource(input.dataset.sourceProject.id, destinationProjectId);
  assertMappingSourcesKnown(input.state, input.dataset);
  assertMappingDestinationsUnique(input.state);
  assertOperationSourcesKnown(input.state, input.dataset);
  assertCompletedPhaseConsistency(input.state, input.dataset);

  const project = await input.client.getProject(destinationProjectId);
  if (project.id !== destinationProjectId) {
    throw new StateConsistencyError("Destination project mapping no longer resolves to the expected project");
  }
  const projectMapping = input.state.mappings.project[String(input.dataset.sourceProject.id)];
  if (projectMapping !== destinationProjectId) {
    throw new StateConsistencyError("Source-to-destination project mapping is inconsistent");
  }

  const [milestones, boards, users, workItems, categories, stages, importanceLevels, tags] =
    await Promise.all([
      input.client.listMilestones(destinationProjectId),
      input.client.listBoards(destinationProjectId),
      input.client.listProjectUsers(destinationProjectId),
      input.client.listWorkItems(destinationProjectId),
      input.client.listCategories(destinationProjectId),
      input.client.listStages(destinationProjectId),
      input.client.listImportanceLevels(destinationProjectId),
      input.client.listTags(destinationProjectId),
    ]);

  assertMappingsExist("milestones", input.state, milestones);
  assertMappingsExist("boards", input.state, boards);
  assertMappingsExist("users", input.state, users);
  assertMappingsExist("workItems", input.state, workItems);
  assertMappingsExist("categories", input.state, categories);
  assertMappingsExist("stages", input.state, stages);
  assertMappingsExist("importanceLevels", input.state, importanceLevels);
  assertMappingsExist("tags", input.state, tags);

  if (Object.keys(input.state.mappings.subtasks).length > 0) {
    if (input.client.listSubtasks === undefined) {
      throw new StateConsistencyError("Client cannot validate persisted subtask mappings");
    }
    const subtasks = await input.client.listSubtasks(destinationProjectId);
    assertMappingsExist("subtasks", input.state, subtasks);
  }
  if (Object.keys(input.state.mappings.attachments).length > 0) {
    if (input.client.listAttachments === undefined) {
      throw new StateConsistencyError("Client cannot validate persisted attachment mappings");
    }
    const attachmentIds = new Set<number>();
    for (const destinationWorkItemId of new Set(Object.values(input.state.mappings.workItems))) {
      const attachments = await input.client.listAttachments(
        destinationProjectId,
        destinationWorkItemId,
      );
      for (const attachment of attachments) attachmentIds.add(attachment.id);
    }
    for (const [sourceId, destinationId] of Object.entries(input.state.mappings.attachments)) {
      if (!attachmentIds.has(destinationId)) {
        throw new StateConsistencyError(
          `Persisted attachment mapping ${sourceId} -> ${String(destinationId)} no longer exists`,
        );
      }
    }
  }
}

function assertMappingDestinationsUnique(state: ImportState): void {
  for (const [kind, mapping] of Object.entries(state.mappings) as Array<
    [MappingKind, Record<string, number>]
  >) {
    const sourceByDestination = new Map<number, string>();
    for (const [sourceId, destinationId] of Object.entries(mapping)) {
      const previous = sourceByDestination.get(destinationId);
      if (previous !== undefined && previous !== sourceId) {
        throw new StateConsistencyError(
          `Persisted ${kind} mappings ${previous} and ${sourceId} both point to destination ID ${String(destinationId)}`,
        );
      }
      sourceByDestination.set(destinationId, sourceId);
    }
  }
}

function assertOperationSourcesKnown(state: ImportState, dataset: ImportDataset): void {
  const workItemIds = keySet(dataset.workItems);
  const expected: Record<keyof ImportState["operations"], Set<string>> = {
    invitations: keySet(dataset.users),
    stages: workItemIds,
    assignments: new Set(
      dataset.assignments.map(
        (item) => `${String(item.workItemId)}:${String(item.userId)}`,
      ),
    ),
    parents: new Set(
      dataset.workItems
        .filter((item) => item.parentUserStoryId !== null)
        .map((item) => String(item.id)),
    ),
    workItemTags: new Set(
      dataset.workItemTags.map(
        (item) => `${String(item.workItemId)}:${String(item.tagId)}`,
      ),
    ),
    dependencies: new Set(
      dataset.dependencies.map(
        (item) =>
          `${String(item.workItemId)}:${String(item.dependencyWorkItemId)}`,
      ),
    ),
  };
  for (const [operation, completed] of Object.entries(state.operations) as Array<
    [keyof ImportState["operations"], Record<string, true>]
  >) {
    for (const key of Object.keys(completed)) {
      if (!expected[operation].has(key)) {
        throw new StateConsistencyError(
          `Persisted ${operation} operation refers to unknown source key ${key}`,
        );
      }
    }
  }
}

function assertCompletedPhaseConsistency(state: ImportState, dataset: ImportDataset): void {
  const completed = new Set(state.completedPhases);
  const requireCount = (
    phase: (typeof state.completedPhases)[number],
    label: string,
    actual: number,
    expected: number,
  ): void => {
    if (completed.has(phase) && actual !== expected) {
      throw new StateConsistencyError(
        `Completed ${phase} phase has ${String(actual)} ${label}; expected ${String(expected)}`,
      );
    }
  };
  if (completed.has("target") && state.destinationProjectId === undefined) {
    throw new StateConsistencyError("Completed target phase has no destination project ID");
  }
  requireCount(
    "master-data",
    "category mappings",
    Object.keys(state.mappings.categories).length,
    dataset.categories.length,
  );
  requireCount(
    "master-data",
    "stage mappings",
    Object.keys(state.mappings.stages).length,
    dataset.stages.length,
  );
  requireCount(
    "master-data",
    "importance-level mappings",
    Object.keys(state.mappings.importanceLevels).length,
    dataset.importanceLevels.length,
  );
  requireCount(
    "users",
    "user mappings",
    Object.keys(state.mappings.users).length,
    dataset.users.length,
  );
  requireCount(
    "milestones",
    "milestone mappings",
    Object.keys(state.mappings.milestones).length,
    dataset.milestones.length,
  );
  requireCount(
    "boards",
    "board mappings",
    Object.keys(state.mappings.boards).length,
    dataset.boards.length,
  );
  requireCount(
    "work-items",
    "work-item mappings",
    Object.keys(state.mappings.workItems).length,
    dataset.workItems.length,
  );
  requireCount(
    "stages",
    "applied stage operations",
    Object.keys(state.operations.stages).length,
    dataset.workItems.length,
  );
  requireCount(
    "assignments",
    "assignment operations",
    Object.keys(state.operations.assignments).length,
    dataset.assignments.length,
  );
}

function assertMappingSourcesKnown(state: ImportState, dataset: ImportDataset): void {
  const expected: Partial<Record<MappingKind, Set<string>>> = {
    project: new Set([String(dataset.sourceProject.id)]),
    milestones: keySet(dataset.milestones),
    boards: keySet(dataset.boards),
    users: keySet(dataset.users),
    workItems: keySet(dataset.workItems),
    categories: keySet(dataset.categories),
    stages: keySet(dataset.stages),
    importanceLevels: keySet(dataset.importanceLevels),
    tags: keySet(dataset.tags),
    subtasks: new Set(
      dataset.subtasks.map((item) => `${String(item.workItemId)}:${String(item.id)}`),
    ),
  };
  for (const [kind, sourceIds] of Object.entries(expected) as Array<
    [MappingKind, Set<string>]
  >) {
    for (const sourceId of Object.keys(state.mappings[kind])) {
      if (!sourceIds.has(sourceId)) {
        throw new StateConsistencyError(
          `Persisted ${kind} mapping refers to unknown source ID ${sourceId}`,
        );
      }
    }
  }
  const workItemIds = keySet(dataset.workItems);
  for (const attachmentKey of Object.keys(state.mappings.attachments)) {
    const separator = attachmentKey.indexOf(":");
    if (separator <= 0 || !workItemIds.has(attachmentKey.slice(0, separator))) {
      throw new StateConsistencyError(
        `Persisted attachment mapping has invalid source key ${attachmentKey}`,
      );
    }
  }
}

function keySet(values: Array<{ id: number }>): Set<string> {
  return new Set(values.map((value) => String(value.id)));
}

function assertMappingsExist(
  kind: Exclude<MappingKind, "project" | "attachments">,
  state: ImportState,
  resources: Array<{ id: number }>,
): void {
  const existing = new Set(resources.map((resource) => resource.id));
  for (const [sourceId, destinationId] of Object.entries(state.mappings[kind])) {
    if (!existing.has(destinationId)) {
      throw new StateConsistencyError(
        `Persisted ${kind} mapping ${sourceId} -> ${String(destinationId)} no longer exists`,
      );
    }
  }
}

function hasAnyMappings(state: ImportState): boolean {
  return Object.values(state.mappings).some((mapping) => Object.keys(mapping).length > 0);
}
