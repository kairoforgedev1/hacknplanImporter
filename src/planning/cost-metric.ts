export type HacknPlanCostMetric = "hours" | "days" | "points";

/**
 * HacknPlan CSV exports encode the project metric as a stable numeric ID,
 * while project creation accepts its lowercase API name.
 */
const EXPORT_COST_METRICS = new Map<number, HacknPlanCostMetric>([
  [1, "hours"],
  [2, "days"],
  [3, "points"],
]);

export function costMetricFromExportId(
  value: number | null | undefined,
): HacknPlanCostMetric | undefined {
  return value === null || value === undefined ? undefined : EXPORT_COST_METRICS.get(value);
}
