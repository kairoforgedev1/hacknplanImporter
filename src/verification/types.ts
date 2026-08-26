export type VerificationDifferenceKind =
  | "missing"
  | "unexpected"
  | "mismatch"
  | "normalized"
  | "unresolved"
  | "unsupported";

export interface VerificationDifference {
  kind: VerificationDifferenceKind;
  entity:
    | "project"
    | "milestone"
    | "board"
    | "work-item"
    | "assignment"
    | "parent-relationship"
    | "backlog"
    | "distribution";
  sourceId?: string;
  destinationId?: number;
  field?: string;
  expected?: unknown;
  actual?: unknown;
  message: string;
}

export interface VerificationDistribution {
  expected: Record<string, number>;
  actual: Record<string, number>;
  unavailable?: number;
}

export interface VerificationFieldCoverage {
  compared: number;
  matched: number;
  mismatched: number;
  unsupported: number;
}

export interface VerificationEntityCounts {
  expected: number;
  mapped: number;
  found: number;
}

export interface VerificationReport {
  ok: boolean;
  sourceProjectId: number;
  destinationProjectId: number;
  expectedWorkItems: number;
  mappedWorkItems: number;
  foundWorkItems: number;
  counts: {
    milestones: VerificationEntityCounts;
    boards: VerificationEntityCounts;
    workItems: VerificationEntityCounts;
  };
  backlogSourceWorkItemIds: number[];
  distributions: {
    categories: VerificationDistribution;
    stages: VerificationDistribution;
    importanceLevels: VerificationDistribution;
  };
  descriptionIntegrity: {
    exact: number;
    lineEndingOnlyDifferences: number;
    mismatches: number;
  };
  backlogIntegrity: {
    expectedSourceWorkItemIds: number[];
    foundSourceWorkItemIds: number[];
    mismatchedSourceWorkItemIds: number[];
  };
  assignmentIntegrity: {
    expected: number;
    resolvable: number;
    verified: number;
    missing: number;
    unresolved: number;
    unsupported: number;
  };
  parentRelationshipIntegrity: {
    expected: number;
    verified: number;
    missing: number;
  };
  fieldCoverage: Record<string, VerificationFieldCoverage>;
  sourceMetadata: {
    appendSourceMetadata: boolean;
    immutableTimestampsPersistedInState: boolean;
  };
  classifications: ImportClassification[];
  differences: VerificationDifference[];
  verifiedAt: string;
}
import type { ImportClassification } from "../importer/types.js";
