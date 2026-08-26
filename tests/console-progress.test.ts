import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ConsoleProgress,
  type ConsoleProgressEvent,
} from "../src/cli/console.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("programmatic CLI progress", () => {
  it("emits only redacted messages and omits debug secret fields", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const events: ConsoleProgressEvent[] = [];
    const progress = new ConsoleProgress({
      verbose: true,
      secrets: ["top-secret"],
      onEvent: (event) => events.push(event),
    });

    progress.info("using top-secret");
    progress.progress("top-secret phase", 1, 2, "created with top-secret");
    progress.debug("response top-secret", {
      authorization: "top-secret",
      nested: { apiKey: "top-secret" },
    });

    expect(JSON.stringify(events)).not.toContain("top-secret");
    expect(events).toContainEqual({ level: "info", message: "using [REDACTED]" });
    expect(events).toContainEqual(
      expect.objectContaining({
        level: "progress",
        section: "[REDACTED] phase",
        message: "created with [REDACTED]",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        level: "debug",
        message: "response [REDACTED]",
        details: expect.objectContaining({ authorization: "[REDACTED]" }),
      }),
    );
  });

  it("never lets an observer failure interrupt importer progress", () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const progress = new ConsoleProgress({
      onEvent: () => {
        throw new Error("observer failed");
      },
    });

    expect(() => progress.info("still importing")).not.toThrow();
  });
});
