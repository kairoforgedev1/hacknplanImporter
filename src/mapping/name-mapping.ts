import type { HacknPlanExport } from "../models/export.js";

export type ResourceId = string | number;

export interface NamedResource<Id extends ResourceId = number> {
  readonly id: Id;
  readonly name: string;
}

export interface NameMappingMatch<
  SourceId extends ResourceId = number,
  DestinationId extends ResourceId = number,
> {
  readonly sourceId: SourceId;
  readonly sourceName: string;
  readonly destinationId: DestinationId;
  readonly destinationName: string;
  readonly normalizedName: string;
}

export type UnresolvedNameReason = "not_found" | "ambiguous_destination";

export interface UnresolvedNameMapping<
  SourceId extends ResourceId = number,
  DestinationId extends ResourceId = number,
> {
  readonly sourceId: SourceId;
  readonly sourceName: string;
  readonly normalizedName: string;
  readonly reason: UnresolvedNameReason;
  readonly candidates: readonly NamedResource<DestinationId>[];
}

export interface DestinationNameCollision<DestinationId extends ResourceId = number> {
  readonly normalizedName: string;
  readonly destinations: readonly NamedResource<DestinationId>[];
}

export interface NameMappingResult<
  SourceId extends ResourceId = number,
  DestinationId extends ResourceId = number,
> {
  readonly ok: boolean;
  readonly bySourceId: Readonly<Record<string, DestinationId>>;
  readonly matches: readonly NameMappingMatch<SourceId, DestinationId>[];
  readonly unresolved: readonly UnresolvedNameMapping<SourceId, DestinationId>[];
  readonly destinationCollisions: readonly DestinationNameCollision<DestinationId>[];
}

/** The only automatic name normalization allowed for master-data matching. */
export function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

function compareIds(left: ResourceId, right: ResourceId): number {
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  return String(left).localeCompare(String(right), "en-US");
}

export function mapNamedResources<
  SourceId extends ResourceId,
  DestinationId extends ResourceId,
>(
  sourceResources: readonly NamedResource<SourceId>[],
  destinationResources: readonly NamedResource<DestinationId>[],
): NameMappingResult<SourceId, DestinationId> {
  const destinationByName = new Map<string, NamedResource<DestinationId>[]>();
  for (const destination of destinationResources) {
    const key = normalizeName(destination.name);
    const existing = destinationByName.get(key);
    if (existing === undefined) {
      destinationByName.set(key, [destination]);
    } else {
      existing.push(destination);
    }
  }
  for (const candidates of destinationByName.values()) {
    candidates.sort((left, right) => compareIds(left.id, right.id));
  }

  const destinationCollisions: DestinationNameCollision<DestinationId>[] = [];
  for (const [name, destinations] of destinationByName) {
    if (destinations.length > 1) {
      destinationCollisions.push({ normalizedName: name, destinations });
    }
  }
  destinationCollisions.sort((left, right) =>
    left.normalizedName.localeCompare(right.normalizedName, "en-US"),
  );

  const bySourceId: Record<string, DestinationId> = {};
  const matches: NameMappingMatch<SourceId, DestinationId>[] = [];
  const unresolved: UnresolvedNameMapping<SourceId, DestinationId>[] = [];
  const sortedSources = [...sourceResources].sort((left, right) => compareIds(left.id, right.id));

  for (const source of sortedSources) {
    const key = normalizeName(source.name);
    const candidates = destinationByName.get(key) ?? [];
    if (candidates.length !== 1) {
      unresolved.push({
        sourceId: source.id,
        sourceName: source.name,
        normalizedName: key,
        reason: candidates.length === 0 ? "not_found" : "ambiguous_destination",
        candidates,
      });
      continue;
    }
    const destination = candidates[0];
    if (destination === undefined) {
      continue;
    }
    bySourceId[String(source.id)] = destination.id;
    matches.push({
      sourceId: source.id,
      sourceName: source.name,
      destinationId: destination.id,
      destinationName: destination.name,
      normalizedName: key,
    });
  }

  return {
    ok: unresolved.length === 0,
    bySourceId,
    matches,
    unresolved,
    destinationCollisions,
  };
}

export interface DestinationMasterData {
  readonly categories: readonly NamedResource<number>[];
  readonly stages: readonly NamedResource<number>[];
  readonly importanceLevels: readonly NamedResource<number>[];
}

export interface MasterDataMappingResult {
  readonly ok: boolean;
  readonly categories: NameMappingResult<number, number>;
  readonly stages: NameMappingResult<number, number>;
  readonly importanceLevels: NameMappingResult<number, number>;
}

export function mapMasterData(
  source: Pick<HacknPlanExport, "categories" | "stages" | "importanceLevels">,
  destination: DestinationMasterData,
): MasterDataMappingResult {
  const categories = mapNamedResources(
    source.categories.map((category) => ({ id: category.categoryId, name: category.name })),
    destination.categories,
  );
  const stages = mapNamedResources(
    source.stages.map((stage) => ({ id: stage.stageId, name: stage.name })),
    destination.stages,
  );
  const importanceLevels = mapNamedResources(
    source.importanceLevels.map((importance) => ({
      id: importance.importanceLevelId,
      name: importance.name,
    })),
    destination.importanceLevels,
  );
  return {
    ok: categories.ok && stages.ok && importanceLevels.ok,
    categories,
    stages,
    importanceLevels,
  };
}
