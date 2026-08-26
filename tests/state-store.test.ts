import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ImportDataset } from "../src/importer/index.js";
import {
  JsonFileImportStateStore,
  createImportState,
  importDatasetFromState,
  readImportStateFile,
} from "../src/state/index.js";

const directories: string[] = [];
const HASH = "c".repeat(64);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("explicit import-state files", () => {
  it("atomically overwrites the same file and retains the normalized source snapshot", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "resume.json");
    const store = new JsonFileImportStateStore(path);
    const source = sourceDataset();
    const state = createImportState({
      zipHash: HASH,
      sourceProjectId: source.sourceProject.id,
      toolVersion: "test",
      sourceSnapshot: source,
      appendSourceMetadata: true,
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    await store.save(state);
    state.destinationProjectId = 900;
    state.mappings.project["7"] = 900;
    state.mappings.workItems["11"] = 901;
    await store.save(state);

    const loaded = await readImportStateFile(path);
    expect(loaded.destinationProjectId).toBe(900);
    expect(loaded.mappings.workItems).toEqual({ "11": 901 });
    expect(loaded.appendSourceMetadata).toBe(true);
    expect(importDatasetFromState(loaded)).toEqual(source);
    expect((await readdir(directory)).sort()).toEqual(["resume.json"]);
  });

  it("round-trips built-in negative category mappings but rejects reserved zero", async () => {
    const directory = await temporaryDirectory();
    const validPath = join(directory, "valid-category-resume.json");
    const validStore = new JsonFileImportStateStore(validPath);
    const valid = createImportState({
      zipHash: HASH,
      sourceProjectId: 7,
      toolVersion: "test",
      sourceSnapshot: sourceDataset(),
    });
    valid.mappings.categories["-1"] = -1;
    await validStore.save(valid);

    await expect(readImportStateFile(validPath)).resolves.toMatchObject({
      mappings: { categories: { "-1": -1 } },
    });

    const invalidPath = join(directory, "invalid-category-resume.json");
    const invalidStore = new JsonFileImportStateStore(invalidPath);
    const invalid = createImportState({
      zipHash: HASH,
      sourceProjectId: 7,
      toolVersion: "test",
    });
    invalid.mappings.categories["-1"] = 0;
    await invalidStore.save(invalid);

    await expect(readImportStateFile(invalidPath)).rejects.toThrow(
      "Import-state categories mappings are malformed",
    );
  });

  it("rejects a requested or replacement archive hash that does not match", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "resume.json");
    const store = new JsonFileImportStateStore(path);
    const source = sourceDataset();
    await store.save(
      createImportState({
        zipHash: HASH,
        sourceProjectId: source.sourceProject.id,
        toolVersion: "test",
        sourceSnapshot: source,
      }),
    );

    await expect(store.load("d".repeat(64))).rejects.toThrow("different ZIP archive");
    await expect(
      store.save(
        createImportState({
          zipHash: "d".repeat(64),
          sourceProjectId: source.sourceProject.id,
          toolVersion: "test",
        }),
      ),
    ).rejects.toThrow("Refusing to overwrite");
    expect((await readImportStateFile(path)).zipHash).toBe(HASH);
  });

  it("fails clearly when verification state has no persisted source snapshot", () => {
    const state = createImportState({
      zipHash: HASH,
      sourceProjectId: 7,
      toolVersion: "legacy-test",
    });
    expect(() => importDatasetFromState(state)).toThrow("original ZIP");
  });

  it("rejects malformed persisted source feature counts", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "resume.json");
    const store = new JsonFileImportStateStore(path);
    const source = sourceDataset();
    source.sourceFeatureCounts = { worklogs: -1, designElementTypes: 1 };
    await store.save(
      createImportState({
        zipHash: HASH,
        sourceProjectId: source.sourceProject.id,
        toolVersion: "test",
        sourceSnapshot: source,
      }),
    );

    await expect(readImportStateFile(path)).rejects.toThrow("source feature counts");
  });
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "hacknplan-state-test-"));
  directories.push(directory);
  return directory;
}

function sourceDataset(): ImportDataset {
  return {
    zipHash: HASH,
    sourceFeatureCounts: { worklogs: 2, designElementTypes: 1 },
    sourceProject: {
      id: 7,
      name: "Source",
      description: "",
      info: "",
      creationDate: "2020-01-02 03:04:05",
    },
    milestones: [],
    boards: [],
    users: [],
    categories: [{ id: 1, name: "Programming" }],
    stages: [{ id: 1, name: "Planned" }],
    importanceLevels: [{ id: 1, name: "Normal" }],
    workItems: [
      {
        id: 11,
        title: "Task",
        description: "Description",
        creatorUserId: null,
        boardId: null,
        categoryId: 1,
        stageId: 1,
        importanceLevelId: 1,
        estimatedCost: 0,
        finalCost: 0,
        isStory: false,
        parentUserStoryId: null,
        creationDate: "2020-01-02 03:04:05",
        updateDate: "2020-01-03 03:04:05",
        completionDate: null,
      },
    ],
    assignments: [],
    subtasks: [],
    tags: [],
    workItemTags: [],
    dependencies: [],
    attachmentPlaceholders: [],
  };
}
