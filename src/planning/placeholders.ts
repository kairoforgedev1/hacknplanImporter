import type { WorkItemRow } from "../models/export.js";

export interface AttachmentPlaceholderOccurrence {
  readonly token: string;
  readonly attachmentIndex: number;
  readonly characterOffset: number;
}

export interface WorkItemAttachmentPlaceholders {
  readonly sourceWorkItemId: number;
  readonly title: string;
  readonly occurrences: readonly AttachmentPlaceholderOccurrence[];
}

export interface AttachmentPlaceholderReport {
  readonly workItemCount: number;
  readonly referenceCount: number;
  readonly workItems: readonly WorkItemAttachmentPlaceholders[];
}

const PLACEHOLDER_PATTERN = /(?<![\p{L}\p{N}_$])\$([1-9]\d*)(?!\d)/gu;

export function scanDescriptionAttachmentPlaceholders(
  description: string,
): readonly AttachmentPlaceholderOccurrence[] {
  const occurrences: AttachmentPlaceholderOccurrence[] = [];
  for (const match of description.matchAll(PLACEHOLDER_PATTERN)) {
    const rawIndex = match[1];
    if (rawIndex === undefined || match.index === undefined) {
      continue;
    }
    const attachmentIndex = Number(rawIndex);
    if (!Number.isSafeInteger(attachmentIndex)) {
      continue;
    }
    occurrences.push({
      token: match[0],
      attachmentIndex,
      characterOffset: match.index,
    });
  }
  return occurrences;
}

export function scanAttachmentPlaceholders(
  workItems: readonly Pick<WorkItemRow, "workItemId" | "title" | "description">[],
): AttachmentPlaceholderReport {
  const matchingItems: WorkItemAttachmentPlaceholders[] = [];
  let referenceCount = 0;
  const sorted = [...workItems].sort((left, right) => left.workItemId - right.workItemId);
  for (const workItem of sorted) {
    const occurrences = scanDescriptionAttachmentPlaceholders(workItem.description);
    if (occurrences.length === 0) {
      continue;
    }
    referenceCount += occurrences.length;
    matchingItems.push({
      sourceWorkItemId: workItem.workItemId,
      title: workItem.title,
      occurrences,
    });
  }
  return {
    workItemCount: matchingItems.length,
    referenceCount,
    workItems: matchingItems,
  };
}
