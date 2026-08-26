import { describe, expect, it } from "vitest";

import {
  mapMasterData,
  mapNamedResources,
  normalizeName,
} from "../src/mapping/name-mapping.js";
import { makeValidExport } from "./helpers/export-fixture.js";

describe("exact normalized name mapping", () => {
  it("normalizes only surrounding whitespace and case", () => {
    expect(normalizeName("  In Progress  ")).toBe("in progress");
    expect(normalizeName("In-Progress")).not.toBe(normalizeName("In progress"));
  });

  it("maps categories, stages, and importance levels to different destination IDs", () => {
    const source = makeValidExport();
    const result = mapMasterData(source, {
      categories: [{ id: 501, name: " programming " }],
      stages: [{ id: 601, name: "COMPLETED" }],
      importanceLevels: [{ id: 701, name: "Normal" }],
    });

    expect(result.ok).toBe(true);
    expect(result.categories.bySourceId).toEqual({ "1": 501 });
    expect(result.stages.bySourceId).toEqual({ "2": 601 });
    expect(result.importanceLevels.bySourceId).toEqual({ "3": 701 });
  });

  it("maps boards by name without reusing source IDs", () => {
    const result = mapNamedResources(
      [
        { id: 681099, name: "Moderator Madness" },
        { id: 684725, name: "Nerd Herd" },
      ],
      [
        { id: 11, name: " nerd herd " },
        { id: 12, name: "MODERATOR MADNESS" },
      ],
    );

    expect(result.ok).toBe(true);
    expect(result.bySourceId).toEqual({ "681099": 12, "684725": 11 });
  });

  it("maps milestones by exact normalized name", () => {
    const result = mapNamedResources(
      [{ id: 3, name: "KrazyNerdzProjects" }],
      [{ id: 9003, name: "  krazYnerdzprojects " }],
    );

    expect(result.matches).toEqual([
      expect.objectContaining({ sourceId: 3, destinationId: 9003 }),
    ]);
  });

  it("does not fuzzy-map an unrelated or merely similar value", () => {
    const result = mapNamedResources(
      [{ id: 1, name: "In progress" }],
      [{ id: 2, name: "In-progress" }],
    );

    expect(result.ok).toBe(false);
    expect(result.bySourceId).toEqual({});
    expect(result.unresolved).toEqual([
      expect.objectContaining({
        sourceId: 1,
        normalizedName: "in progress",
        reason: "not_found",
        candidates: [],
      }),
    ]);
  });

  it("refuses ambiguous destination names and reports sorted candidates", () => {
    const result = mapNamedResources(
      [{ id: "source", name: "Bug" }],
      [
        { id: 20, name: " bug " },
        { id: 10, name: "BUG" },
      ],
    );

    expect(result.ok).toBe(false);
    expect(result.unresolved[0]).toEqual(
      expect.objectContaining({
        reason: "ambiguous_destination",
        candidates: [
          { id: 10, name: "BUG" },
          { id: 20, name: " bug " },
        ],
      }),
    );
    expect(result.destinationCollisions).toEqual([
      expect.objectContaining({ normalizedName: "bug" }),
    ]);
  });

  it("returns deterministic source and collision ordering", () => {
    const result = mapNamedResources(
      [
        { id: 20, name: "Beta" },
        { id: 10, name: "Alpha" },
      ],
      [
        { id: 4, name: "beta" },
        { id: 3, name: " ALPHA " },
      ],
    );

    expect(result.matches.map((match) => match.sourceId)).toEqual([10, 20]);
  });
});
