import { describe, expect, it } from "vitest";

import { integerIdOrNull } from "../src/ui/public/value-utils.js";

describe("UI ID normalization", () => {
  it("preserves absent optional relationships as null", () => {
    expect(integerIdOrNull(null)).toBeNull();
    expect(integerIdOrNull(undefined)).toBeNull();
    expect(integerIdOrNull("")).toBeNull();
    expect(integerIdOrNull("   ")).toBeNull();
  });

  it("preserves integer IDs without inventing values", () => {
    expect(integerIdOrNull(681_099)).toBe(681_099);
    expect(integerIdOrNull("681099")).toBe(681_099);
    expect(integerIdOrNull(-1)).toBe(-1);
    expect(integerIdOrNull(0)).toBe(0);
    expect(integerIdOrNull(false)).toBeNull();
    expect(integerIdOrNull("not-an-id")).toBeNull();
  });
});
