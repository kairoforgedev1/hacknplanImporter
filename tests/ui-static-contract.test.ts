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
    const [html, javascript, styles] = await Promise.all([
      readFile(join(publicDirectory, "index.html"), "utf8"),
      readFile(join(publicDirectory, "app.js"), "utf8"),
      readFile(join(publicDirectory, "styles.css"), "utf8"),
    ]);
    expect(html).toContain('<script src="/app.js" type="module"></script>');
    expect(html).toContain("New project name");
    expect(html).toContain("Milestone names");
    expect(html).toContain("Board names &amp; inclusion");
    expect(html).toContain("People to add");
    expect(html).toContain("Nobody is selected by default");
    expect(html).toContain('id="restoreAssignmentsCheckbox"');
    expect(html).toContain("import every ticket unassigned");
    // The ZIP metric is displayed for review, but is not an editable planning
    // choice in the browser.
    expect(html).toContain('id="costMetricInput"');
    expect(html).toMatch(/id="costMetricInput"[\s\S]*?readonly/u);
    expect(html).toContain("Reused automatically from the ZIP export.");
    expect(javascript).toContain("automatically reused from ZIP CostMetricId");
    expect(javascript).toContain("costMetric: costMetricPayload()");
    expect(javascript).toContain("milestones: state.milestones.map(milestonePayload)");
    expect(javascript).toContain("users: state.users.map(userPayload)");
    expect(javascript).toContain("includeAssignments: state.includeAssignments");
    expect(javascript).toContain("inviteUsers: value.inviteUsers === true");
    expect(javascript).toContain('nameLabel.textContent = "Destination board name"');
    expect(styles).toContain('.board-toggle input[type="checkbox"]');
    expect(styles).not.toContain(".board-toggle input,\n.ticket-check");
    expect(html).toContain("Create project in HacknPlan");
    expect(html).toContain("This creates real data and has no automatic cleanup.");
    expect(html).toContain('id="executionDangerBadge"');
    expect(javascript).toContain('value.action === "resume-project"');
    expect(javascript).toContain("resumeProject: true");
    expect(javascript).toContain('reportedStatus === "failed" && result.resumable !== true');
    expect(javascript).toContain('state.executionTerminal !== "unknown"');
  });
});
