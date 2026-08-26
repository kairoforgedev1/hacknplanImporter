import { StateConsistencyError } from "../importer/errors.js";
import { descriptionForImport } from "../importer/source-metadata.js";
import type {
  ApiNamedValue,
  ApiWorkItem,
  ImportClassification,
  ImportClient,
  ImportDataset,
} from "../importer/types.js";
import type { ImportState } from "../state/index.js";
import type {
  VerificationDifference,
  VerificationDistribution,
  VerificationEntityCounts,
  VerificationFieldCoverage,
  VerificationReport,
} from "./types.js";

type VerificationEntity = VerificationDifference["entity"];
type DistributionField = "categoryId" | "stageId" | "importanceLevelId";
type DistributionMapping = "categories" | "stages" | "importanceLevels";

interface AssignmentIntegrity {
  expected: number;
  resolvable: number;
  verified: number;
  missing: number;
  unresolved: number;
  unsupported: number;
}

interface ParentIntegrity {
  expected: number;
  verified: number;
  missing: number;
}

export async function verifyImport(input: {
  dataset: ImportDataset;
  state: ImportState;
  client: Pick<
    ImportClient,
    | "getProject"
    | "listMilestones"
    | "listBoards"
    | "listWorkItems"
    | "listCategories"
    | "listStages"
    | "listImportanceLevels"
  >;
  now?: Date;
}): Promise<VerificationReport> {
  const destinationProjectId = input.state.destinationProjectId;
  if (destinationProjectId === undefined) {
    throw new StateConsistencyError("Cannot verify an import without a destination project mapping");
  }
  if (destinationProjectId === input.dataset.sourceProject.id) {
    throw new StateConsistencyError("The source project cannot be verified as an import destination");
  }

  const [project, milestones, boards, workItems, categories, stages, importanceLevels] =
    await Promise.all([
      input.client.getProject(destinationProjectId),
      input.client.listMilestones(destinationProjectId),
      input.client.listBoards(destinationProjectId),
      input.client.listWorkItems(destinationProjectId),
      input.client.listCategories(destinationProjectId),
      input.client.listStages(destinationProjectId),
      input.client.listImportanceLevels(destinationProjectId),
    ]);

  const differences: VerificationDifference[] = [];
  const coverage = new CoverageTracker();
  if (project.id !== destinationProjectId) {
    differences.push({
      kind: "missing",
      entity: "project",
      sourceId: String(input.dataset.sourceProject.id),
      expected: destinationProjectId,
      actual: project.id,
      message: "Destination project lookup returned an unexpected project ID",
    });
  }
  const mappedProjectId = input.state.mappings.project[String(input.dataset.sourceProject.id)];
  if (mappedProjectId !== destinationProjectId) {
    differences.push({
      kind: "mismatch",
      entity: "project",
      sourceId: String(input.dataset.sourceProject.id),
      expected: destinationProjectId,
      actual: mappedProjectId,
      message: "Persisted source-project mapping does not match the destination project",
    });
  }
  if (input.state.destinationCreatedByImporter) {
    compareField(differences, coverage, "project", String(input.dataset.sourceProject.id), "name", input.dataset.sourceProject.name, project.name, project.id);
    compareField(differences, coverage, "project", String(input.dataset.sourceProject.id), "description", input.dataset.sourceProject.description, project.description ?? "", project.id);
    compareField(differences, coverage, "project", String(input.dataset.sourceProject.id), "generalInfo", input.dataset.sourceProject.info, project.generalInfo ?? "", project.id);
  } else {
    reportPreservedTargetField(differences, coverage, "name", input.dataset.sourceProject.name, project.name, project.id);
    reportPreservedTargetField(differences, coverage, "description", input.dataset.sourceProject.description, project.description ?? "", project.id);
    reportPreservedTargetField(differences, coverage, "generalInfo", input.dataset.sourceProject.info, project.generalInfo ?? "", project.id);
  }

  assertMappingInjectivity(input.state, differences);
  reportUnknownMappingSources(
    "milestone",
    input.state.mappings.milestones,
    input.dataset.milestones.map((item) => item.id),
    differences,
  );
  reportUnknownMappingSources(
    "board",
    input.state.mappings.boards,
    input.dataset.boards.map((item) => item.id),
    differences,
  );
  reportUnknownMappingSources(
    "work-item",
    input.state.mappings.workItems,
    input.dataset.workItems.map((item) => item.id),
    differences,
  );

  const milestoneById = byId(milestones);
  if (input.state.destinationCreatedByImporter) {
    reportUnexpectedDestinationResources(
      "milestone",
      milestones,
      input.state.mappings.milestones,
      differences,
    );
  }
  let foundMilestones = 0;
  for (const source of input.dataset.milestones) {
    const mappedId = input.state.mappings.milestones[String(source.id)];
    const target = mappedId === undefined ? undefined : milestoneById.get(mappedId);
    if (mappedId === undefined || target === undefined) {
      differences.push(missing("milestone", source.id, `Mapped milestone ${source.name} was not found`, mappedId));
      continue;
    }
    foundMilestones += 1;
    compareField(differences, coverage, "milestone", String(source.id), "name", source.name, target.name, target.id);
    compareField(differences, coverage, "milestone", String(source.id), "generalInfo", source.info, target.generalInfo ?? "", target.id);
    compareOptionalDate(differences, coverage, "milestone", String(source.id), "startingDate", source.startingDate, target.startingDate, target.id);
    compareOptionalDate(differences, coverage, "milestone", String(source.id), "dueDate", source.dueDate, target.dueDate, target.id);
  }

  const boardById = byId(boards);
  if (input.state.destinationCreatedByImporter) {
    reportUnexpectedDestinationResources(
      "board",
      boards,
      input.state.mappings.boards,
      differences,
    );
  }
  let foundBoards = 0;
  for (const source of input.dataset.boards) {
    const mappedId = input.state.mappings.boards[String(source.id)];
    const target = mappedId === undefined ? undefined : boardById.get(mappedId);
    if (mappedId === undefined || target === undefined) {
      differences.push(missing("board", source.id, `Mapped board ${source.name} was not found`, mappedId));
      continue;
    }
    foundBoards += 1;
    compareField(differences, coverage, "board", String(source.id), "name", source.name, target.name, target.id);
    compareField(differences, coverage, "board", String(source.id), "description", source.description, target.description ?? "", target.id);
    compareField(differences, coverage, "board", String(source.id), "generalInfo", source.info, target.generalInfo ?? "", target.id);
    const expectedMilestone = source.milestoneId === null ? null : (input.state.mappings.milestones[String(source.milestoneId)] ?? null);
    compareField(differences, coverage, "board", String(source.id), "milestoneId", expectedMilestone, target.milestoneId ?? null, target.id);
    compareOptionalDate(differences, coverage, "board", String(source.id), "startingDate", source.startingDate, target.startingDate, target.id);
    compareOptionalDate(differences, coverage, "board", String(source.id), "dueDate", source.dueDate, target.dueDate, target.id);
  }

  const workItemById = byId(workItems);
  if (input.state.destinationCreatedByImporter) {
    reportUnexpectedDestinationResources(
      "work-item",
      workItems,
      input.state.mappings.workItems,
      differences,
    );
  }
  const appendMetadata = input.state.appendSourceMetadata === true;
  let exactDescriptions = 0;
  let lineEndingOnlyDifferences = 0;
  let descriptionMismatches = 0;
  let foundWorkItems = 0;
  const expectedBacklogIds = input.dataset.workItems
    .filter((item) => item.boardId === null)
    .map((item) => item.id);
  const foundBacklogIds: number[] = [];
  const mismatchedBacklogIds: number[] = [];
  const parentIntegrity: ParentIntegrity = { expected: 0, verified: 0, missing: 0 };

  for (const source of input.dataset.workItems) {
    const sourceId = String(source.id);
    const mappedId = input.state.mappings.workItems[sourceId];
    const target = mappedId === undefined ? undefined : workItemById.get(mappedId);
    if (mappedId === undefined || target === undefined) {
      differences.push(missing("work-item", source.id, `Mapped work item ${source.title} was not found`, mappedId));
      if (source.boardId === null) mismatchedBacklogIds.push(source.id);
      if (source.parentUserStoryId !== null) {
        parentIntegrity.expected += 1;
        parentIntegrity.missing += 1;
      }
      continue;
    }
    foundWorkItems += 1;
    compareField(differences, coverage, "work-item", sourceId, "title", source.title, target.title, target.id);

    const expectedDescription = descriptionForImport(source, appendMetadata);
    if (expectedDescription === target.description) {
      exactDescriptions += 1;
      coverage.match("work-item.description");
    } else if (normalizeLineEndings(expectedDescription) === normalizeLineEndings(target.description)) {
      lineEndingOnlyDifferences += 1;
      coverage.mismatch("work-item.description");
      differences.push({ kind: "normalized", entity: "work-item", sourceId, destinationId: target.id, field: "description", expected: expectedDescription, actual: target.description, message: "Description differs only by newline normalization" });
    } else {
      descriptionMismatches += 1;
      coverage.mismatch("work-item.description");
      differences.push({ kind: "mismatch", entity: "work-item", sourceId, destinationId: target.id, field: "description", expected: expectedDescription, actual: target.description, message: "Description content differs" });
    }

    const expectedBoardId = source.boardId === null ? 0 : input.state.mappings.boards[String(source.boardId)];
    compareField(differences, coverage, "work-item", sourceId, "boardId", expectedBoardId, target.boardId, target.id);
    if (source.boardId === null) {
      if (target.boardId === 0) foundBacklogIds.push(source.id);
      else {
        mismatchedBacklogIds.push(source.id);
        differences.push({ kind: "mismatch", entity: "backlog", sourceId, destinationId: target.id, field: "boardId", expected: 0, actual: target.boardId, message: "Source backlog item is not in the destination backlog" });
      }
    }

    compareExposedField(differences, coverage, "work-item", sourceId, "categoryId", input.state.mappings.categories[String(source.categoryId)], target.categoryId, target.id);
    compareExposedField(differences, coverage, "work-item", sourceId, "stageId", input.state.mappings.stages[String(source.stageId)], target.stageId, target.id);
    compareExposedField(differences, coverage, "work-item", sourceId, "importanceLevelId", input.state.mappings.importanceLevels[String(source.importanceLevelId)], target.importanceLevelId, target.id);
    compareExposedField(differences, coverage, "work-item", sourceId, "estimatedCost", source.estimatedCost, target.estimatedCost, target.id);
    compareFinalCost(
      differences,
      coverage,
      sourceId,
      source.finalCost,
      target.finalCost,
      target.id,
    );
    compareOptionalScalar(differences, coverage, "work-item", sourceId, "isStory", source.isStory, target.isStory, target.id, true);
    compareOptionalDate(differences, coverage, "work-item", sourceId, "startingDate", source.startingDate, target.startingDate, target.id);
    compareOptionalDate(differences, coverage, "work-item", sourceId, "dueDate", source.dueDate, target.dueDate, target.id);

    const expectedParentId = source.parentUserStoryId === null ? null : input.state.mappings.workItems[String(source.parentUserStoryId)];
    const actualParentId = target.parentUserStoryId ?? null;
    if (source.parentUserStoryId !== null) parentIntegrity.expected += 1;
    if (expectedParentId === actualParentId) {
      coverage.match("work-item.parentUserStoryId");
      if (source.parentUserStoryId !== null) parentIntegrity.verified += 1;
    } else {
      coverage.mismatch("work-item.parentUserStoryId");
      if (source.parentUserStoryId !== null) parentIntegrity.missing += 1;
      differences.push({ kind: source.parentUserStoryId === null ? "unexpected" : "missing", entity: "parent-relationship", sourceId, destinationId: target.id, field: "parentUserStoryId", expected: expectedParentId, actual: actualParentId, message: source.parentUserStoryId === null ? "Destination work item has an unexpected parent story" : "Mapped parent-story relationship was not found" });
    }
  }

  const assignmentIntegrity = verifyAssignments(input.dataset, input.state, workItemById, differences);
  const categoryDistribution = distribution(input.dataset, input.state, workItemById, categories, "categoryId", "categories");
  const stageDistribution = distribution(input.dataset, input.state, workItemById, stages, "stageId", "stages");
  const importanceDistribution = distribution(input.dataset, input.state, workItemById, importanceLevels, "importanceLevelId", "importanceLevels");
  compareDistributions(differences, "category", categoryDistribution);
  compareDistributions(differences, "stage", stageDistribution);
  compareDistributions(differences, "importance", importanceDistribution);

  const counts = {
    milestones: entityCounts(input.dataset.milestones.length, input.state.mappings.milestones, foundMilestones),
    boards: entityCounts(input.dataset.boards.length, input.state.mappings.boards, foundBoards),
    workItems: entityCounts(input.dataset.workItems.length, input.state.mappings.workItems, foundWorkItems),
  };
  const classifications = verificationClassifications(input.dataset, input.state, counts, assignmentIntegrity, parentIntegrity, differences);

  return {
    ok: differences.every(
      (difference) =>
        difference.kind === "unsupported" ||
        difference.kind === "unresolved" ||
        difference.kind === "normalized",
    ),
    sourceProjectId: input.dataset.sourceProject.id,
    destinationProjectId,
    expectedWorkItems: input.dataset.workItems.length,
    mappedWorkItems: Object.keys(input.state.mappings.workItems).length,
    foundWorkItems,
    counts,
    backlogSourceWorkItemIds: [...expectedBacklogIds],
    distributions: { categories: categoryDistribution, stages: stageDistribution, importanceLevels: importanceDistribution },
    descriptionIntegrity: { exact: exactDescriptions, lineEndingOnlyDifferences, mismatches: descriptionMismatches },
    backlogIntegrity: { expectedSourceWorkItemIds: expectedBacklogIds, foundSourceWorkItemIds: foundBacklogIds, mismatchedSourceWorkItemIds: mismatchedBacklogIds },
    assignmentIntegrity,
    parentRelationshipIntegrity: parentIntegrity,
    fieldCoverage: coverage.toRecord(),
    sourceMetadata: { appendSourceMetadata: appendMetadata, immutableTimestampsPersistedInState: input.state.sourceSnapshot !== undefined },
    classifications,
    differences,
    verifiedAt: (input.now ?? new Date()).toISOString(),
  };
}

function verifyAssignments(dataset: ImportDataset, state: ImportState, workItems: Map<number, ApiWorkItem>, differences: VerificationDifference[]): AssignmentIntegrity {
  const result: AssignmentIntegrity = { expected: dataset.assignments.length, resolvable: 0, verified: 0, missing: 0, unresolved: 0, unsupported: 0 };
  const bySourceWorkItem = new Map<number, ImportDataset["assignments"]>();
  for (const assignment of dataset.assignments) {
    const values = bySourceWorkItem.get(assignment.workItemId) ?? [];
    values.push(assignment);
    bySourceWorkItem.set(assignment.workItemId, values);
    const destinationWorkItemId = state.mappings.workItems[String(assignment.workItemId)];
    const destinationUserId = state.mappings.users[String(assignment.userId)];
    if (destinationUserId === undefined) {
      result.unresolved += 1;
      differences.push({ kind: "unresolved", entity: "assignment", sourceId: `${String(assignment.workItemId)}:${String(assignment.userId)}`, message: "Source user has no destination mapping" });
      continue;
    }
    result.resolvable += 1;
    const target = destinationWorkItemId === undefined ? undefined : workItems.get(destinationWorkItemId);
    if (target === undefined) {
      result.missing += 1;
      differences.push({ kind: "missing", entity: "assignment", sourceId: `${String(assignment.workItemId)}:${String(assignment.userId)}`, expected: destinationUserId, message: "Destination work item for assignment was not found" });
      continue;
    }
    if (target.assigneeIds === undefined) {
      result.unsupported += 1;
      differences.push({ kind: "unsupported", entity: "assignment", sourceId: `${String(assignment.workItemId)}:${String(assignment.userId)}`, destinationId: target.id, message: "Work-item response did not expose assignments for independent verification" });
    } else if (!target.assigneeIds.includes(destinationUserId)) {
      result.missing += 1;
      differences.push({ kind: "missing", entity: "assignment", sourceId: `${String(assignment.workItemId)}:${String(assignment.userId)}`, destinationId: target.id, expected: destinationUserId, actual: target.assigneeIds, message: "Mapped assignment was not found on the destination work item" });
    } else result.verified += 1;
  }

  for (const sourceWorkItem of dataset.workItems) {
    const sourceWorkItemId = sourceWorkItem.id;
    const assignments = bySourceWorkItem.get(sourceWorkItemId) ?? [];
    const destinationWorkItemId = state.mappings.workItems[String(sourceWorkItemId)];
    const target = destinationWorkItemId === undefined ? undefined : workItems.get(destinationWorkItemId);
    if (target?.assigneeIds === undefined) continue;
    const expected = assignments.map((assignment) => state.mappings.users[String(assignment.userId)]);
    if (expected.some((userId) => userId === undefined)) continue;
    const expectedSet = new Set(expected as number[]);
    for (const actualUserId of new Set(target.assigneeIds)) {
      if (!expectedSet.has(actualUserId)) {
        differences.push({ kind: "unexpected", entity: "assignment", sourceId: String(sourceWorkItemId), destinationId: target.id, expected: [...expectedSet], actual: target.assigneeIds, message: `Destination work item has unexpected assignee ${String(actualUserId)}` });
      }
    }
  }
  return result;
}

function distribution(dataset: ImportDataset, state: ImportState, workItems: Map<number, ApiWorkItem>, masterValues: ApiNamedValue[], field: DistributionField, mapping: DistributionMapping): VerificationDistribution {
  const nameById = new Map(masterValues.map((value) => [value.id, value.name]));
  const sourceNames = new Map((mapping === "categories" ? dataset.categories : mapping === "stages" ? dataset.stages : dataset.importanceLevels).map((value) => [value.id, value.name]));
  const expected: Record<string, number> = {};
  const actual: Record<string, number> = {};
  let unavailable = 0;
  for (const source of dataset.workItems) {
    const sourceMasterId = field === "categoryId" ? source.categoryId : field === "stageId" ? source.stageId : source.importanceLevelId;
    const expectedName = sourceNames.get(sourceMasterId) ?? `source:${String(sourceMasterId)}`;
    expected[expectedName] = (expected[expectedName] ?? 0) + 1;
    const destinationWorkItemId = state.mappings.workItems[String(source.id)];
    const target = destinationWorkItemId === undefined ? undefined : workItems.get(destinationWorkItemId);
    if (target !== undefined) {
      const targetMasterId = target[field];
      if (targetMasterId === undefined) unavailable += 1;
      else {
        const actualName = nameById.get(targetMasterId) ?? `destination:${String(targetMasterId)}`;
        actual[actualName] = (actual[actualName] ?? 0) + 1;
      }
    }
  }
  return { expected, actual, ...(unavailable === 0 ? {} : { unavailable }) };
}

function compareDistributions(differences: VerificationDifference[], label: string, value: VerificationDistribution): void {
  if ((value.unavailable ?? 0) > 0) {
    differences.push({ kind: "unsupported", entity: "distribution", sourceId: label, field: label, actual: { unavailable: value.unavailable }, message: `${label} distribution could not be fully verified because some API responses omitted the field` });
    return;
  }
  const names = new Set([...Object.keys(value.expected), ...Object.keys(value.actual)]);
  for (const name of names) {
    const expected = value.expected[name] ?? 0;
    const actual = value.actual[name] ?? 0;
    if (expected !== actual) differences.push({ kind: "mismatch", entity: "distribution", sourceId: `${label}:${name}`, expected, actual, message: `${label} distribution differs for ${name}` });
  }
}

function compareField(differences: VerificationDifference[], coverage: CoverageTracker, entity: VerificationEntity, sourceId: string, field: string, expected: unknown, actual: unknown, destinationId?: number): void {
  const key = `${entity}.${field}`;
  if (expected === actual) {
    coverage.match(key);
    return;
  }
  coverage.mismatch(key);
  differences.push({ kind: "mismatch", entity, sourceId, ...(destinationId === undefined ? {} : { destinationId }), field, expected, actual, message: `${entity} ${field} differs` });
}

function reportPreservedTargetField(
  differences: VerificationDifference[],
  coverage: CoverageTracker,
  field: string,
  sourceValue: unknown,
  targetValue: unknown,
  destinationId: number,
): void {
  coverage.unsupported(`project.${field}`);
  differences.push({
    kind: "unsupported",
    entity: "project",
    destinationId,
    field,
    expected: sourceValue,
    actual: targetValue,
    message: `Existing-target mode intentionally preserves destination project ${field}`,
  });
}

function compareExposedField(differences: VerificationDifference[], coverage: CoverageTracker, entity: VerificationEntity, sourceId: string, field: string, expected: unknown, actual: unknown, destinationId: number): void {
  const key = `${entity}.${field}`;
  if (actual === undefined) {
    coverage.unsupported(key);
    differences.push({ kind: "unsupported", entity, sourceId, destinationId, field, expected, message: `${entity} response did not expose ${field} for independent verification` });
    return;
  }
  compareField(differences, coverage, entity, sourceId, field, expected, actual, destinationId);
}

function compareOptionalScalar(differences: VerificationDifference[], coverage: CoverageTracker, entity: VerificationEntity, sourceId: string, field: string, expected: unknown, actual: unknown, destinationId: number, requireExposure = false): void {
  if (actual === undefined) {
    coverage.unsupported(`${entity}.${field}`);
    if (requireExposure) differences.push({ kind: "unsupported", entity, sourceId, destinationId, field, expected, message: `${entity} response did not expose ${field} for independent verification` });
    return;
  }
  compareField(differences, coverage, entity, sourceId, field, expected, actual, destinationId);
}

function compareFinalCost(
  differences: VerificationDifference[],
  coverage: CoverageTracker,
  sourceId: string,
  expected: number,
  actual: number | undefined,
  destinationId: number,
): void {
  const key = "work-item.finalCost";
  if (actual === expected) {
    coverage.match(key);
    return;
  }
  if (actual === undefined || expected !== 0) {
    coverage.unsupported(key);
    differences.push({
      kind: "unsupported",
      entity: "work-item",
      sourceId,
      destinationId,
      field: "finalCost",
      expected,
      ...(actual === undefined ? {} : { actual }),
      message:
        expected === 0
          ? "Work-item response did not expose final/logged cost for independent verification"
          : "Historical final/logged cost cannot be recreated without supported work-log restoration",
    });
    return;
  }
  compareField(
    differences,
    coverage,
    "work-item",
    sourceId,
    "finalCost",
    expected,
    actual,
    destinationId,
  );
}

function compareOptionalDate(differences: VerificationDifference[], coverage: CoverageTracker, entity: VerificationEntity, sourceId: string, field: string, expected: string | null | undefined, actual: string | null | undefined, destinationId: number): void {
  const expectedValue = emptyToNull(expected);
  const actualValue = emptyToNull(actual);
  const key = `${entity}.${field}`;
  if (expectedValue === null && actualValue === null) {
    coverage.match(key);
    return;
  }
  if (expectedValue !== null && actual === undefined) {
    coverage.unsupported(key);
    differences.push({ kind: "unsupported", entity, sourceId, destinationId, field, expected: expectedValue, message: `${entity} response did not expose ${field} for independent verification` });
    return;
  }
  if (datesEquivalent(expectedValue, actualValue)) {
    coverage.match(key);
    return;
  }
  coverage.mismatch(key);
  differences.push({ kind: "mismatch", entity, sourceId, destinationId, field, expected: expectedValue, actual: actualValue, message: `${entity} ${field} differs` });
}

function datesEquivalent(expected: string | null, actual: string | null): boolean {
  if (expected === null || actual === null) return expected === actual;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(expected)) return actual.slice(0, 10) === expected;
  const expectedTime = Date.parse(expected);
  const actualTime = Date.parse(actual);
  return Number.isFinite(expectedTime) && Number.isFinite(actualTime) ? expectedTime === actualTime : expected === actual;
}

function emptyToNull(value: string | null | undefined): string | null {
  return value === undefined || value === null || value === "" ? null : value;
}

function missing(entity: VerificationEntity, sourceId: number, message: string, destinationId?: number): VerificationDifference {
  return { kind: "missing", entity, sourceId: String(sourceId), ...(destinationId === undefined ? {} : { destinationId }), message };
}

function assertMappingInjectivity(state: ImportState, differences: VerificationDifference[]): void {
  for (const [kind, entity] of [["milestones", "milestone"], ["boards", "board"], ["workItems", "work-item"]] as const) {
    const sourceByDestination = new Map<number, string>();
    for (const [sourceId, destinationId] of Object.entries(state.mappings[kind])) {
      const previous = sourceByDestination.get(destinationId);
      if (previous !== undefined && previous !== sourceId) differences.push({ kind: "mismatch", entity, sourceId, destinationId, expected: "a unique destination mapping", actual: { alsoMappedFromSourceId: previous }, message: `Multiple source ${kind} map to the same destination ID` });
      else sourceByDestination.set(destinationId, sourceId);
    }
  }
}

function reportUnknownMappingSources(
  entity: "milestone" | "board" | "work-item",
  mapping: Record<string, number>,
  sourceIds: number[],
  differences: VerificationDifference[],
): void {
  const expected = new Set(sourceIds.map((id) => String(id)));
  for (const [sourceId, destinationId] of Object.entries(mapping)) {
    if (!expected.has(sourceId)) {
      differences.push({
        kind: "unexpected",
        entity,
        sourceId,
        destinationId,
        message: `Persisted ${entity} mapping refers to a source ID absent from the snapshot`,
      });
    }
  }
}

function reportUnexpectedDestinationResources(
  entity: "milestone" | "board" | "work-item",
  resources: Array<{ id: number; name?: string; title?: string }>,
  mapping: Record<string, number>,
  differences: VerificationDifference[],
): void {
  const mappedDestinationIds = new Set(Object.values(mapping));
  for (const resource of resources) {
    if (!mappedDestinationIds.has(resource.id)) {
      differences.push({
        kind: "unexpected",
        entity,
        destinationId: resource.id,
        actual: { name: resource.name ?? resource.title ?? "" },
        message: `Importer-created destination contains an unmapped ${entity} (possible interrupted-POST duplicate or external mutation)`,
      });
    }
  }
}

function entityCounts(expected: number, mapping: Record<string, number>, found: number): VerificationEntityCounts {
  return { expected, mapped: Object.keys(mapping).length, found };
}

function verificationClassifications(dataset: ImportDataset, state: ImportState, counts: VerificationReport["counts"], assignments: AssignmentIntegrity, parents: ParentIntegrity, differences: VerificationDifference[]): ImportClassification[] {
  const result: ImportClassification[] = [
    state.destinationCreatedByImporter
      ? {
          subject: "project metadata",
          status: differences.some(
            (difference) =>
              difference.entity === "project" && difference.kind === "mismatch",
          )
            ? "PARTIALLY RESTORED"
            : "RESTORED",
          detail: "Created-project mode verifies source name, description, and general info",
        }
      : {
          subject: "project metadata",
          status: "PARTIALLY RESTORED",
          detail:
            "Existing-target mode intentionally preserves the destination project's name, description, and general info",
        },
    verifiedEntityClassification("milestones", "milestone", counts.milestones, differences),
    verifiedEntityClassification("boards", "board", counts.boards, differences),
    verifiedEntityClassification("work items", "work-item", counts.workItems, differences),
    classificationFromCounts("assignments", assignments.expected, assignments.verified),
    classificationFromCounts("parent story relationships", parents.expected, parents.verified),
    { subject: "source immutable timestamps", status: "NOT RESTORABLE THROUGH CURRENT API", detail: "Historical creation/update/completion values are preserved locally but cannot be set through supported create APIs" },
    { subject: "exact board card ordering", status: "NOT PRESENT IN EXPORT", detail: "The source export does not contain a reliable board index" },
  ];
  result.push(dataset.attachmentPlaceholders.length > 0
    ? { subject: "attachment placeholder relationships", status: "UNRESOLVED", detail: "Verification cannot prove that exported $N tokens relink to uploaded attachment IDs", sourceCount: dataset.attachmentPlaceholders.length, restoredCount: 0 }
    : { subject: "attachment placeholder relationships", status: "NOT PRESENT IN EXPORT", detail: "No attachment-style placeholders were present", sourceCount: 0, restoredCount: 0 });
  return result;
}

function verifiedEntityClassification(subject: string, entity: VerificationEntity, counts: VerificationEntityCounts, differences: VerificationDifference[]): ImportClassification {
  if (counts.expected === 0) return classificationFromCounts(subject, 0, 0);
  const mismatchedSourceIds = new Set(
    differences
      .filter(
        (difference) =>
          difference.entity === entity &&
          difference.kind !== "unsupported" &&
          difference.kind !== "unresolved" &&
          difference.kind !== "normalized",
      )
      .map((difference) => difference.sourceId)
      .filter((sourceId): sourceId is string => sourceId !== undefined),
  );
  return classificationFromCounts(
    subject,
    counts.expected,
    Math.max(0, counts.found - mismatchedSourceIds.size),
  );
}

function classificationFromCounts(subject: string, expected: number, restored: number): ImportClassification {
  if (expected === 0) return { subject, status: "NOT PRESENT IN EXPORT", detail: `No ${subject} were present`, sourceCount: 0, restoredCount: 0 };
  return { subject, status: restored === expected ? "RESTORED" : restored === 0 ? "UNRESOLVED" : "PARTIALLY RESTORED", detail: `${String(restored)} of ${String(expected)} independently verified`, sourceCount: expected, restoredCount: restored };
}

function byId<T extends { id: number }>(values: T[]): Map<number, T> {
  return new Map(values.map((value) => [value.id, value]));
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/gu, "\n");
}

class CoverageTracker {
  readonly values = new Map<string, VerificationFieldCoverage>();

  match(key: string): void {
    const value = this.value(key);
    value.compared += 1;
    value.matched += 1;
  }

  mismatch(key: string): void {
    const value = this.value(key);
    value.compared += 1;
    value.mismatched += 1;
  }

  unsupported(key: string): void {
    this.value(key).unsupported += 1;
  }

  toRecord(): Record<string, VerificationFieldCoverage> {
    return Object.fromEntries([...this.values.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => [key, { ...value }]));
  }

  private value(key: string): VerificationFieldCoverage {
    const existing = this.values.get(key);
    if (existing !== undefined) return existing;
    const created: VerificationFieldCoverage = { compared: 0, matched: 0, mismatched: 0, unsupported: 0 };
    this.values.set(key, created);
    return created;
  }
}
