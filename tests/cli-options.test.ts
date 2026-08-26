import { describe, expect, it } from "vitest";
import { parseCliOptions } from "../src/cli/options.js";

describe("CLI safety options", () => {
  it("defaults to dry run", () => {
    const options = parseCliOptions(["--zip", "export.zip"]);
    expect(options.dryRun).toBe(true);
    expect(options.execute).toBe(false);
  });

  it("requires an explicit target mode for execution", () => {
    expect(() =>
      parseCliOptions(["--zip", "export.zip", "--execute"]),
    ).toThrow(/requires either/);
  });

  it("allows an explicit existing destination", () => {
    const options = parseCliOptions([
      "--zip",
      "export.zip",
      "--execute",
      "--target-project-id",
      "123",
    ]);
    expect(options.targetProjectId).toBe(123);
    expect(options.dryRun).toBe(false);
  });

  it("requires a verified multipart field before executing attachment copies", () => {
    expect(() =>
      parseCliOptions([
        "--zip",
        "export.zip",
        "--execute",
        "--target-project-id",
        "123",
        "--copy-attachments-from-source",
      ]),
    ).toThrow(/attachment upload is undocumented/);
  });

  it("keeps verification read-only", () => {
    expect(() =>
      parseCliOptions([
        "--verify",
        "--state",
        "state.json",
        "--target-project-id",
        "123",
        "--execute",
      ]),
    ).toThrow(/read-only/);
  });

  it("validates attachment limits, multipart fields, and explicit hosts", () => {
    expect(() =>
      parseCliOptions(["--zip", "export.zip", "--attachment-form-field", "bad field"]),
    ).toThrow(/letters/);
    expect(() =>
      parseCliOptions([
        "--zip",
        "export.zip",
        "--attachment-download-host",
        "https://files.example",
      ]),
    ).toThrow(/exact host/);

    const options = parseCliOptions([
      "--zip",
      "export.zip",
      "--attachment-download-host",
      "files.example",
      "--attachment-download-host",
      "cdn.example:443",
      "--max-attachment-bytes",
      "1",
      "--create-missing-tags",
    ]);
    expect(options.maxAttachmentBytes).toBe(1);
    expect(options.attachmentDownloadHosts).toEqual([
      "files.example",
      "cdn.example:443",
    ]);
    expect(options.createMissingTags).toBe(true);
  });

  it("accepts UI edit manifests for imports but not verification-only runs", () => {
    const options = parseCliOptions([
      "--zip",
      "export.zip",
      "--edit-manifest",
      "reports/edit-manifest.json",
    ]);
    expect(options.editManifest).toBe("reports/edit-manifest.json");

    expect(() =>
      parseCliOptions([
        "--verify",
        "--state",
        "state.json",
        "--target-project-id",
        "123",
        "--edit-manifest",
        "reports/edit-manifest.json",
      ]),
    ).toThrow(/cannot be combined/);
  });
});
