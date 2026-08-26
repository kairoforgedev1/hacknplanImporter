import type { ExportDateValue } from "../models/export.js";

const HACKNPLAN_DATE =
  /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(AM|PM)$/i;
const ISO_LOCAL_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?)?$/;
const ISO_EXPLICIT_DATE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):?(\d{2}))$/i;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function validComponents(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (
    year < 1000 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return false;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** Parse without silently assigning a timezone to local HacknPlan timestamps. */
export function parseExportDate(raw: string): ExportDateValue | null {
  const value = raw.trim();
  if (value === "") {
    return { raw, normalized: null, timezone: "empty" };
  }

  const hacknPlan = HACKNPLAN_DATE.exec(value);
  if (hacknPlan !== null) {
    const month = Number(hacknPlan[1]);
    const day = Number(hacknPlan[2]);
    const year = Number(hacknPlan[3]);
    let hour = Number(hacknPlan[4]);
    const minute = Number(hacknPlan[5]);
    const second = Number(hacknPlan[6]);
    const meridiem = hacknPlan[7]?.toUpperCase();
    if (hour < 1 || hour > 12) {
      return null;
    }
    hour = hour % 12 + (meridiem === "PM" ? 12 : 0);
    if (!validComponents(year, month, day, hour, minute, second)) {
      return null;
    }
    return {
      raw,
      normalized: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`,
      timezone: "unspecified",
    };
  }

  const explicit = ISO_EXPLICIT_DATE.exec(value);
  if (explicit !== null) {
    const year = Number(explicit[1]);
    const month = Number(explicit[2]);
    const day = Number(explicit[3]);
    const hour = Number(explicit[4]);
    const minute = Number(explicit[5]);
    const second = Number(explicit[6] ?? "0");
    if (!validComponents(year, month, day, hour, minute, second)) {
      return null;
    }
    const offsetHour = Number(explicit[10] ?? "0");
    const offsetMinute = Number(explicit[11] ?? "0");
    if (offsetHour > 23 || offsetMinute > 59) {
      return null;
    }
    const milliseconds = Number((explicit[7] ?? "").padEnd(3, "0").slice(0, 3));
    const direction = explicit[9] === "-" ? -1 : 1;
    const offsetMilliseconds =
      direction * (offsetHour * 60 + offsetMinute) * 60 * 1000;
    const epoch =
      Date.UTC(year, month - 1, day, hour, minute, second, milliseconds) -
      offsetMilliseconds;
    return { raw, normalized: new Date(epoch).toISOString(), timezone: "explicit" };
  }

  const isoLocal = ISO_LOCAL_DATE.exec(value);
  if (isoLocal !== null) {
    const year = Number(isoLocal[1]);
    const month = Number(isoLocal[2]);
    const day = Number(isoLocal[3]);
    const hour = Number(isoLocal[4] ?? "0");
    const minute = Number(isoLocal[5] ?? "0");
    const second = Number(isoLocal[6] ?? "0");
    if (!validComponents(year, month, day, hour, minute, second)) {
      return null;
    }
    const normalized =
      isoLocal[4] === undefined
        ? `${year}-${pad(month)}-${pad(day)}`
        : `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
    return { raw, normalized, timezone: "unspecified" };
  }

  return null;
}
