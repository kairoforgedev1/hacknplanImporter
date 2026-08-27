import { describe, expect, it } from "vitest";

import { costMetricFromExportId } from "../src/planning/cost-metric.js";

describe("export cost metric mapping", () => {
  it.each([
    [1, "hours"],
    [2, "days"],
    [3, "points"],
  ] as const)("maps CostMetricId %i to %s", (id, expected) => {
    expect(costMetricFromExportId(id)).toBe(expected);
  });

  it.each([null, undefined, 0, 4])("does not guess an unknown value %s", (value) => {
    expect(costMetricFromExportId(value)).toBeUndefined();
  });
});
