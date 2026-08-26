import { EXPORT_FILE_HEADERS } from "../../src/csv/file-specs.js";
import { parseExportDate } from "../../src/csv/date.js";
import {
  REQUIRED_EXPORT_FILES,
  createEmptyExport,
  type ExportDateValue,
  type ExportFileName,
  type HacknPlanExport,
  type WorkItemRow,
} from "../../src/models/export.js";
import type { ZipFixtureEntry } from "./zip-fixture.js";

export function exportDate(raw = ""): ExportDateValue {
  const parsed = parseExportDate(raw);
  if (parsed === null) throw new TypeError(`Invalid test date ${JSON.stringify(raw)}`);
  return parsed;
}

export function makeWorkItem(overrides: Partial<WorkItemRow> = {}): WorkItemRow {
  return {
    projectId: 240185,
    workItemId: 100,
    title: "Implement feature",
    description: "",
    creatorUserId: 30,
    boardId: 10,
    categoryId: 1,
    stageId: 2,
    designElementId: null,
    importanceLevelId: 3,
    estimatedCost: 0,
    finalCost: 0,
    dueDate: exportDate(),
    creationDate: exportDate("7/20/2026 6:54:07 AM"),
    updateDate: exportDate("7/21/2026 7:00:00 PM"),
    completionDate: exportDate(),
    isStory: false,
    parentUserStoryId: null,
    ...overrides,
  };
}

export function makeValidExport(overrides: Partial<HacknPlanExport> = {}): HacknPlanExport {
  return {
    ...createEmptyExport(),
    projects: [
      {
        projectId: 240185,
        name: "Moderator Madness",
        description: "Project description",
        info: "General info",
        costMetricId: 1,
        creationDate: exportDate("7/20/2026 6:54:07 AM"),
      },
    ],
    milestones: [
      {
        projectId: 240185,
        milestoneId: 20,
        name: "Release",
        info: "Feature complete",
        startingDate: exportDate(),
        dueDate: exportDate(),
        closingDate: exportDate("8/20/2026 1:00:00 PM"),
        creationDate: exportDate("7/20/2026 7:00:00 AM"),
      },
    ],
    boards: [
      {
        projectId: 240185,
        boardId: 10,
        milestoneId: 20,
        name: "Main board",
        description: "Board description",
        info: "Board info",
        startingDate: exportDate(),
        dueDate: exportDate(),
        closingDate: exportDate("8/21/2026 1:00:00 PM"),
        creationDate: exportDate("7/20/2026 8:00:00 AM"),
      },
    ],
    projectUsers: [
      {
        projectId: 240185,
        userId: 30,
        username: "owner",
        fullName: "Project Owner",
        isActive: true,
        isAdmin: true,
        joiningDate: exportDate("7/20/2026 6:55:00 AM"),
      },
    ],
    workItems: [makeWorkItem()],
    categories: [
      {
        projectId: 240185,
        categoryId: 1,
        name: "Programming",
        creationDate: exportDate("7/20/2026 6:54:07 AM"),
      },
    ],
    stages: [
      {
        projectId: 240185,
        stageId: 2,
        name: "Completed",
        status: 3,
        isUnblocker: false,
        creationDate: exportDate("7/20/2026 6:54:07 AM"),
      },
    ],
    importanceLevels: [
      {
        projectId: 240185,
        importanceLevelId: 3,
        name: "Normal",
        creationDate: exportDate("7/20/2026 6:54:07 AM"),
      },
    ],
    ...overrides,
  };
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function csv(rows: readonly (readonly string[])[]): string {
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export function makeValidExportArchiveEntries(): readonly ZipFixtureEntry[] {
  const rows: Partial<Record<ExportFileName, readonly (readonly string[])[]>> = {
    "project_data.csv": [["240185", "Moderator Madness", "", "", "1", "7/20/2026 6:54:07 AM"]],
    "boards_data.csv": [["240185", "10", "20", "Main board", "", "", "", "", "", "7/20/2026 8:00:00 AM"]],
    "milestones_data.csv": [["240185", "20", "Release", "Feature complete", "", "", "", "7/20/2026 7:00:00 AM"]],
    "project_users_data.csv": [["240185", "30", "owner", "Project Owner", "True", "True", "7/20/2026 6:55:00 AM"]],
    "workitem_data.csv": [["240185", "100", "Implement feature", "", "30", "10", "1", "2", "", "3", "0", "0", "", "7/20/2026 9:00:00 AM", "", "", "False", ""]],
    "categories_data.csv": [["240185", "1", "Programming", "7/20/2026 6:54:07 AM"]],
    "stages_data.csv": [["240185", "2", "Completed", "3", "False", "7/20/2026 6:54:07 AM"]],
    "importance_levels_data.csv": [["240185", "3", "Normal", "7/20/2026 6:54:07 AM"]],
  };
  return REQUIRED_EXPORT_FILES.map((fileName) => ({
    name: fileName,
    data: csv([EXPORT_FILE_HEADERS[fileName], ...(rows[fileName] ?? [])]),
  }));
}
