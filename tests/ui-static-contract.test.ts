import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const publicDirectory = join("src", "ui", "public");

describe("local UI static contract", () => {
  it("provides every DOM element referenced by the browser application exactly once", async () => {
    const [html, javascript] = await Promise.all([
      readFile(join(publicDirectory, "index.html"), "utf8"),
      readFile(join(publicDirectory, "app.js"), "utf8"),
    ]);
    const htmlIds = [...html.matchAll(/\sid="([A-Za-z][A-Za-z0-9_-]*)"/gu)].map(
      (match) => match[1]!,
    );
    expect(new Set(htmlIds).size).toBe(htmlIds.length);

    const registry = /const dom = Object\.fromEntries\([\s\S]*?\]\.map\(\(id\)/u.exec(
      javascript,
    )?.[0];
    expect(registry).toBeDefined();
    const referencedIds = [...(registry ?? "").matchAll(/"([A-Za-z][A-Za-z0-9_-]*)"/gu)].map(
      (match) => match[1]!,
    );
    expect(referencedIds.length).toBeGreaterThan(60);
    for (const id of referencedIds) expect(htmlIds).toContain(id);
  });

  it("loads the null-safe ID helper as a module and labels execution as project creation", async () => {
    const [html, javascript] = await Promise.all([
      readFile(join(publicDirectory, "index.html"), "utf8"),
      readFile(join(publicDirectory, "app.js"), "utf8"),
    ]);
    expect(html).toContain('<script src="/app.js" type="module"></script>');
    expect(html).toContain("New project name");
    // Without this field an export whose source project cannot be read has no
    // way to supply the costMetric the create API requires.
    expect(html).toContain('id="costMetricInput"');
    expect(javascript).toContain("costMetric: costMetricPayload()");
    expect(html).toContain("Create project in HacknPlan");
    expect(html).toContain("This creates real data and has no automatic cleanup.");
    expect(html).toContain('id="executionDangerBadge"');
    expect(javascript).toContain('value.action === "resume-project"');
    expect(javascript).toContain("resumeProject: true");
    expect(javascript).toContain('reportedStatus === "failed" && result.resumable !== true');
    expect(javascript).toContain('state.executionTerminal !== "unknown"');
  });
});
