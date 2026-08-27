import { randomUUID } from "node:crypto";

import { costMetricFromExportId } from "../planning/cost-metric.js";
import {
  IMPORT_PHASES,
  assertStateCompatible,
  createImportState,
  type ImportPhase,
  type ImportState,
  type MappingKind,
} from "../state/index.js";
import {
  verifyImport,
  type VerificationReport,
} from "../verification/index.js";
import {
  ImportSafetyError,
  MasterDataMappingError,
  StateConsistencyError,
  UnsupportedImportCapabilityError,
} from "./errors.js";
import { validateImportDataset } from "./preflight.js";
import { validateMappedResources } from "./resume.js";
import { descriptionForImport } from "./source-metadata.js";
import {
  assertDestinationIsNotSource,
  assertSafeAttachmentUrl,
  isPremiumFeatureError,
  normalizeExactName,
  safeAttachmentFilename,
} from "./safety.js";
import type {
  ApiBoard,
  ApiMilestone,
  ApiNamedValue,
  ApiProject,
  ApiProjectUser,
  ApiWorkItem,
  CreateBoardInput,
  CreateMilestoneInput,
  CreateWorkItemInput,
  ExecuteImportDependencies,
  ImportClient,
  ImportClassification,
  ImportDataset,
  ImportExecutionResult,
  ImportOptions,
  ImportReports,
  ImportResultReport,
  ImportWarning,
  SourceNamedValue,
  SourceTimestampReport,
  SourceUser,
  UnresolvedAssignment,
  UserMappingReportEntry,
} from "./types.js";

type CountKind =
  | "project"
  | "milestones"
  | "boards"
  | "users"
  | "workItems"
  | "stages"
  | "assignments"
  | "tags"
  | "subtasks"
  | "dependencies"
  | "attachments";

interface ExecutionContext {
  dataset: ImportDataset;
  options: ImportOptions;
  client: ImportClient;
  stateStore: ExecuteImportDependencies["stateStore"];
  state: ImportState;
  created: Record<CountKind, number>;
  reused: Record<CountKind, number>;
  skipped: Record<CountKind, number>;
  warnings: ImportWarning[];
  unresolvedAssignments: UnresolvedAssignment[];
  userMapping: UserMappingReportEntry[];
  authoritativeSourceEmails: Map<number, string>;
  sourceDefaultBoardId: number | null | undefined;
}

export async function executeImport(
  dataset: ImportDataset,
  options: ImportOptions,
  dependencies: ExecuteImportDependencies,
): Promise<ImportExecutionResult> {
  validateImportDataset(dataset);
  validateOptions(options);
  if (!options.execute) return dryRun(dataset, options, dependencies.client);

  const existing = await dependencies.stateStore.load(dataset.zipHash);
  const state =
    existing ??
    createImportState({
      zipHash: dataset.zipHash,
      sourceProjectId: dataset.sourceProject.id,
      toolVersion: options.toolVersion ?? "development",
      sourceSnapshot: dataset,
      appendSourceMetadata: options.appendSourceMetadata === true,
    });
  assertStateCompatible(state, {
    zipHash: dataset.zipHash,
    sourceProjectId: dataset.sourceProject.id,
  });
  assertProjectCreationCanProceed(state, options);
  prepareStateForExecution(state, dataset, options, existing !== undefined);
  await dependencies.stateStore.save(state);

  const context: ExecutionContext = {
    dataset,
    options,
    client: dependencies.client,
    stateStore: dependencies.stateStore,
    state,
    created: emptyCounts(),
    reused: emptyCounts(),
    skipped: emptyCounts(),
    warnings: [],
    unresolvedAssignments: [],
    userMapping: [],
    authoritativeSourceEmails: new Map(),
    sourceDefaultBoardId: undefined,
  };

  await enrichSourceUsers(context);

  if (existing !== undefined) {
    await validateMappedResources({ state, dataset, client: dependencies.client });
  }

  await runPhase(context, "target", () => importTarget(context));
  await runPhase(context, "master-data", () => importMasterData(context));
  await runPhase(context, "users", () => importUsers(context));
  await runPhase(context, "milestones", () => importMilestones(context));
  await runPhase(context, "boards", () => importBoards(context));
  await runPhase(context, "work-items", () => importWorkItems(context));
  await runPhase(context, "stages", () => applyStages(context));
  await runPhase(context, "assignments", () => importAssignments(context));
  await runPhase(context, "relationships", () => importRelationships(context));
  await runPhase(context, "attachments", () => importAttachments(context));

  let verificationReport: VerificationReport | undefined;
  if (options.verify !== false) {
    verificationReport = await verifyImport({
      dataset,
      state,
      client: dependencies.client,
    });
    await completePhase(context, "verification");
  }

  const reports = buildReports(context, verificationReport);
  return { dryRun: false, state: structuredClone(state), reports };
}

async function dryRun(
  dataset: ImportDataset,
  options: ImportOptions,
  client: ImportClient,
): Promise<ImportExecutionResult> {
  const state = createImportState({
    zipHash: dataset.zipHash,
    sourceProjectId: dataset.sourceProject.id,
    toolVersion: options.toolVersion ?? "development",
    sourceSnapshot: dataset,
    appendSourceMetadata: options.appendSourceMetadata === true,
  });
  const context: ExecutionContext = {
    dataset,
    options,
    client,
    stateStore: { load: async () => undefined, save: async () => undefined },
    state,
    created: emptyCounts(),
    reused: emptyCounts(),
    skipped: emptyCounts(),
    warnings: [],
    unresolvedAssignments: [],
    userMapping: [],
    authoritativeSourceEmails: new Map(),
    sourceDefaultBoardId: undefined,
  };

  await enrichSourceUsers(context);

  if (options.target.kind === "existing") {
    assertDestinationIsNotSource(dataset.sourceProject.id, options.target.projectId);
    await client.getProject(options.target.projectId);
    const existingItems = await client.listWorkItems(options.target.projectId);
    if (existingItems.length > 0 && options.allowNonemptyTarget !== true) {
      throw new ImportSafetyError(
        `Destination project contains ${String(existingItems.length)} work items; use the explicit nonempty-target override to perform a non-destructive merge`,
      );
    }
    state.destinationProjectId = options.target.projectId;
    state.mappings.project[String(dataset.sourceProject.id)] = options.target.projectId;
    await dryRunMasterMapping(context);
    await resolveUsersWithoutInviting(context);
  } else {
    await resolveProjectCreationConfiguration(context);
    context.created.project = 1;
  }

  context.created.milestones = dataset.milestones.length;
  context.created.boards = dataset.boards.length;
  context.created.workItems = dataset.workItems.length;
  context.created.subtasks = dataset.subtasks.length;
  context.created.dependencies = dataset.dependencies.length;
  context.skipped.attachments = options.copyAttachmentsFromSource === true ? 0 : 1;

  return { dryRun: true, reports: buildReports(context, undefined) };
}

async function importTarget(context: ExecutionContext): Promise<void> {
  const sourceProjectId = context.dataset.sourceProject.id;
  const mappedProjectId = context.state.mappings.project[String(sourceProjectId)];
  if (context.state.destinationProjectId !== undefined || mappedProjectId !== undefined) {
    if (
      context.state.destinationProjectId === undefined ||
      mappedProjectId !== context.state.destinationProjectId
    ) {
      throw new StateConsistencyError("Destination project state is internally inconsistent");
    }
    assertDestinationIsNotSource(sourceProjectId, context.state.destinationProjectId);
    await context.client.getProject(context.state.destinationProjectId);
    context.reused.project += 1;
    return;
  }

  if (context.options.target.kind === "existing") {
    const destinationProjectId = context.options.target.projectId;
    assertDestinationIsNotSource(sourceProjectId, destinationProjectId);
    await context.client.getProject(destinationProjectId);
    const workItems = await context.client.listWorkItems(destinationProjectId);
    if (workItems.length > 0 && context.options.allowNonemptyTarget !== true) {
      throw new ImportSafetyError(
        `Destination project contains ${String(workItems.length)} work items; refusing a non-destructive merge without --allow-nonempty-target`,
      );
    }
    context.state.destinationProjectId = destinationProjectId;
    context.state.destinationCreatedByImporter =
      context.state.projectCreationAttempt !== undefined;
    context.state.mappings.project[String(sourceProjectId)] = destinationProjectId;
    delete context.state.projectCreationAttempt;
    await context.stateStore.save(context.state);
    context.reused.project += 1;
    return;
  }

  const configuration = await resolveProjectCreationConfiguration(context);
  const source = context.dataset.sourceProject;
  const projectName = context.options.target.projectName ?? source.name;
  context.state.projectCreationAttempt = {
    attemptId: randomUUID(),
    projectName,
    startedAt: new Date().toISOString(),
    status: "pending",
  };
  // This atomic save is the durable create intent. The remote POST must never
  // happen unless a later process can see that its outcome may be ambiguous.
  await context.stateStore.save(context.state);

  let project: ApiProject;
  try {
    project = await context.client.createProject({
      name: projectName,
      description: source.description,
      generalInfo: source.info,
      costMetric: configuration.costMetric,
      ...(configuration.hoursPerDay === undefined
        ? {}
        : { hoursPerDay: configuration.hoursPerDay }),
      ...(configuration.workspaceId === undefined
        ? {}
        : { workspaceId: configuration.workspaceId }),
    });
  } catch (error: unknown) {
    const attemptedAt = context.state.projectCreationAttempt.startedAt;
    context.state.projectCreationAttempt = {
      ...context.state.projectCreationAttempt,
      status: "ambiguous",
      ambiguousAt: new Date().toISOString(),
      lastError: redactError(error),
    };
    try {
      await context.stateStore.save(context.state);
    } catch {
      // The already-persisted pending marker is deliberately left in place.
      // It is itself sufficient to make every later create attempt fail closed.
      context.state.projectCreationAttempt = {
        ...context.state.projectCreationAttempt,
        startedAt: attemptedAt,
      };
    }
    throw error;
  }
  assertCreatedId(project.id, "project");
  assertDestinationIsNotSource(sourceProjectId, project.id);
  context.state.destinationProjectId = project.id;
  context.state.destinationCreatedByImporter = true;
  context.state.mappings.project[String(sourceProjectId)] = project.id;
  delete context.state.projectCreationAttempt;
  await context.stateStore.save(context.state);
  context.created.project += 1;
}

function assertProjectCreationCanProceed(state: ImportState, options: ImportOptions): void {
  if (
    state.destinationProjectId === undefined &&
    state.projectCreationAttempt !== undefined &&
    options.target.kind === "create"
  ) {
    const attempt = state.projectCreationAttempt;
    throw new ImportSafetyError(
      `A previous create-project request for ${JSON.stringify(attempt.projectName)} has an ambiguous outcome (attempt ${attempt.attemptId}). Inspect HacknPlan before continuing. If that project exists, recover by explicitly targeting its project ID; do not issue another create-project request with this state.`,
    );
  }
  if (state.destinationProjectId !== undefined && state.projectCreationAttempt !== undefined) {
    throw new StateConsistencyError(
      "Destination project state contains an unresolved create-project attempt despite having a destination ID",
    );
  }
}

async function resolveProjectCreationConfiguration(
  context: ExecutionContext,
): Promise<{ costMetric: string; hoursPerDay?: number; workspaceId?: number }> {
  let liveSource: ApiProject | undefined;
  try {
    liveSource = await context.client.getProject(context.dataset.sourceProject.id);
    context.sourceDefaultBoardId = liveSource.defaultBoardId;
  } catch (error: unknown) {
    context.warnings.push({
      phase: "target",
      code: "SOURCE_PROJECT_UNAVAILABLE",
      message: `Source project could not be queried: ${redactError(error)}`,
    });
  }
  const costMetric =
    context.options.projectCreation?.costMetric ??
    costMetricFromExportId(context.dataset.sourceProject.costMetricId) ??
    liveSource?.costMetric;
  if (costMetric === undefined || costMetric.trim() === "") {
    throw new ImportSafetyError(
      `Creating a project requires a recognized ZIP CostMetricId (1 hours, 2 days, or 3 points), a live-source cost metric, or explicit projectCreation.costMetric; received ${String(context.dataset.sourceProject.costMetricId ?? "no ID")}`,
    );
  }
  const hoursPerDay = context.options.projectCreation?.hoursPerDay ?? liveSource?.hoursPerDay;
  const workspaceId = context.options.projectCreation?.workspaceId ?? liveSource?.workspaceId;
  return {
    costMetric,
    ...(hoursPerDay === undefined ? {} : { hoursPerDay }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
}

async function importMasterData(context: ExecutionContext): Promise<void> {
  const projectId = destinationProjectId(context);
  const [categories, stages, importanceLevels] = await Promise.all([
    context.client.listCategories(projectId),
    context.client.listStages(projectId),
    context.client.listImportanceLevels(projectId),
  ]);
  await mapMasterValues(context, "categories", "category", context.dataset.categories, categories);
  await mapMasterValues(context, "stages", "stage", context.dataset.stages, stages);
  await mapMasterValues(
    context,
    "importanceLevels",
    "importance level",
    context.dataset.importanceLevels,
    importanceLevels,
  );
}

async function dryRunMasterMapping(context: ExecutionContext): Promise<void> {
  const projectId = destinationProjectId(context);
  const [categories, stages, importanceLevels] = await Promise.all([
    context.client.listCategories(projectId),
    context.client.listStages(projectId),
    context.client.listImportanceLevels(projectId),
  ]);
  mapMasterValuesReadOnly(context, "categories", "category", context.dataset.categories, categories);
  mapMasterValuesReadOnly(context, "stages", "stage", context.dataset.stages, stages);
  mapMasterValuesReadOnly(
    context,
    "importanceLevels",
    "importance level",
    context.dataset.importanceLevels,
    importanceLevels,
  );
}

async function mapMasterValues(
  context: ExecutionContext,
  mappingKind: "categories" | "stages" | "importanceLevels",
  label: "category" | "stage" | "importance level",
  sourceValues: SourceNamedValue[],
  destinationValues: ApiNamedValue[],
): Promise<void> {
  const byName = uniqueByNormalizedName(destinationValues, label);
  for (const source of [...sourceValues].sort(byNumericId)) {
    if (context.state.mappings[mappingKind][String(source.id)] !== undefined) continue;
    let destination = byName.get(normalizeExactName(source.name));
    if (destination === undefined) {
      if (context.options.allowMasterDataCreate !== true) {
        throw new MasterDataMappingError(label, source.name, destinationValues.map((item) => item.name));
      }
      destination = await createMasterValue(context, mappingKind, source);
      destinationValues.push(destination);
      byName.set(normalizeExactName(destination.name), destination);
      context.created.stages += mappingKind === "stages" ? 1 : 0;
    } else {
      context.reused.stages += mappingKind === "stages" ? 1 : 0;
    }
    await persistMapping(context, mappingKind, source.id, destination.id);
  }
}

function mapMasterValuesReadOnly(
  context: ExecutionContext,
  mappingKind: "categories" | "stages" | "importanceLevels",
  label: "category" | "stage" | "importance level",
  sourceValues: SourceNamedValue[],
  destinationValues: ApiNamedValue[],
): void {
  const byName = uniqueByNormalizedName(destinationValues, label);
  for (const source of sourceValues) {
    const target = byName.get(normalizeExactName(source.name));
    if (target === undefined) {
      throw new MasterDataMappingError(label, source.name, destinationValues.map((item) => item.name));
    }
    context.state.mappings[mappingKind][String(source.id)] = target.id;
  }
}

async function createMasterValue(
  context: ExecutionContext,
  kind: "categories" | "stages" | "importanceLevels",
  source: SourceNamedValue,
): Promise<ApiNamedValue> {
  const projectId = destinationProjectId(context);
  if (kind === "categories" && context.client.createCategory !== undefined) {
    return context.client.createCategory(projectId, { name: source.name });
  }
  if (kind === "stages" && context.client.createStage !== undefined) {
    const stage = context.dataset.stages.find((item) => item.id === source.id);
    return context.client.createStage(projectId, {
      name: source.name,
      ...(stage?.status === undefined ? {} : { status: stage.status }),
      ...(stage?.isUnblocker === undefined ? {} : { isUnblocker: stage.isUnblocker }),
    });
  }
  if (kind === "importanceLevels" && context.client.createImportanceLevel !== undefined) {
    return context.client.createImportanceLevel(projectId, { name: source.name });
  }
  throw new UnsupportedImportCapabilityError(
    `Client/API cannot create missing ${kind}; no mutation was attempted`,
  );
}

async function importUsers(context: ExecutionContext): Promise<boolean> {
  const projectId = destinationProjectId(context);
  const destinationUsers = await context.client.listProjectUsers(projectId);
  const mutableUsers = [...destinationUsers];
  let allResolved = true;

  for (const source of [...context.dataset.users].sort(byNumericId)) {
    const sourceKey = String(source.id);
    const existingMapping = context.state.mappings.users[String(source.id)];
    if (existingMapping !== undefined) continue;
    const sourceEmail = resolvedSourceEmail(context, source);
    const matched = matchDestinationUser(source, mutableUsers, sourceEmail);
    if (matched !== undefined) {
      await persistMapping(context, "users", source.id, matched.id);
      context.reused.users += 1;
      continue;
    }

    const pending = findPendingDestinationUser(source, mutableUsers, sourceEmail);
    if (pending !== undefined) {
      context.state.operations.invitations[sourceKey] = true;
      await context.stateStore.save(context.state);
      allResolved = false;
      context.skipped.users += 1;
      continue;
    }

    const email = sourceEmail;
    if (context.options.inviteUsers !== true || email === null || !source.isActive) {
      allResolved = false;
      context.skipped.users += 1;
      continue;
    }

    if (context.state.operations.invitations[sourceKey] === true) {
      allResolved = false;
      context.skipped.users += 1;
      continue;
    }

    // Refresh immediately before invitation to avoid racing a pending/existing membership.
    const refreshed = await context.client.listProjectUsers(projectId);
    const nowMatched = matchDestinationUser(source, refreshed, sourceEmail);
    if (nowMatched !== undefined) {
      mutableUsers.splice(0, mutableUsers.length, ...refreshed);
      await persistMapping(context, "users", source.id, nowMatched.id);
      context.reused.users += 1;
      continue;
    }
    const nowPending = findPendingDestinationUser(source, refreshed, sourceEmail);
    if (nowPending !== undefined) {
      mutableUsers.splice(0, mutableUsers.length, ...refreshed);
      context.state.operations.invitations[sourceKey] = true;
      await context.stateStore.save(context.state);
      allResolved = false;
      context.skipped.users += 1;
      continue;
    }
    const invitation = await context.client.inviteProjectUser(projectId, {
      email,
      isAdmin: source.isAdmin,
    });
    context.state.operations.invitations[sourceKey] = true;
    await context.stateStore.save(context.state);
    context.created.users += 1;
    const afterInvitation = await context.client.listProjectUsers(projectId);
    mutableUsers.splice(0, mutableUsers.length, ...afterInvitation);
    const acceptedMember = matchDestinationUser(source, afterInvitation, sourceEmail);
    if (acceptedMember !== undefined) {
      await persistMapping(context, "users", source.id, acceptedMember.id);
    } else if (
      invitation.invitationPending !== true &&
      invitation.id !== undefined &&
      Number.isSafeInteger(invitation.id) &&
      invitation.id > 0
    ) {
      await persistMapping(context, "users", source.id, invitation.id);
    } else {
      allResolved = false;
    }
  }

  context.userMapping = buildUserMappingReport(context, mutableUsers);
  return allResolved;
}

async function resolveUsersWithoutInviting(context: ExecutionContext): Promise<void> {
  const users = await context.client.listProjectUsers(destinationProjectId(context));
  for (const source of context.dataset.users) {
    const target = matchDestinationUser(source, users, resolvedSourceEmail(context, source));
    if (target !== undefined) context.state.mappings.users[String(source.id)] = target.id;
  }
  context.userMapping = buildUserMappingReport(context, users);
}

function matchDestinationUser(
  source: SourceUser,
  destinationUsers: ApiProjectUser[],
  authoritativeEmail: string | null,
): ApiProjectUser | undefined {
  const activeUsers = destinationUsers.filter((user) => user.invitationPending !== true);
  if (source.destinationUserId !== undefined && source.destinationUserId !== null) {
    return activeUsers.find((user) => user.id === source.destinationUserId);
  }
  const sameId = activeUsers.find((user) => user.id === source.id);
  if (sameId !== undefined) return sameId;

  const email = authoritativeEmail;
  if (email !== null) {
    const emailMatches = activeUsers.filter(
      (user) => normalizeEmail(user.email) === email,
    );
    if (emailMatches.length === 1) return emailMatches[0];
  }
  const normalizedUsername = normalizeExactName(source.username);
  const usernameMatches = activeUsers.filter(
    (user) =>
      user.username !== undefined && normalizeExactName(user.username) === normalizedUsername,
  );
  if (usernameMatches.length === 1) return usernameMatches[0];
  return undefined;
}

function findPendingDestinationUser(
  source: SourceUser,
  destinationUsers: ApiProjectUser[],
  authoritativeEmail: string | null,
): ApiProjectUser | undefined {
  const pending = destinationUsers.filter((user) => user.invitationPending === true);
  if (source.destinationUserId !== undefined && source.destinationUserId !== null) {
    const explicit = pending.find((user) => user.id === source.destinationUserId);
    if (explicit !== undefined) return explicit;
  }
  const sameId = pending.find((user) => user.id === source.id);
  if (sameId !== undefined) return sameId;
  if (authoritativeEmail !== null) {
    const emailMatches = pending.filter(
      (user) => normalizeEmail(user.email) === authoritativeEmail,
    );
    if (emailMatches.length === 1) return emailMatches[0];
  }
  const username = normalizeExactName(source.username);
  const usernameMatches = pending.filter(
    (user) => user.username !== undefined && normalizeExactName(user.username) === username,
  );
  return usernameMatches.length === 1 ? usernameMatches[0] : undefined;
}

function buildUserMappingReport(
  context: ExecutionContext,
  destinationUsers: ApiProjectUser[],
): UserMappingReportEntry[] {
  const destinationById = new Map(destinationUsers.map((user) => [user.id, user]));
  return context.dataset.users.map((source) => {
    const destinationUserId = context.state.mappings.users[String(source.id)] ?? null;
    const destination =
      destinationUserId === null ? undefined : destinationById.get(destinationUserId);
    const status: UserMappingReportEntry["status"] =
      destinationUserId === null
        ? context.state.operations.invitations[String(source.id)] === true
          ? "pending"
          : "unresolved"
        : destination?.invitationPending === true
          ? "pending"
          : context.state.operations.invitations[String(source.id)] === true
            ? "invited"
            : "mapped";
    return {
      sourceUserId: source.id,
      sourceUsername: source.username,
      sourceFullName: source.fullName,
      resolvedEmail: resolvedSourceEmail(context, source),
      destinationUserId,
      status,
    };
  });
}

async function importMilestones(context: ExecutionContext): Promise<void> {
  const projectId = destinationProjectId(context);
  const destinationMilestones = await context.client.listMilestones(projectId);
  const byName = uniqueByNormalizedName(destinationMilestones, "milestone");
  for (const source of [...context.dataset.milestones].sort(byNumericId)) {
    if (context.state.mappings.milestones[String(source.id)] !== undefined) continue;
    let destination = byName.get(normalizeExactName(source.name));
    if (destination === undefined) {
      const request: CreateMilestoneInput = {
        name: source.name,
        generalInfo: source.info,
        ...nonempty("startingDate", source.startingDate),
        ...nonempty("dueDate", source.dueDate),
      };
      destination = await context.client.createMilestone(projectId, request);
      assertCreatedId(destination.id, "milestone");
      destinationMilestones.push(destination);
      byName.set(normalizeExactName(destination.name), destination);
      context.created.milestones += 1;
    } else {
      assertReusableMilestoneCompatible(source.id, destination, {
        name: source.name,
        generalInfo: source.info,
        ...nonempty("startingDate", source.startingDate),
        ...nonempty("dueDate", source.dueDate),
      });
      context.reused.milestones += 1;
    }
    await persistMapping(context, "milestones", source.id, destination.id);
  }
}

function assertReusableMilestoneCompatible(
  sourceId: number,
  destination: ApiMilestone,
  expected: CreateMilestoneInput,
): void {
  const checks: Array<[string, unknown, unknown]> = [
    ["generalInfo", expected.generalInfo, destination.generalInfo ?? ""],
    ["startingDate", expected.startingDate ?? null, destination.startingDate ?? null],
    ["dueDate", expected.dueDate ?? null, destination.dueDate ?? null],
  ];
  for (const [field, expectedValue, actualValue] of checks) {
    if (!equivalentImportValue(expectedValue, actualValue)) {
      throw new ImportSafetyError(
        `Existing destination milestone ${JSON.stringify(destination.name)} conflicts with source milestone ${String(sourceId)} on ${field}; refusing name-only reuse`,
      );
    }
  }
}

async function importBoards(context: ExecutionContext): Promise<void> {
  const projectId = destinationProjectId(context);
  if (
    context.state.destinationCreatedByImporter &&
    Object.keys(context.state.mappings.boards).length === 0 &&
    context.sourceDefaultBoardId === undefined
  ) {
    try {
      context.sourceDefaultBoardId = (
        await context.client.getProject(context.dataset.sourceProject.id)
      ).defaultBoardId;
    } catch {
      // Source access is optional; deterministic fallback is reported below.
    }
  }
  const destinationBoards = await context.client.listBoards(projectId);
  let reusableAutomaticBoard: ApiBoard | undefined;
  if (automaticBoardCandidate(context, destinationBoards)) {
    const destinationWorkItems = await context.client.listWorkItems(projectId);
    if (destinationWorkItems.length > 0) {
      throw new ImportSafetyError(
        "The sole automatic destination board cannot be reused because the freshly created project now contains work items",
      );
    }
    reusableAutomaticBoard = destinationBoards[0];
  }
  const byName = uniqueByNormalizedName(destinationBoards, "board");
  const sourceBoards = [...context.dataset.boards].sort(byNumericId);
  const preferredDefaultIndex =
    context.sourceDefaultBoardId === undefined || context.sourceDefaultBoardId === null
      ? -1
      : sourceBoards.findIndex((board) => board.id === context.sourceDefaultBoardId);
  if (preferredDefaultIndex > 0) {
    const preferred = sourceBoards.splice(preferredDefaultIndex, 1)[0];
    if (preferred !== undefined) sourceBoards.unshift(preferred);
  }
  if (
    reusableAutomaticBoard !== undefined &&
    preferredDefaultIndex === -1 &&
    sourceBoards.length > 0
  ) {
    context.warnings.push({
      phase: "boards",
      code: "SOURCE_DEFAULT_BOARD_UNKNOWN",
      message:
        "The export CSV does not identify the source default board and the live source project did not provide a matching defaultBoardId; the lowest source board ID was selected deterministically for automatic-board reuse",
    });
  }

  for (const source of sourceBoards) {
    const request = createBoardInput(context, source);
    const mappedBoardId = context.state.mappings.boards[String(source.id)];
    if (mappedBoardId !== undefined) {
      const mapped = destinationBoards.find((candidate) => candidate.id === mappedBoardId);
      if (mapped === undefined) {
        throw new StateConsistencyError(
          `Mapped destination board ${String(mappedBoardId)} for source board ${String(source.id)} no longer exists`,
        );
      }
      const patched = await context.client.updateBoard(projectId, mapped.id, request);
      replaceById(destinationBoards, patched);
      byName.set(normalizeExactName(patched.name), patched);
      context.reused.boards += 1;
      continue;
    }
    if (reusableAutomaticBoard !== undefined) {
      const automaticBoard = reusableAutomaticBoard;
      byName.delete(normalizeExactName(automaticBoard.name));
      const patched = await context.client.updateBoard(
        projectId,
        automaticBoard.id,
        request,
      );
      replaceById(destinationBoards, patched);
      byName.set(normalizeExactName(patched.name), patched);
      reusableAutomaticBoard = undefined;
      context.reused.boards += 1;
      await persistMapping(context, "boards", source.id, patched.id);
      continue;
    }
    let destination = byName.get(normalizeExactName(source.name));
    if (destination !== undefined) {
      assertReusableBoardCompatible(source.id, destination, request);
      await persistMapping(context, "boards", source.id, destination.id);
      context.reused.boards += 1;
      continue;
    }

    destination = await context.client.createBoard(projectId, request);
    assertCreatedId(destination.id, "board");
    destinationBoards.push(destination);
    context.created.boards += 1;
    byName.set(normalizeExactName(destination.name), destination);
    await persistMapping(context, "boards", source.id, destination.id);
  }
}

function assertReusableBoardCompatible(
  sourceId: number,
  destination: ApiBoard,
  expected: CreateBoardInput,
): void {
  const checks: Array<[string, unknown, unknown]> = [
    ["milestoneId", expected.milestoneId ?? null, destination.milestoneId ?? null],
    ["description", expected.description, destination.description ?? ""],
    ["generalInfo", expected.generalInfo, destination.generalInfo ?? ""],
    ["startingDate", expected.startingDate ?? null, destination.startingDate ?? null],
    ["dueDate", expected.dueDate ?? null, destination.dueDate ?? null],
  ];
  for (const [field, expectedValue, actualValue] of checks) {
    if (!equivalentImportValue(expectedValue, actualValue)) {
      throw new ImportSafetyError(
        `Existing destination board ${JSON.stringify(destination.name)} conflicts with source board ${String(sourceId)} on ${field}; refusing name-only reuse`,
      );
    }
  }
}

function equivalentImportValue(expected: unknown, actual: unknown): boolean {
  if (expected === actual) return true;
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const expectedTime = Date.parse(expected);
  const actualTime = Date.parse(actual);
  return Number.isFinite(expectedTime) && Number.isFinite(actualTime) && expectedTime === actualTime;
}

function automaticBoardCandidate(
  context: ExecutionContext,
  destinationBoards: ApiBoard[],
): boolean {
  if (!context.state.destinationCreatedByImporter) return false;
  if (Object.keys(context.state.mappings.boards).length !== 0) return false;
  if (destinationBoards.length !== 1) return false;
  const candidate = destinationBoards[0];
  return candidate !== undefined && candidate.workItemCount !== undefined
    ? candidate.workItemCount === 0
    : candidate !== undefined;
}

function createBoardInput(
  context: ExecutionContext,
  source: ImportDataset["boards"][number],
): CreateBoardInput {
  const milestoneId =
    source.milestoneId === null
      ? null
      : context.state.mappings.milestones[String(source.milestoneId)];
  if (milestoneId === undefined) {
    throw new StateConsistencyError(
      `Board ${String(source.id)} has no mapped destination milestone`,
    );
  }
  return {
    name: source.name,
    description: source.description,
    generalInfo: source.info,
    milestoneId,
    startingDate: source.startingDate ?? null,
    dueDate: source.dueDate ?? null,
  };
}

async function importWorkItems(context: ExecutionContext): Promise<void> {
  const projectId = destinationProjectId(context);
  const ordered = [...context.dataset.workItems].sort((left, right) => {
    if (left.isStory !== right.isStory) return left.isStory ? -1 : 1;
    return left.id - right.id;
  });
  for (let index = 0; index < ordered.length; index += 1) {
    const source = ordered[index];
    if (source === undefined) continue;
    progress(context, "work-items", "create", index, ordered.length, source.id);
    if (context.state.mappings.workItems[String(source.id)] !== undefined) {
      context.reused.workItems += 1;
      continue;
    }
    const request = createWorkItemInput(context, source);
    const destination = await context.client.createWorkItem(projectId, request);
    assertCreatedId(destination.id, "work item");
    await persistMapping(context, "workItems", source.id, destination.id);
    context.created.workItems += 1;
    progress(context, "work-items", "create", index + 1, ordered.length, source.id);
  }
}

function createWorkItemInput(
  context: ExecutionContext,
  source: ImportDataset["workItems"][number],
): CreateWorkItemInput {
  const boardId =
    source.boardId === null ? 0 : context.state.mappings.boards[String(source.boardId)];
  const categoryId = context.state.mappings.categories[String(source.categoryId)];
  const importanceLevelId =
    context.state.mappings.importanceLevels[String(source.importanceLevelId)];
  if (boardId === undefined || categoryId === undefined || importanceLevelId === undefined) {
    throw new StateConsistencyError(
      `Work item ${String(source.id)} cannot be created because a required mapping is missing`,
    );
  }
  return {
    title: source.title,
    description: descriptionForImport(source, context.options.appendSourceMetadata === true),
    boardId,
    categoryId,
    importanceLevelId,
    estimatedCost: source.estimatedCost,
    isStory: source.isStory,
    ...nonempty("startingDate", source.startingDate),
    ...nonempty("dueDate", source.dueDate),
  };
}

async function applyStages(context: ExecutionContext): Promise<void> {
  const projectId = destinationProjectId(context);
  const ordered = [...context.dataset.workItems].sort(byNumericId);
  for (let index = 0; index < ordered.length; index += 1) {
    const source = ordered[index];
    if (source === undefined) continue;
    const operationKey = String(source.id);
    if (context.state.operations.stages[operationKey] === true) continue;
    const workItemId = requiredMapping(context, "workItems", source.id);
    const stageId = requiredMapping(context, "stages", source.stageId);
    await context.client.patchWorkItem(projectId, workItemId, { stageId });
    context.state.operations.stages[operationKey] = true;
    await context.stateStore.save(context.state);
    context.created.stages += 1;
    progress(context, "stages", "patch", index + 1, ordered.length, source.id);
  }
}

async function importAssignments(context: ExecutionContext): Promise<boolean> {
  const projectId = destinationProjectId(context);
  const ordered = [...context.dataset.assignments].sort((left, right) =>
    left.workItemId === right.workItemId
      ? left.userId - right.userId
      : left.workItemId - right.workItemId,
  );
  let allResolved = true;
  for (let index = 0; index < ordered.length; index += 1) {
    const assignment = ordered[index];
    if (assignment === undefined) continue;
    const key = `${String(assignment.workItemId)}:${String(assignment.userId)}`;
    if (context.state.operations.assignments[key] === true) continue;
    const userId = context.state.mappings.users[String(assignment.userId)];
    if (userId === undefined) {
      allResolved = false;
      const sourceWorkItem = context.dataset.workItems.find(
        (item) => item.id === assignment.workItemId,
      );
      const sourceUser = context.dataset.users.find((user) => user.id === assignment.userId);
      context.unresolvedAssignments.push({
        sourceWorkItemId: assignment.workItemId,
        title: sourceWorkItem?.title ?? "",
        sourceUserId: assignment.userId,
        ...(sourceUser?.username === undefined ? {} : { username: sourceUser.username }),
        reason: "Source user has no confident destination mapping",
      });
      context.skipped.assignments += 1;
      continue;
    }
    const workItemId = requiredMapping(context, "workItems", assignment.workItemId);
    await context.client.addWorkItemAssignee(projectId, workItemId, userId);
    context.state.operations.assignments[key] = true;
    await context.stateStore.save(context.state);
    context.created.assignments += 1;
    progress(context, "assignments", "assign", index + 1, ordered.length, key);
  }
  return allResolved;
}

async function importRelationships(context: ExecutionContext): Promise<boolean> {
  const projectId = destinationProjectId(context);
  let complete = true;

  for (const source of [...context.dataset.workItems].sort(byNumericId)) {
    if (source.parentUserStoryId === null) continue;
    const key = String(source.id);
    if (context.state.operations.parents[key] === true) continue;
    const workItemId = requiredMapping(context, "workItems", source.id);
    const parentUserStoryId = requiredMapping(
      context,
      "workItems",
      source.parentUserStoryId,
    );
    await context.client.patchWorkItem(projectId, workItemId, { parentUserStoryId });
    context.state.operations.parents[key] = true;
    await context.stateStore.save(context.state);
  }

  complete = (await importTags(context)) && complete;

  if (context.dataset.subtasks.length > 0 && context.client.createSubtask === undefined) {
    throw new UnsupportedImportCapabilityError("Client/API does not support subtask creation");
  }
  for (const source of [...context.dataset.subtasks].sort((left, right) => {
    if (left.workItemId !== right.workItemId) return left.workItemId - right.workItemId;
    return (left.order ?? left.id) - (right.order ?? right.id);
  })) {
    const key = `${String(source.workItemId)}:${String(source.id)}`;
    if (context.state.mappings.subtasks[key] !== undefined) continue;
    const workItemId = requiredMapping(context, "workItems", source.workItemId);
    const createSubtask = context.client.createSubtask?.bind(context.client);
    if (createSubtask === undefined) throw new UnsupportedImportCapabilityError("Subtasks unavailable");
    const destination = await createSubtask(projectId, workItemId, {
      title: source.title,
      isCompleted: source.isCompleted,
      ...(source.order === undefined ? {} : { order: source.order }),
    });
    assertCreatedId(destination.id, "subtask");
    await persistMapping(context, "subtasks", key, destination.id);
    context.created.subtasks += 1;
  }

  if (context.dataset.dependencies.length > 0 && context.client.addDependency === undefined) {
    throw new UnsupportedImportCapabilityError("Client/API does not support dependency creation");
  }
  for (const source of [...context.dataset.dependencies].sort((left, right) =>
    left.workItemId === right.workItemId
      ? left.dependencyWorkItemId - right.dependencyWorkItemId
      : left.workItemId - right.workItemId,
  )) {
    const key = `${String(source.workItemId)}:${String(source.dependencyWorkItemId)}`;
    if (context.state.operations.dependencies[key] === true) continue;
    const addDependency = context.client.addDependency?.bind(context.client);
    if (addDependency === undefined) throw new UnsupportedImportCapabilityError("Dependencies unavailable");
    try {
      await addDependency(
        projectId,
        requiredMapping(context, "workItems", source.workItemId),
        requiredMapping(context, "workItems", source.dependencyWorkItemId),
      );
      context.state.operations.dependencies[key] = true;
      await context.stateStore.save(context.state);
      context.created.dependencies += 1;
    } catch (error: unknown) {
      if (!isPremiumFeatureError(error)) throw error;
      complete = false;
      context.skipped.dependencies += 1;
      await recordRecoverableFailure(
        context,
        "relationships",
        "dependency",
        key,
        `Dependency skipped because the destination plan does not support it: ${redactError(error)}`,
      );
    }
  }
  return complete;
}

async function importTags(context: ExecutionContext): Promise<boolean> {
  if (context.dataset.tags.length === 0 && context.dataset.workItemTags.length === 0) return true;
  const projectId = destinationProjectId(context);
  const destinationTags = await context.client.listTags(projectId);
  const byName = uniqueByNormalizedName(destinationTags, "tag");
  let complete = true;
  for (const source of [...context.dataset.tags].sort(byNumericId)) {
    if (context.state.mappings.tags[String(source.id)] !== undefined) continue;
    let destination = byName.get(normalizeExactName(source.name));
    if (destination === undefined) {
      if (context.options.createMissingTags !== true) {
        complete = false;
        context.skipped.tags += 1;
        context.warnings.push({
          phase: "relationships",
          code: "TAG_UNRESOLVED",
          sourceId: String(source.id),
          message: `Destination tag ${JSON.stringify(source.name)} does not exist`,
        });
        continue;
      }
      if (context.client.createTag === undefined) {
        throw new UnsupportedImportCapabilityError("Client/API does not support tag creation");
      }
      destination = await context.client.createTag(projectId, { name: source.name });
      assertCreatedId(destination.id, "tag");
      destinationTags.push(destination);
      byName.set(normalizeExactName(destination.name), destination);
      context.created.tags += 1;
    } else {
      context.reused.tags += 1;
    }
    await persistMapping(context, "tags", source.id, destination.id);
  }

  if (context.dataset.workItemTags.length > 0 && context.client.addWorkItemTag === undefined) {
    throw new UnsupportedImportCapabilityError("Client/API does not support work-item tag assignment");
  }
  for (const relation of context.dataset.workItemTags) {
    const key = `${String(relation.workItemId)}:${String(relation.tagId)}`;
    if (context.state.operations.workItemTags[key] === true) continue;
    const tagId = context.state.mappings.tags[String(relation.tagId)];
    if (tagId === undefined) {
      complete = false;
      continue;
    }
    const addWorkItemTag = context.client.addWorkItemTag?.bind(context.client);
    if (addWorkItemTag === undefined) throw new UnsupportedImportCapabilityError("Tags unavailable");
    await addWorkItemTag(
      projectId,
      requiredMapping(context, "workItems", relation.workItemId),
      tagId,
    );
    context.state.operations.workItemTags[key] = true;
    await context.stateStore.save(context.state);
  }
  return complete;
}

async function importAttachments(context: ExecutionContext): Promise<boolean> {
  if (context.options.copyAttachmentsFromSource !== true) {
    context.skipped.attachments += 1;
    return true;
  }
  const field = context.options.attachmentMultipartField;
  if (field === undefined || field.trim() === "") {
    throw new ImportSafetyError(
      "Attachment copying requires an explicit, API-verified multipart field name",
    );
  }
  if (
    context.client.listAttachments === undefined ||
    context.client.downloadAttachment === undefined ||
    context.client.uploadAttachment === undefined
  ) {
    throw new UnsupportedImportCapabilityError(
      "Client/API does not expose all attachment list, download, and upload operations",
    );
  }
  const destinationProjectIdValue = destinationProjectId(context);
  const maximumBytes = context.options.maximumAttachmentBytes ?? 5 * 1024 * 1024;
  let storageRemainingBytes: number | undefined;
  let storageFileLimit: number | undefined;
  if (context.client.getProjectStorage === undefined) {
    context.warnings.push({
      phase: "attachments",
      code: "ATTACHMENT_STORAGE_PREFLIGHT_UNAVAILABLE",
      message:
        "The client cannot inspect destination storage limits; each upload remains bounded by the configured attachment-size limit",
    });
  } else {
    try {
      const storage = await context.client.getProjectStorage(destinationProjectIdValue);
      if (
        [storage.totalSpace, storage.totalUsedSpace, storage.projectUsedSpace, storage.fileLimit].some(
          (value) => !Number.isFinite(value) || value < 0,
        )
      ) {
        throw new ImportSafetyError("Destination storage response contains invalid limits");
      }
      storageRemainingBytes = Math.max(0, storage.totalSpace - storage.totalUsedSpace);
      storageFileLimit = storage.fileLimit;
    } catch (error: unknown) {
      context.warnings.push({
        phase: "attachments",
        code: "ATTACHMENT_STORAGE_PREFLIGHT_FAILED",
        message: `Destination storage limits could not be inspected: ${redactError(error)}`,
      });
    }
  }
  let complete = true;

  for (const sourceWorkItem of [...context.dataset.workItems].sort(byNumericId)) {
    const destinationWorkItemId = requiredMapping(context, "workItems", sourceWorkItem.id);
    let attachments;
    try {
      attachments = await context.client.listAttachments(
        context.dataset.sourceProject.id,
        sourceWorkItem.id,
      );
    } catch (error: unknown) {
      complete = false;
      await recordRecoverableFailure(
        context,
        "attachments",
        "list-source-attachments",
        String(sourceWorkItem.id),
        redactError(error),
      );
      continue;
    }
    for (const attachment of attachments) {
      const key = `${String(sourceWorkItem.id)}:${String(attachment.id)}`;
      if (context.state.mappings.attachments[key] !== undefined) continue;
      try {
        assertSafeAttachmentUrl(attachment.downloadUrl);
        if (!Number.isSafeInteger(attachment.size) || attachment.size < 0) {
          throw new ImportSafetyError("Attachment declares an invalid size");
        }
        if (attachment.size > maximumBytes) {
          throw new ImportSafetyError(
            `Attachment size ${String(attachment.size)} exceeds the configured ${String(maximumBytes)}-byte limit`,
          );
        }
        if (storageFileLimit !== undefined && attachment.size > storageFileLimit) {
          throw new ImportSafetyError(
            `Attachment size ${String(attachment.size)} exceeds the destination ${String(storageFileLimit)}-byte per-file limit`,
          );
        }
        if (storageRemainingBytes !== undefined && attachment.size > storageRemainingBytes) {
          throw new ImportSafetyError(
            `Attachment size ${String(attachment.size)} exceeds the destination's remaining ${String(storageRemainingBytes)} bytes`,
          );
        }
        const downloadAttachment = context.client.downloadAttachment?.bind(context.client);
        const uploadAttachment = context.client.uploadAttachment?.bind(context.client);
        if (downloadAttachment === undefined || uploadAttachment === undefined) {
          throw new UnsupportedImportCapabilityError("Attachment operations unavailable");
        }
        const data = await downloadAttachment({
          url: attachment.downloadUrl,
          filename: attachment.name,
          expectedSize: attachment.size,
          maximumBytes,
        });
        if (data.byteLength > maximumBytes) {
          throw new ImportSafetyError("Downloaded attachment exceeds the configured size limit");
        }
        if (data.byteLength !== attachment.size) {
          complete = false;
          context.skipped.attachments += 1;
          await recordRecoverableFailure(
            context,
            "attachments",
            "attachment-size-mismatch",
            key,
            `Declared size ${String(attachment.size)} differs from downloaded size ${String(data.byteLength)}; upload was skipped`,
          );
          continue;
        }
        const destination = await uploadAttachment(
          destinationProjectIdValue,
          destinationWorkItemId,
          {
            multipartField: field,
            filename: safeAttachmentFilename(attachment.name),
            contentType: attachment.contentType ?? "application/octet-stream",
            data,
            ...(attachment.isCardPicture === undefined
              ? {}
              : { isCardPicture: attachment.isCardPicture }),
          },
        );
        assertCreatedId(destination.id, "attachment");
        await persistMapping(context, "attachments", key, destination.id);
        if (storageRemainingBytes !== undefined) {
          storageRemainingBytes = Math.max(0, storageRemainingBytes - data.byteLength);
        }
        context.created.attachments += 1;
      } catch (error: unknown) {
        complete = false;
        context.skipped.attachments += 1;
        await recordRecoverableFailure(
          context,
          "attachments",
          "copy-attachment",
          key,
          redactError(error),
        );
      }
    }
  }
  if (context.dataset.attachmentPlaceholders.length > 0) {
    context.warnings.push({
      phase: "attachments",
      code: "PLACEHOLDER_RELINK_UNVERIFIED",
      message:
        "Source attachments were uploaded, but the API does not guarantee that exported $N placeholders relink to the new attachment IDs",
    });
  }
  return complete;
}

async function runPhase(
  context: ExecutionContext,
  phase: ImportPhase,
  operation: () => Promise<void | boolean>,
): Promise<void> {
  if (context.state.completedPhases.includes(phase)) return;
  progress(context, phase, "start");
  try {
    const complete = await operation();
    if (complete !== false) await completePhase(context, phase);
  } catch (error: unknown) {
    context.state.failures.push({
      phase,
      operation: "phase",
      message: redactError(error),
      recoverable: false,
      occurredAt: new Date().toISOString(),
    });
    await context.stateStore.save(context.state);
    throw error;
  }
}

async function completePhase(context: ExecutionContext, phase: ImportPhase): Promise<void> {
  if (!context.state.completedPhases.includes(phase)) {
    context.state.completedPhases.push(phase);
    context.state.completedPhases.sort(
      (left, right) => IMPORT_PHASES.indexOf(left) - IMPORT_PHASES.indexOf(right),
    );
    await context.stateStore.save(context.state);
  }
  progress(context, phase, "complete");
}

async function persistMapping(
  context: ExecutionContext,
  kind: MappingKind,
  sourceId: number | string,
  destinationId: number,
): Promise<void> {
  assertMappingId(destinationId, kind);
  const key = String(sourceId);
  const existing = context.state.mappings[kind][key];
  if (existing !== undefined && existing !== destinationId) {
    throw new StateConsistencyError(
      `${kind} source ID ${key} is already mapped to ${String(existing)}, not ${String(destinationId)}`,
    );
  }
  context.state.mappings[kind][key] = destinationId;
  await context.stateStore.save(context.state);
}

function assertMappingId(value: number, kind: MappingKind): void {
  // HacknPlan uses negative IDs for built-in categories (for example, the
  // built-in User story category is commonly -1). Those IDs are valid
  // references and must survive resume-state persistence. IDs returned for
  // created resources, and all other mapping kinds, remain positive-only.
  const valid =
    Number.isSafeInteger(value) && (kind === "categories" ? value !== 0 : value > 0);
  if (!valid) {
    throw new StateConsistencyError(
      `destination ${kind} mapping response did not contain a valid ID`,
    );
  }
}

async function recordRecoverableFailure(
  context: ExecutionContext,
  phase: ImportPhase,
  operation: string,
  sourceId: string,
  message: string,
): Promise<void> {
  context.state.failures.push({
    phase,
    operation,
    sourceId,
    message,
    recoverable: true,
    occurredAt: new Date().toISOString(),
  });
  context.warnings.push({
    phase,
    code: operation.toUpperCase().replaceAll("-", "_"),
    sourceId,
    message,
  });
  await context.stateStore.save(context.state);
}

function buildReports(
  context: ExecutionContext,
  verificationReport: VerificationReport | undefined,
): ImportReports {
  if (context.userMapping.length === 0) {
    context.userMapping = context.dataset.users.map((source) => ({
      sourceUserId: source.id,
      sourceUsername: source.username,
      sourceFullName: source.fullName,
      resolvedEmail: resolvedSourceEmail(context, source),
      destinationUserId: context.state.mappings.users[String(source.id)] ?? null,
      status:
        context.state.mappings.users[String(source.id)] !== undefined
          ? context.state.operations.invitations[String(source.id)] === true
            ? "invited"
            : "mapped"
          : context.state.operations.invitations[String(source.id)] === true
            ? "pending"
            : "unresolved",
    }));
  }
  const unresolvedKeys = new Set(
    context.unresolvedAssignments.map(
      (item) => `${String(item.sourceWorkItemId)}:${String(item.sourceUserId)}`,
    ),
  );
  for (const assignment of context.dataset.assignments) {
    if (context.state.mappings.users[String(assignment.userId)] !== undefined) continue;
    const key = `${String(assignment.workItemId)}:${String(assignment.userId)}`;
    if (unresolvedKeys.has(key)) continue;
    const sourceWorkItem = context.dataset.workItems.find(
      (item) => item.id === assignment.workItemId,
    );
    const sourceUser = context.dataset.users.find((user) => user.id === assignment.userId);
    context.unresolvedAssignments.push({
      sourceWorkItemId: assignment.workItemId,
      title: sourceWorkItem?.title ?? "",
      sourceUserId: assignment.userId,
      ...(sourceUser?.username === undefined ? {} : { username: sourceUser.username }),
      reason: "Source user has no confident destination mapping",
    });
  }

  const result: ImportResultReport = {
    mode: context.options.execute ? "execute" : "dry-run",
    zipHash: context.dataset.zipHash,
    sourceProjectId: context.dataset.sourceProject.id,
    destinationProjectId: context.state.destinationProjectId ?? null,
    created: { ...context.created },
    reused: { ...context.reused },
    skipped: { ...context.skipped },
    warnings: [...context.warnings],
    completedPhases: [...context.state.completedPhases],
    classifications: reconcileClassifications(
      buildClassifications(context),
      verificationReport?.classifications,
    ),
    sourceTimestamps: buildSourceTimestampReport(context.dataset),
  };
  const reports: ImportReports = {
    preflightReport: {
      valid: true,
      zipHash: context.dataset.zipHash,
      sourceProjectId: context.dataset.sourceProject.id,
      counts: sourceCounts(context.dataset),
      errors: [],
      warnings: [...context.warnings],
    },
    importPlan: {
      sourceProject: context.dataset.sourceProject,
      target: context.options.target,
      zipHash: context.dataset.zipHash,
      dryRun: !context.options.execute,
      willCreate: {
        project: context.options.target.kind === "create" ? 1 : 0,
        milestones: context.dataset.milestones.length,
        boards: context.dataset.boards.length,
        workItems: context.dataset.workItems.length,
        subtasks: context.dataset.subtasks.length,
        dependencies: context.dataset.dependencies.length,
      },
      unresolvedUsers: context.userMapping.filter((entry) => entry.status === "unresolved"),
      attachmentWarnings: context.dataset.attachmentPlaceholders,
      unsupportedFields: [
        context.options.appendSourceMetadata === true
          ? "historical creation/update/completion timestamps (preserved as opt-in description metadata, not as API timestamps)"
          : "historical creation/update/completion timestamps (preserved in state and report only)",
        "historical creator identity",
        "exact board card ordering",
      ],
      warnings: [...context.warnings],
      errors: [],
    },
    idMapping: structuredClone(context.state.mappings),
    userMapping: [...context.userMapping],
    unresolvedAssignments: [...context.unresolvedAssignments],
    attachmentPlaceholders: structuredClone(context.dataset.attachmentPlaceholders),
    importResult: result,
    ...(verificationReport === undefined ? {} : { verificationReport }),
  };
  return reports;
}

function buildSourceTimestampReport(dataset: ImportDataset): SourceTimestampReport {
  return {
    project: {
      sourceProjectId: dataset.sourceProject.id,
      creationDate: dataset.sourceProject.creationDate ?? null,
    },
    milestones: dataset.milestones.map((source) => ({
      sourceMilestoneId: source.id,
      creationDate: source.creationDate ?? null,
    })),
    boards: dataset.boards.map((source) => ({
      sourceBoardId: source.id,
      creationDate: source.creationDate ?? null,
    })),
    users: dataset.users.map((source) => ({
      sourceUserId: source.id,
      joiningDate: source.joiningDate ?? null,
    })),
    workItems: dataset.workItems.map((source) => ({
      sourceWorkItemId: source.id,
      creationDate: source.creationDate ?? null,
      updateDate: source.updateDate ?? null,
      completionDate: source.completionDate ?? null,
    })),
    subtasks: dataset.subtasks.map((source) => ({
      sourceSubtaskId: source.id,
      creationDate: source.creationDate ?? null,
    })),
  };
}

function reconcileClassifications(
  execution: readonly ImportClassification[],
  verification: readonly ImportClassification[] | undefined,
): ImportClassification[] {
  if (verification === undefined) return [...execution];
  const verifiedBySubject = new Map(
    verification.map((classification) => [classification.subject, classification] as const),
  );
  const reconciled = execution.map(
    (classification) => verifiedBySubject.get(classification.subject) ?? classification,
  );
  const executionSubjects = new Set(execution.map((classification) => classification.subject));
  reconciled.push(
    ...verification.filter(
      (classification) => !executionSubjects.has(classification.subject),
    ),
  );
  return reconciled;
}

function buildClassifications(context: ExecutionContext): ImportClassification[] {
  const executed = context.options.execute;
  const mappedMilestones = executed ? Object.keys(context.state.mappings.milestones).length : 0;
  const mappedBoards = executed ? Object.keys(context.state.mappings.boards).length : 0;
  const mappedWorkItems = executed ? Object.keys(context.state.mappings.workItems).length : 0;
  const mappedUsers = executed ? Object.keys(context.state.mappings.users).length : 0;
  const mappedCategories = executed ? Object.keys(context.state.mappings.categories).length : 0;
  const mappedStages = executed ? Object.keys(context.state.mappings.stages).length : 0;
  const mappedImportanceLevels = executed
    ? Object.keys(context.state.mappings.importanceLevels).length
    : 0;
  const mappedSubtasks = executed ? Object.keys(context.state.mappings.subtasks).length : 0;
  const mappedTags = executed ? Object.keys(context.state.mappings.tags).length : 0;
  const restoredWorkItemTags = executed
    ? Object.keys(context.state.operations.workItemTags).length
    : 0;
  const restoredAssignments = executed
    ? Object.keys(context.state.operations.assignments).length
    : 0;
  const restoredParents = executed ? Object.keys(context.state.operations.parents).length : 0;
  const parentCount = context.dataset.workItems.filter(
    (item) => item.parentUserStoryId !== null,
  ).length;
  const subscriptionSkippedDependencies = context.state.failures.filter(
    (failure) => failure.operation === "dependency" && /plan does not support/iu.test(failure.message),
  ).length;
  const worklogs = context.dataset.sourceFeatureCounts?.worklogs ?? 0;
  const designElementTypes = context.dataset.sourceFeatureCounts?.designElementTypes ?? 0;
  const nonzeroFinalCosts = context.dataset.workItems.filter((item) => item.finalCost !== 0).length;
  const closingDates = [
    ...context.dataset.milestones.map((item) => item.closingDate),
    ...context.dataset.boards.map((item) => item.closingDate),
  ].filter((value) => value !== undefined && value !== null && value !== "").length;
  const attachmentMappings = Object.keys(context.state.mappings.attachments).length;

  const result: ImportClassification[] = [
    context.state.destinationCreatedByImporter
      ? resourceClassification(
          "project metadata",
          1,
          context.state.destinationProjectId === undefined ? 0 : 1,
        )
      : {
          subject: "project metadata",
          status: "PARTIALLY RESTORED",
          detail:
            "Existing-target mode intentionally preserves the destination project's name, description, and general info",
          sourceCount: 1,
          restoredCount: 0,
        },
    resourceClassification("milestones", context.dataset.milestones.length, mappedMilestones),
    resourceClassification("boards", context.dataset.boards.length, mappedBoards),
    resourceClassification("work items", context.dataset.workItems.length, mappedWorkItems),
    resourceClassification("users", context.dataset.users.length, mappedUsers),
    resourceClassification("category mappings", context.dataset.categories.length, mappedCategories),
    resourceClassification("stage mappings", context.dataset.stages.length, mappedStages),
    resourceClassification(
      "importance-level mappings",
      context.dataset.importanceLevels.length,
      mappedImportanceLevels,
    ),
    resourceClassification("assignments", context.dataset.assignments.length, restoredAssignments),
    resourceClassification("parent story relationships", parentCount, restoredParents),
    resourceClassification("subtasks", context.dataset.subtasks.length, mappedSubtasks),
    resourceClassification("tags", context.dataset.tags.length, mappedTags),
    resourceClassification(
      "work-item tag relationships",
      context.dataset.workItemTags.length,
      restoredWorkItemTags,
    ),
    {
      subject: "source numeric identifiers",
      status: "NOT RESTORABLE THROUGH CURRENT API",
      detail:
        "Original project/resource IDs cannot be assigned through create APIs; source-to-destination mappings are preserved locally",
    },
    {
      subject: "source immutable timestamps",
      status: "NOT RESTORABLE THROUGH CURRENT API",
      detail:
        context.options.appendSourceMetadata === true
          ? "Original values are persisted in state/report and appended to descriptions by explicit opt-in; API timestamps remain current"
          : "Original values are persisted in state/report and are not sent as mutable API fields",
    },
    {
      subject: "historical creator identity",
      status: "NOT RESTORABLE THROUGH CURRENT API",
      detail: "The supported create APIs do not permit setting the historical creator",
    },
    {
      subject: "historical project owner",
      status: "NOT RESTORABLE THROUGH CURRENT API",
      detail: "A newly created project is owned according to current API credentials/workspace rules",
    },
    {
      subject: "project module configuration and defaults",
      status: "PARTIALLY RESTORED",
      detail:
        "Supported explicit creation settings are applied, while current API defaults are retained for modules not represented safely in the export",
    },
    nonzeroFinalCosts === 0
      ? {
          subject: "final/logged cost",
          status: executed ? "RESTORED" : "UNRESOLVED",
          detail: executed
            ? "All exported final costs are zero; destination logged cost remains zero and is independently verified when exposed"
            : "All exported final costs are zero; execution/verification has not occurred",
          sourceCount: context.dataset.workItems.length,
          restoredCount: executed ? context.dataset.workItems.length : 0,
        }
      : {
          subject: "final/logged cost",
          status: "NOT RESTORABLE THROUGH CURRENT API",
          detail: `${String(nonzeroFinalCosts)} work items have historical final cost that cannot be recreated without supported work-log restoration`,
          sourceCount: nonzeroFinalCosts,
          restoredCount: 0,
        },
    closingDates === 0
      ? {
          subject: "historical milestone/board closing dates",
          status: "NOT PRESENT IN EXPORT",
          detail: "No nonempty milestone or board closing dates were present",
          sourceCount: 0,
          restoredCount: 0,
        }
      : {
          subject: "historical milestone/board closing dates",
          status: "NOT RESTORABLE THROUGH CURRENT API",
          detail: "Closing dates are retained in local source metadata but not sent to create APIs",
          sourceCount: closingDates,
          restoredCount: 0,
        },
    {
      subject: "exact board card ordering",
      status: "NOT PRESENT IN EXPORT",
      detail: "The export does not contain a reliable board index",
    },
    {
      subject: "attachment binaries in export ZIP",
      status: "NOT PRESENT IN EXPORT",
      detail: "HacknPlan's CSV export ZIP does not contain attachment binary files",
    },
    context.dataset.attachmentPlaceholders.length === 0
      ? {
          subject: "attachment placeholder relationships",
          status: "NOT PRESENT IN EXPORT",
          detail: "No attachment-style description placeholders were found",
        }
      : {
          subject: "attachment placeholder relationships",
          status: "UNRESOLVED",
          detail:
            "The ZIP has no attachment binaries and the API does not guarantee that re-uploaded files relink exported $N tokens",
          sourceCount: context.dataset.attachmentPlaceholders.length,
          restoredCount: 0,
        },
    {
      subject: "optional live attachment copies",
      status:
        attachmentMappings > 0
          ? "PARTIALLY RESTORED"
          : "UNRESOLVED",
      detail:
        context.options.copyAttachmentsFromSource === true
          ? `${String(attachmentMappings)} live source attachments were copied; placeholder relinking remains unverified`
          : "Live attachment recovery was not selected",
      restoredCount: attachmentMappings,
    },
    context.dataset.dependencies.length === 0
      ? {
          subject: "dependencies",
          status: "NOT PRESENT IN EXPORT",
          detail: "No dependency rows were present",
          sourceCount: 0,
          restoredCount: 0,
        }
      : subscriptionSkippedDependencies > 0
        ? {
            subject: "dependencies",
            status: "SKIPPED BY SUBSCRIPTION LIMIT",
            detail: "At least one dependency was rejected as a premium/subscription feature",
            sourceCount: context.dataset.dependencies.length,
            restoredCount: Object.keys(context.state.operations.dependencies).length,
          }
        : resourceClassification(
            "dependencies",
            context.dataset.dependencies.length,
            executed ? Object.keys(context.state.operations.dependencies).length : 0,
          ),
  ];

  result.push(
    worklogs === 0
      ? {
          subject: "work logs",
          status: "NOT PRESENT IN EXPORT",
          detail: "No work-log rows were present",
          sourceCount: 0,
          restoredCount: 0,
        }
      : {
          subject: "work logs",
          status: "NOT RESTORABLE THROUGH CURRENT API",
          detail: "Historical work-log values/timestamps are not restored by the supported core API workflow",
          sourceCount: worklogs,
          restoredCount: 0,
        },
    designElementTypes === 0
      ? {
          subject: "design model",
          status: "NOT PRESENT IN EXPORT",
          detail: "No design-element types were present",
          sourceCount: 0,
          restoredCount: 0,
        }
      : {
          subject: "design model",
          status: "NOT RESTORABLE THROUGH CURRENT API",
          detail: "Design-model content is outside the core importer and is not requested or mutated",
          sourceCount: designElementTypes,
          restoredCount: 0,
        },
    context.dataset.subtasks.length === 0
      ? {
          subject: "exact subtask ordering",
          status: "NOT PRESENT IN EXPORT",
          detail: "No subtasks were present",
          sourceCount: 0,
          restoredCount: 0,
        }
      : context.dataset.subtasks.some((item) => item.order === undefined)
        ? {
            subject: "exact subtask ordering",
            status: "NOT PRESENT IN EXPORT",
            detail: "At least one exported subtask lacks explicit ordering metadata",
            sourceCount: context.dataset.subtasks.length,
            restoredCount: 0,
          }
        : resourceClassification(
            "exact subtask ordering",
            context.dataset.subtasks.length,
            mappedSubtasks,
          ),
  );
  return result;
}

function resourceClassification(
  subject: string,
  sourceCount: number,
  restoredCount: number,
): ImportClassification {
  if (sourceCount === 0) {
    return {
      subject,
      status: "NOT PRESENT IN EXPORT",
      detail: `No ${subject} were present in the source export`,
      sourceCount,
      restoredCount,
    };
  }
  const status =
    restoredCount === sourceCount
      ? "RESTORED"
      : restoredCount === 0
        ? "UNRESOLVED"
        : "PARTIALLY RESTORED";
  return {
    subject,
    status,
    detail: `${String(restoredCount)} of ${String(sourceCount)} restored`,
    sourceCount,
    restoredCount,
  };
}

function sourceCounts(dataset: ImportDataset): Record<string, number> {
  return {
    projects: 1,
    milestones: dataset.milestones.length,
    boards: dataset.boards.length,
    users: dataset.users.length,
    workItems: dataset.workItems.length,
    assignments: dataset.assignments.length,
    categories: dataset.categories.length,
    stages: dataset.stages.length,
    importanceLevels: dataset.importanceLevels.length,
    subtasks: dataset.subtasks.length,
    tags: dataset.tags.length,
    workItemTags: dataset.workItemTags.length,
    dependencies: dataset.dependencies.length,
    worklogs: dataset.sourceFeatureCounts?.worklogs ?? 0,
    designElementTypes: dataset.sourceFeatureCounts?.designElementTypes ?? 0,
    attachmentPlaceholderWorkItems: dataset.attachmentPlaceholders.length,
  };
}

function prepareStateForExecution(
  state: ImportState,
  dataset: ImportDataset,
  options: ImportOptions,
  resumed: boolean,
): void {
  const appendMetadata = options.appendSourceMetadata === true;
  const recordedAppendMetadata = state.appendSourceMetadata === true;
  const hasMappedWorkItems = Object.keys(state.mappings.workItems).length > 0;
  if (resumed && hasMappedWorkItems && appendMetadata !== recordedAppendMetadata) {
    throw new StateConsistencyError(
      "--append-source-metadata cannot be changed after destination work items have been created",
    );
  }

  if (
    resumed &&
    state.sourceSnapshot !== undefined &&
    hasResourceProgress(state) &&
    importDatasetMutationSemantics(state.sourceSnapshot, recordedAppendMetadata) !==
      importDatasetMutationSemantics(dataset, appendMetadata)
  ) {
    throw new StateConsistencyError(
      "The normalized import data differs from the persisted source snapshot; use the original timezone/options or a new state file",
    );
  }

  if (state.destinationProjectId !== undefined) {
    if (
      options.target.kind === "existing" &&
      options.target.projectId !== state.destinationProjectId
    ) {
      throw new StateConsistencyError(
        `State targets project ${String(state.destinationProjectId)}, not requested project ${String(options.target.projectId)}`,
      );
    }
    if (options.target.kind === "create" && !state.destinationCreatedByImporter) {
      throw new StateConsistencyError(
        "State belongs to an existing-project import and cannot resume in create-project mode",
      );
    }
  }

  const persistedEmails = new Map(
    (state.sourceSnapshot?.users ?? [])
      .map((user) => [user.id, normalizeEmail(user.resolvedEmail)] as const)
      .filter((entry): entry is readonly [number, string] => entry[1] !== null),
  );
  const snapshot = structuredClone(dataset);
  for (const user of snapshot.users) {
    user.resolvedEmail = normalizeEmail(user.resolvedEmail) ?? persistedEmails.get(user.id) ?? null;
  }
  state.sourceSnapshot = snapshot;
  state.appendSourceMetadata = appendMetadata;
}

function hasResourceProgress(state: ImportState): boolean {
  return (
    state.destinationCreatedByImporter ||
    state.destinationProjectId !== undefined ||
    state.projectCreationAttempt !== undefined ||
    Object.values(state.mappings).some((mapping) => Object.keys(mapping).length > 0)
  );
}

/**
 * Canonicalizes only fields that can affect destination mutations.
 *
 * In particular, live-enriched user resolution fields are deliberately
 * omitted so a persisted execution snapshot can be compared with a newly
 * generated offline plan without treating `resolvedEmail` as a plan edit.
 */
export function importDatasetMutationSemantics(
  dataset: ImportDatasetMutationView,
  appendMetadata: boolean,
): string {
  const semantics = {
    project: dataset.sourceProject,
    milestones: [...dataset.milestones].sort(byNumericId).map((value) => ({
      id: value.id,
      name: value.name,
      info: value.info,
      startingDate: value.startingDate ?? null,
      dueDate: value.dueDate ?? null,
    })),
    boards: [...dataset.boards].sort(byNumericId).map((value) => ({
      id: value.id,
      milestoneId: value.milestoneId,
      name: value.name,
      description: value.description,
      info: value.info,
      startingDate: value.startingDate ?? null,
      dueDate: value.dueDate ?? null,
    })),
    users: [...dataset.users].sort(byNumericId).map((value) => ({
      id: value.id,
      username: value.username,
      fullName: value.fullName,
      isActive: value.isActive,
      isAdmin: value.isAdmin,
    })),
    categories: [...dataset.categories].sort(byNumericId),
    stages: [...dataset.stages].sort(byNumericId),
    importanceLevels: [...dataset.importanceLevels].sort(byNumericId),
    workItems: [...dataset.workItems].sort(byNumericId).map((value) => ({
      ...value,
      description: descriptionForImport(value, appendMetadata),
    })),
    assignments: [...dataset.assignments].sort(
      (left, right) => left.workItemId - right.workItemId || left.userId - right.userId,
    ),
    subtasks: [...dataset.subtasks].sort(byNumericId),
    tags: [...dataset.tags].sort(byNumericId),
    workItemTags: [...dataset.workItemTags].sort(
      (left, right) => left.workItemId - right.workItemId || left.tagId - right.tagId,
    ),
    dependencies: [...dataset.dependencies].sort(
      (left, right) =>
        left.workItemId - right.workItemId ||
        left.dependencyWorkItemId - right.dependencyWorkItemId,
    ),
  };
  return JSON.stringify(
    canonicalMutationValue(semantics) as Record<string, unknown>,
  );
}

function canonicalMutationValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalMutationValue(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right, "en-US"))
        .map(([key, item]) => [key, canonicalMutationValue(item)]),
    );
  }
  return value;
}

type ImportDatasetMutationView = {
  readonly sourceProject: ImportDataset["sourceProject"];
  readonly milestones: readonly ImportDataset["milestones"][number][];
  readonly boards: readonly ImportDataset["boards"][number][];
  readonly users: readonly ImportDataset["users"][number][];
  readonly categories: readonly ImportDataset["categories"][number][];
  readonly stages: readonly ImportDataset["stages"][number][];
  readonly importanceLevels: readonly ImportDataset["importanceLevels"][number][];
  readonly workItems: readonly ImportDataset["workItems"][number][];
  readonly assignments: readonly ImportDataset["assignments"][number][];
  readonly subtasks: readonly ImportDataset["subtasks"][number][];
  readonly tags: readonly ImportDataset["tags"][number][];
  readonly workItemTags: readonly ImportDataset["workItemTags"][number][];
  readonly dependencies: readonly ImportDataset["dependencies"][number][];
};

function validateOptions(options: ImportOptions): void {
  if (options.target.kind === "existing") {
    if (!Number.isSafeInteger(options.target.projectId) || options.target.projectId <= 0) {
      throw new ImportSafetyError("Destination project ID must be a positive safe integer");
    }
  } else if (
    options.target.projectName !== undefined &&
    options.target.projectName.trim() === ""
  ) {
    throw new ImportSafetyError("Destination project name cannot be blank");
  }
  if (
    options.projectCreation?.costMetric !== undefined &&
    options.projectCreation.costMetric.trim() === ""
  ) {
    throw new ImportSafetyError("Project cost metric cannot be blank");
  }
  if (
    options.projectCreation?.hoursPerDay !== undefined &&
    (!Number.isFinite(options.projectCreation.hoursPerDay) ||
      options.projectCreation.hoursPerDay <= 0)
  ) {
    throw new ImportSafetyError("Project hours per day must be a positive finite number");
  }
  if (
    options.projectCreation?.workspaceId !== undefined &&
    (!Number.isSafeInteger(options.projectCreation.workspaceId) ||
      options.projectCreation.workspaceId <= 0)
  ) {
    throw new ImportSafetyError("Destination workspace ID must be a positive safe integer");
  }
  if (
    options.copyAttachmentsFromSource === true &&
    (options.attachmentMultipartField === undefined ||
      options.attachmentMultipartField.trim() === "")
  ) {
    throw new ImportSafetyError(
      "--copy-attachments-from-source requires an explicit API-verified multipart field name",
    );
  }
  if (
    options.maximumAttachmentBytes !== undefined &&
    (!Number.isSafeInteger(options.maximumAttachmentBytes) || options.maximumAttachmentBytes <= 0)
  ) {
    throw new ImportSafetyError("Maximum attachment size must be a positive safe integer");
  }
}

function uniqueByNormalizedName<T extends { name: string }>(
  values: T[],
  label: string,
): Map<string, T> {
  const result = new Map<string, T>();
  for (const value of values) {
    const key = normalizeExactName(value.name);
    if (result.has(key)) {
      throw new ImportSafetyError(
        `Destination has ambiguous duplicate ${label} name ${JSON.stringify(value.name)}`,
      );
    }
    result.set(key, value);
  }
  return result;
}

function normalizeEmail(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLocaleLowerCase("en-US") ?? "";
  return normalized === "" ? null : normalized;
}

async function enrichSourceUsers(context: ExecutionContext): Promise<void> {
  if (context.dataset.users.length === 0) return;
  let sourceUsers: ApiProjectUser[];
  try {
    sourceUsers = await context.client.listProjectUsers(context.dataset.sourceProject.id);
  } catch (error: unknown) {
    const status = errorStatus(error);
    if (status !== 403 && status !== 404) throw error;
    context.warnings.push({
      phase: "users",
      code: "SOURCE_USERS_UNAVAILABLE",
      message:
        "Source project users could not be queried; unresolved email addresses remain null",
    });
    return;
  }

  for (const source of context.dataset.users) {
    let matched = sourceUsers.find((candidate) => candidate.id === source.id);
    if (matched === undefined) {
      const username = normalizeExactName(source.username);
      const candidates = sourceUsers.filter(
        (candidate) =>
          candidate.username !== undefined &&
          normalizeExactName(candidate.username) === username,
      );
      if (candidates.length === 1) matched = candidates[0];
    }
    if (matched === undefined) {
      const fullName = normalizeExactName(source.fullName);
      const candidates = sourceUsers.filter(
        (candidate) =>
          candidate.fullName !== undefined &&
          normalizeExactName(candidate.fullName) === fullName,
      );
      if (candidates.length === 1) matched = candidates[0];
    }
    const email = normalizeEmail(matched?.email);
    if (email !== null) {
      context.authoritativeSourceEmails.set(source.id, email);
      source.resolvedEmail = email;
      const snapshotUser = context.state.sourceSnapshot?.users.find(
        (candidate) => candidate.id === source.id,
      );
      if (snapshotUser !== undefined) snapshotUser.resolvedEmail = email;
    }
  }
  if (context.authoritativeSourceEmails.size > 0) {
    await context.stateStore.save(context.state);
  }
}

function resolvedSourceEmail(context: ExecutionContext, source: SourceUser): string | null {
  const persisted = context.state.sourceSnapshot?.users.find(
    (candidate) => candidate.id === source.id,
  )?.resolvedEmail;
  return (
    context.authoritativeSourceEmails.get(source.id) ??
    normalizeEmail(source.resolvedEmail) ??
    normalizeEmail(persisted)
  );
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("status" in error)) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

function destinationProjectId(context: ExecutionContext): number {
  const value = context.state.destinationProjectId;
  if (value === undefined) throw new StateConsistencyError("Destination project has not been resolved");
  assertDestinationIsNotSource(context.dataset.sourceProject.id, value);
  return value;
}

function requiredMapping(
  context: ExecutionContext,
  kind: MappingKind,
  sourceId: number | string,
): number {
  const value = context.state.mappings[kind][String(sourceId)];
  if (value === undefined) {
    throw new StateConsistencyError(`${kind} source ID ${String(sourceId)} has no destination mapping`);
  }
  return value;
}

function nonempty<K extends string>(
  key: K,
  value: string | null | undefined,
): Record<K, string> | Record<string, never> {
  if (value === undefined || value === null || value === "") return {};
  return { [key]: value } as Record<K, string>;
}

function byNumericId<T extends { id: number }>(left: T, right: T): number {
  return left.id - right.id;
}

function replaceById<T extends { id: number }>(values: T[], replacement: T): void {
  const index = values.findIndex((value) => value.id === replacement.id);
  if (index === -1) values.push(replacement);
  else values[index] = replacement;
}

function assertCreatedId(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new StateConsistencyError(`${label} response did not contain a valid generated ID`);
  }
}

function progress(
  context: ExecutionContext,
  phase: ImportPhase,
  operation: string,
  completed?: number,
  total?: number,
  sourceId?: number | string,
): void {
  context.options.onProgress?.({
    phase,
    operation,
    ...(completed === undefined ? {} : { completed }),
    ...(total === undefined ? {} : { total }),
    ...(sourceId === undefined ? {} : { sourceId }),
  });
}

function emptyCounts(): Record<CountKind, number> {
  return {
    project: 0,
    milestones: 0,
    boards: 0,
    users: 0,
    workItems: 0,
    stages: 0,
    assignments: 0,
    tags: 0,
    subtasks: 0,
    dependencies: 0,
    attachments: 0,
  };
}

function redactError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/ApiKey\s+[^\s,;]+/giu, "ApiKey [REDACTED]")
    .replace(/(authorization\s*[:=]\s*)[^\s,;]+/giu, "$1[REDACTED]");
}
