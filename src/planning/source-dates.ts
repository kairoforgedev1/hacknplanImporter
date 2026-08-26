import type { ExportDateValue } from "../models/export.js";

export interface ResolvedImportDate {
  readonly value: string | null;
  readonly error: string | null;
}

const LOCAL_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

function localPartsAt(epochMilliseconds: number, timeZone: string): readonly number[] {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "iso8601",
    numberingSystem: "latn",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const values = new Map(
    formatter
      .formatToParts(new Date(epochMilliseconds))
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );
  return [
    values.get("year") ?? 0,
    values.get("month") ?? 0,
    values.get("day") ?? 0,
    values.get("hour") ?? 0,
    values.get("minute") ?? 0,
    values.get("second") ?? 0,
  ];
}

function sameParts(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function resolveLocalDateTime(normalized: string, sourceTimezone: string): ResolvedImportDate {
  const match = LOCAL_DATE_TIME.exec(normalized);
  if (match === null) {
    // A date without a time can be sent without inventing an instant.
    if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
      return { value: normalized, error: null };
    }
    return { value: null, error: `Unsupported normalized local date ${JSON.stringify(normalized)}` };
  }
  const desired = match.slice(1).map(Number);
  const naiveUtc = Date.UTC(
    desired[0] ?? 0,
    (desired[1] ?? 1) - 1,
    desired[2] ?? 1,
    desired[3] ?? 0,
    desired[4] ?? 0,
    desired[5] ?? 0,
  );

  try {
    // Collect offsets on both sides of DST boundaries, then retain every exact local match.
    const offsets = new Set<number>();
    for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
      const probe = naiveUtc + hours * 60 * 60 * 1000;
      const local = localPartsAt(probe, sourceTimezone);
      const representedAsUtc = Date.UTC(
        local[0] ?? 0,
        (local[1] ?? 1) - 1,
        local[2] ?? 1,
        local[3] ?? 0,
        local[4] ?? 0,
        local[5] ?? 0,
      );
      offsets.add(representedAsUtc - probe);
    }
    const candidates = [...offsets]
      .map((offset) => naiveUtc - offset)
      .filter((candidate) => sameParts(localPartsAt(candidate, sourceTimezone), desired));
    const uniqueCandidates = [...new Set(candidates)].sort((left, right) => left - right);
    if (uniqueCandidates.length === 0) {
      return {
        value: null,
        error: `${normalized} does not identify a valid local time in ${sourceTimezone} (possible daylight-saving gap)`,
      };
    }
    if (uniqueCandidates.length > 1) {
      return {
        value: null,
        error: `${normalized} is ambiguous in ${sourceTimezone} because it occurs twice across a daylight-saving transition`,
      };
    }
    return { value: new Date(uniqueCandidates[0] ?? 0).toISOString(), error: null };
  } catch {
    return { value: null, error: `Invalid IANA source timezone ${JSON.stringify(sourceTimezone)}` };
  }
}

export function resolveImportDate(
  date: ExportDateValue,
  sourceTimezone?: string,
): ResolvedImportDate {
  if (date.timezone === "empty") {
    return { value: null, error: null };
  }
  if (date.normalized === null) {
    return { value: null, error: `Unable to normalize date ${JSON.stringify(date.raw)}` };
  }
  if (date.timezone === "explicit") {
    return { value: date.normalized, error: null };
  }
  if (sourceTimezone === undefined || sourceTimezone.trim() === "") {
    return {
      value: null,
      error: `Date ${JSON.stringify(date.raw)} has no timezone; provide --source-timezone before importing this field`,
    };
  }
  return resolveLocalDateTime(date.normalized, sourceTimezone.trim());
}
