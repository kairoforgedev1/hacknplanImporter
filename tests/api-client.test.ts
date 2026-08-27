import { describe, expect, it, vi } from "vitest";

import {
  HacknPlanClient,
  HacknPlanConfigurationError,
  HacknPlanError,
  HacknPlanInvalidResponseError,
  HacknPlanUnsafeDownloadError,
  RequestScheduler,
  type FetchLike,
  type HacknPlanClock,
  type HacknPlanLogger,
} from "../src/hacknplan/index.js";

const API_KEY = "unit-test-super-secret-key";

class FakeClock implements HacknPlanClock {
  currentTime = 0;
  readonly sleeps: number[] = [];
  fireTimers = false;
  private nextTimerId = 1;
  private readonly timers = new Map<number, () => void>();

  now(): number {
    return this.currentTime;
  }

  async sleep(delayMs: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) {
      throw new DOMException("aborted", "AbortError");
    }
    if (delayMs > 0) {
      this.sleeps.push(delayMs);
      this.currentTime += delayMs;
    }
  }

  setTimeout(callback: () => void, _delayMs: number): unknown {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
    this.timers.set(id, callback);
    if (this.fireTimers) {
      queueMicrotask(() => {
        const active = this.timers.get(id);
        if (active !== undefined) {
          active();
        }
      });
    }
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
}

function jsonResponse(value: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function emptyResponse(status: number, headers?: HeadersInit): Response {
  return new Response(null, { status, ...(headers === undefined ? {} : { headers }) });
}

function userFixture(id = 7): Record<string, unknown> {
  return {
    id,
    username: `user-${id}`,
    email: `user-${id}@example.invalid`,
    name: `User ${id}`,
    creationDate: "2026-01-01T00:00:00Z",
  };
}

function workItemFixture(id: number): Record<string, unknown> {
  return {
    projectId: 10,
    workItemId: id,
    isStory: false,
    title: `Item ${id}`,
    estimatedCost: 0,
    creationDate: "2026-01-01T00:00:00Z",
  };
}

function boardFixture(id = 20): Record<string, unknown> {
  return {
    projectId: 10,
    boardId: id,
    name: `Board ${id}`,
    creationDate: "2026-01-01T00:00:00Z",
    isDefault: true,
  };
}

function projectUserFixture(id: number): Record<string, unknown> {
  return {
    projectId: 10,
    user: userFixture(id),
    isAdmin: false,
    isGuest: false,
    isActive: true,
    creationDate: "2026-01-01T00:00:00Z",
    permissions: {},
  };
}

function fileFixture(id: number, url = "https://api.test/files/data.bin"): Record<string, unknown> {
  return {
    projectId: 10,
    fileId: id,
    name: `file-${id}.bin`,
    url,
    size: 3,
    isImage: false,
    creationDate: "2026-01-01T00:00:00Z",
  };
}

function attachmentFixture(id: number, isCardPicture = false): Record<string, unknown> {
  return {
    projectId: 10,
    workItemId: 20,
    attachmentId: id,
    file: fileFixture(id),
    isCardPicture,
    creationDate: "2026-01-01T00:00:00Z",
  };
}

function createClient(
  fetch: FetchLike,
  overrides: Partial<ConstructorParameters<typeof HacknPlanClient>[0]> = {},
): { client: HacknPlanClient; clock: FakeClock } {
  const clock = overrides.clock instanceof FakeClock ? overrides.clock : new FakeClock();
  const client = new HacknPlanClient({
    apiKey: API_KEY,
    baseUrl: "https://api.test",
    fetch,
    clock,
    maxRetries: 0,
    random: () => 0,
    ...overrides,
  });
  return { client, clock };
}

describe("HacknPlanClient transport", () => {
  it("uses ApiKey authentication without exposing it to the logger", async () => {
    const logger: HacknPlanLogger = { debug: vi.fn() };
    const fetch = vi.fn<FetchLike>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(`ApiKey ${API_KEY}`);
      return jsonResponse(userFixture());
    });
    const { client } = createClient(fetch, { logger });

    await expect(client.getCurrentUser()).resolves.toMatchObject({ id: 7 });
    expect(JSON.stringify(logger)).not.toContain(API_KEY);
  });

  it.each([
    [401, "authentication", "valid"],
    [403, "authorization", "scopes"],
    [404, "not_found", "HTTP 404"],
    [409, "conflict", "HTTP 409"],
  ] as const)("does not retry permanent HTTP %i errors", async (status, code, message) => {
    const fetch = vi.fn<FetchLike>(async () => jsonResponse({ error: "failure" }, status));
    const { client } = createClient(fetch, { maxRetries: 4 });

    const error = await client.getCurrentUser().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HacknPlanError);
    expect((error as HacknPlanError).code).toBe(code);
    expect((error as Error).message).toContain(message);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("honors Retry-After on 429 and retries", async () => {
    const clock = new FakeClock();
    const responses = [
      jsonResponse({ error: "slow down" }, 429, { "retry-after": "1" }),
      jsonResponse(userFixture()),
    ];
    const fetch = vi.fn<FetchLike>(async () => responses.shift() as Response);
    const { client } = createClient(fetch, { clock, maxRetries: 1 });

    await expect(client.getCurrentUser()).resolves.toMatchObject({ id: 7 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(clock.sleeps).toContain(1_000);
  });

  it("retries temporary 5xx responses with exponential jittered backoff", async () => {
    const clock = new FakeClock();
    const responses = [emptyResponse(500), jsonResponse(userFixture())];
    const fetch = vi.fn<FetchLike>(async () => responses.shift() as Response);
    const { client } = createClient(fetch, {
      clock,
      maxRetries: 1,
      retryBaseDelayMs: 500,
      random: () => 0,
    });

    await expect(client.getCurrentUser()).resolves.toMatchObject({ id: 7 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(clock.sleeps).toContain(250);
  });

  it("retries network failures", async () => {
    const outcomes: Array<Error | Response> = [
      new TypeError("socket reset"),
      jsonResponse(userFixture()),
    ];
    const fetch = vi.fn<FetchLike>(async () => {
      const outcome = outcomes.shift();
      if (outcome instanceof Error) {
        throw outcome;
      }
      return outcome as Response;
    });
    const { client } = createClient(fetch, { maxRetries: 1 });

    await expect(client.getCurrentUser()).resolves.toMatchObject({ id: 7 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("names the underlying reason behind an opaque 'fetch failed'", async () => {
    const fetch = vi.fn<FetchLike>(async () => {
      const cause = Object.assign(new Error("getaddrinfo ENOTFOUND api.test"), {
        code: "ENOTFOUND",
      });
      throw Object.assign(new TypeError("fetch failed"), { cause });
    });
    const { client } = createClient(fetch);

    const error = await client.getCurrentUser().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HacknPlanError);
    expect((error as HacknPlanError).code).toBe("network");
    expect((error as Error).message).toContain("fetch failed");
    expect((error as Error).message).toContain("ENOTFOUND");
    expect((error as Error).message).toContain("getaddrinfo ENOTFOUND api.test");
  });

  it("keeps the API key out of an enriched transport failure", async () => {
    const fetch = vi.fn<FetchLike>(async () => {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: new Error(`upstream rejected ApiKey ${API_KEY}`),
      });
    });
    const { client } = createClient(fetch);

    const error = await client.getCurrentUser().catch((caught: unknown) => caught);
    expect((error as Error).message).not.toContain(API_KEY);
    expect((error as Error).message).toContain("[REDACTED]");
  });

  it("aborts and classifies timed-out requests", async () => {
    const clock = new FakeClock();
    clock.fireTimers = true;
    const fetch = vi.fn<FetchLike>(async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      }),
    );
    const { client } = createClient(fetch, { clock, timeoutMs: 25, maxRetries: 0 });

    const error = await client.getCurrentUser().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HacknPlanError);
    expect((error as HacknPlanError).code).toBe("timeout");
    expect((error as Error).message).toContain("25 ms");
  });

  it("redacts API keys from errors, causes, response bodies, and logs", async () => {
    const errors: unknown[] = [];
    const logger: HacknPlanLogger = {
      error: (message, context) => errors.push({ message, context }),
    };
    const fetch = vi.fn<FetchLike>(async () => {
      throw new Error(`network leaked Authorization: ApiKey ${API_KEY}`);
    });
    const { client } = createClient(fetch, { logger });

    const error = await client.getCurrentUser().catch((caught: unknown) => caught) as HacknPlanError;
    const serialized = JSON.stringify({
      message: error.message,
      cause: error.cause instanceof Error ? error.cause.message : error.cause,
      logs: errors,
    });
    expect(serialized).not.toContain(API_KEY);
    expect(serialized).toContain("[REDACTED]");
  });

  it("redacts credentials echoed by an HTTP error response", async () => {
    const fetch = vi.fn<FetchLike>(async () =>
      jsonResponse({ error: `Authorization: ApiKey ${API_KEY}` }, 401),
    );
    const { client } = createClient(fetch);

    const error = await client.getCurrentUser().catch((caught: unknown) => caught) as HacknPlanError;
    expect(error.message).not.toContain(API_KEY);
    expect(error.responseBody).not.toContain(API_KEY);
    expect(error.message).toContain("[REDACTED]");
  });

  it("models empty HTTP 200 invitations separately from HTTP 201 members", async () => {
    const responses = [emptyResponse(200), jsonResponse(projectUserFixture(8), 201)];
    const fetch = vi.fn<FetchLike>(async () => responses.shift() as Response);
    const { client } = createClient(fetch);

    await expect(
      client.addProjectUser(10, {
        email: "pending@example.invalid",
        isAdmin: false,
        isGuest: false,
      }),
    ).resolves.toEqual({ kind: "invitation-sent" });
    await expect(
      client.addProjectUser(10, {
        email: "user-8@example.invalid",
        isAdmin: false,
        isGuest: false,
      }),
    ).resolves.toMatchObject({
      kind: "user-added",
      user: { user: { id: 8, email: "user-8@example.invalid" } },
    });
  });

  it("re-reads a complete board after an incomplete PATCH response", async () => {
    const fetch = vi.fn<FetchLike>(async (_input, init) => {
      if (init?.method === "PATCH") {
        return jsonResponse({ name: "Moderator Madness" });
      }
      return jsonResponse({ ...boardFixture(), name: "Moderator Madness" });
    });
    const { client } = createClient(fetch);

    await expect(
      client.patchBoard(10, 20, { name: "Moderator Madness" }),
    ).resolves.toMatchObject({
      projectId: 10,
      boardId: 20,
      name: "Moderator Madness",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual([
      "PATCH",
      "GET",
    ]);
  });

  it("keeps board list responses strict", async () => {
    const mutationResponse = boardFixture();
    delete mutationResponse["projectId"];
    const fetch = vi.fn<FetchLike>(async () => jsonResponse([mutationResponse]));
    const { client } = createClient(fetch);

    await expect(client.listBoards(10)).rejects.toThrow(
      "board.projectId must be an integer",
    );
  });

  it.each([200, 201])(
    "accepts HTTP %s when creating a work item with a compact creator",
    async (status) => {
      const response = {
        ...workItemFixture(20),
        user: { id: 7, username: "user-7", name: "User 7" },
      };
      const fetch = vi.fn<FetchLike>(async () => jsonResponse(response, status));
      const { client } = createClient(fetch);

      await expect(
        client.createWorkItem(10, {
          title: "Task",
          isStory: false,
          estimatedCost: 0,
          importanceLevelId: 3,
        }),
      ).resolves.toMatchObject({
        projectId: 10,
        workItemId: 20,
        user: { id: 7, username: "user-7", name: "User 7" },
      });
    },
  );

  it("rejects an authoritative board read tied to a different project", async () => {
    const fetch = vi.fn<FetchLike>(async (_input, init) =>
      init?.method === "PATCH"
        ? jsonResponse({ boardId: 20 })
        : jsonResponse({ ...boardFixture(), projectId: 11 }),
    );
    const { client } = createClient(fetch);

    await expect(
      client.patchBoard(10, 20, { name: "Moderator Madness" }),
    ).rejects.toThrow("board.projectId does not match the requested project");
  });

  it("rejects an authoritative board read tied to a different board", async () => {
    const fetch = vi.fn<FetchLike>(async (_input, init) =>
      init?.method === "PUT"
        ? jsonResponse({ boardId: 20 })
        : jsonResponse({ ...boardFixture(), boardId: 21 }),
    );
    const { client } = createClient(fetch);

    await expect(
      client.updateBoard(10, 20, {
        name: "Moderator Madness",
        milestoneId: 30,
      }),
    ).rejects.toThrow("board.boardId does not match the requested board");
  });

  it("validates nested work-item representations used by importer mappings", async () => {
    const nested = {
      ...workItemFixture(20),
      parentStoryId: 19,
      description: "Description",
      loggedCost: 3,
      startDate: "2026-01-01T00:00:00Z",
      dueDate: null,
      category: {
        projectId: 10,
        categoryId: 30,
        name: "Programming",
        creationDate: "2026-01-01T00:00:00Z",
      },
      stage: {
        projectId: 10,
        stageId: 31,
        name: "In progress",
        status: "2",
        isUnblocker: false,
        creationDate: "2026-01-01T00:00:00Z",
      },
      board: {
        projectId: 10,
        boardId: 32,
        name: "Main",
        creationDate: "2026-01-01T00:00:00Z",
      },
      importanceLevel: {
        projectId: 10,
        importanceLevelId: 33,
        name: "High",
        creationDate: "2026-01-01T00:00:00Z",
      },
      assignedUsers: [
        {
          ...projectUserFixture(8),
          user: { id: 8, username: "user-8", name: "User 8" },
        },
      ],
    };
    const fetch = vi.fn<FetchLike>(async () =>
      jsonResponse({ totalCount: 1, offset: 0, limit: 100, items: [nested] }),
    );
    const { client } = createClient(fetch);

    await expect(client.listAllWorkItems(10)).resolves.toMatchObject([
      {
        workItemId: 20,
        parentStoryId: 19,
        loggedCost: 3,
        board: { boardId: 32 },
        category: { categoryId: 30 },
        stage: { stageId: 31 },
        importanceLevel: { importanceLevelId: 33 },
        assignedUsers: [{ user: { id: 8 } }],
      },
    ]);
  });

  it("keeps full project-user responses strict", async () => {
    const projectUser = projectUserFixture(8);
    projectUser["user"] = { id: 8, username: "user-8", name: "User 8" };
    const fetch = vi.fn<FetchLike>(async () => jsonResponse([projectUser]));
    const { client } = createClient(fetch);

    await expect(client.listProjectUsers(10)).rejects.toThrow(
      "user.email must be a string",
    );
  });

  it("accepts negative IDs used by HacknPlan built-in categories", async () => {
    const fetch = vi.fn<FetchLike>(async () =>
      jsonResponse([
        {
          projectId: 10,
          categoryId: -1,
          name: "User story",
          creationDate: "2026-01-01T00:00:00Z",
        },
      ]),
    );
    const { client } = createClient(fetch);

    await expect(client.listProjectCategories(10)).resolves.toEqual([
      expect.objectContaining({ categoryId: -1, name: "User story" }),
    ]);
  });

  it("classifies malformed nested work-item data as an invalid API response", async () => {
    const fetch = vi.fn<FetchLike>(async () =>
      jsonResponse({
        totalCount: 1,
        offset: 0,
        limit: 100,
        items: [{ ...workItemFixture(20), assignedUsers: { user: userFixture(8) } }],
      }),
    );
    const { client } = createClient(fetch);

    await expect(client.listAllWorkItems(10)).rejects.toBeInstanceOf(
      HacknPlanInvalidResponseError,
    );
  });

  it("sends assignment, tag, dependency, and subtask bodies as JSON primitives", async () => {
    const subtask = {
      projectId: 10,
      workItemId: 20,
      subTaskId: 1,
      title: "Check it",
      isCompleted: false,
      index: 0,
      creationDate: "2026-01-01T00:00:00Z",
    };
    const responses = [
      emptyResponse(200),
      emptyResponse(201),
      emptyResponse(201),
      jsonResponse([subtask]),
    ];
    const bodies: Array<BodyInit | null | undefined> = [];
    const fetch = vi.fn<FetchLike>(async (_input, init) => {
      bodies.push(init?.body);
      return responses.shift() as Response;
    });
    const { client } = createClient(fetch);

    await client.assignWorkItemUser(10, 20, 30);
    await client.assignWorkItemTag(10, 20, 40);
    await client.createWorkItemDependency(10, 20, 50);
    await client.createWorkItemSubTask(10, 20, "Check it");

    expect(bodies).toEqual(["30", "40", "50", '"Check it"']);
  });

  it("requires the live-Swagger multipart ambiguity to be configured explicitly", async () => {
    const fetch = vi.fn<FetchLike>();
    const { client } = createClient(fetch);

    await expect(
      client.uploadWorkItemAttachment(10, 20, new Blob(["abc"]), "data.bin"),
    ).rejects.toBeInstanceOf(HacknPlanConfigurationError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uploads multipart without setting a manual Content-Type boundary", async () => {
    const fetch = vi.fn<FetchLike>(async (_input, init) => {
      expect(init?.body).toBeInstanceOf(FormData);
      expect((init?.body as FormData).get("file")).toBeInstanceOf(Blob);
      expect(new Headers(init?.headers).has("content-type")).toBe(false);
      return jsonResponse(attachmentFixture(9), 201);
    });
    const { client } = createClient(fetch, { multipartPartName: "file" });

    await expect(
      client.uploadWorkItemAttachment(10, 20, new Blob(["abc"]), "data.bin"),
    ).resolves.toMatchObject({ attachmentId: 9 });
  });

  it("never forwards authorization to allowlisted attachment URLs", async () => {
    const fetch = vi.fn<FetchLike>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.has("authorization")).toBe(false);
      expect(headers.get("accept")).toBe("*/*");
      expect(init?.redirect).toBe("manual");
      return new Response("abc", {
        status: 200,
        headers: { "content-length": "3", "content-type": "application/octet-stream" },
      });
    });
    const { client } = createClient(fetch);

    await expect(
      client.downloadAttachmentFile({
        name: "data.bin",
        size: 3,
        url: "https://api.test/files/data.bin?signature=sensitive",
      }),
    ).resolves.toMatchObject({ fileName: "data.bin", size: 3, sourceOrigin: "https://api.test" });
  });

  it("rejects attachment URLs outside the exact host allowlist before fetch", async () => {
    const fetch = vi.fn<FetchLike>();
    const { client } = createClient(fetch);

    await expect(
      client.downloadAttachmentFile({
        name: "data.bin",
        size: 3,
        url: "https://attacker.invalid/data.bin",
      }),
    ).rejects.toBeInstanceOf(HacknPlanUnsafeDownloadError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops reading an attachment stream as soon as the byte limit is exceeded", async () => {
    const fetch = vi.fn<FetchLike>(async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2]));
            controller.enqueue(new Uint8Array([3, 4]));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "application/octet-stream" } },
      ),
    );
    const { client } = createClient(fetch);

    await expect(
      client.downloadAttachmentFile(
        { name: "data.bin", size: 3, url: "https://api.test/files/data.bin" },
        { maxBytes: 3 },
      ),
    ).rejects.toBeInstanceOf(HacknPlanUnsafeDownloadError);
  });

  it("reads before and verifies after the card-picture toggle", async () => {
    const responses = [
      jsonResponse(attachmentFixture(9, false)),
      emptyResponse(200),
      jsonResponse(attachmentFixture(9, true)),
    ];
    const methods: string[] = [];
    const fetch = vi.fn<FetchLike>(async (_input, init) => {
      methods.push(init?.method ?? "GET");
      return responses.shift() as Response;
    });
    const { client } = createClient(fetch);

    await expect(client.ensureWorkItemAttachmentIsCardPicture(10, 20, 9)).resolves.toMatchObject({
      isCardPicture: true,
    });
    expect(methods).toEqual(["GET", "PUT", "GET"]);
  });

  it("has no destructive method surface", () => {
    const methodNames = Object.getOwnPropertyNames(HacknPlanClient.prototype).map((name) =>
      name.toLowerCase(),
    );
    expect(methodNames.some((name) => /delete|remove|unassign|clear/.test(name))).toBe(false);
  });
});

describe("HacknPlan pagination", () => {
  it("follows paged work-item results until totalCount is reached", async () => {
    const requestedOffsets: string[] = [];
    const fetch = vi.fn<FetchLike>(async (input) => {
      const url = new URL(String(input));
      requestedOffsets.push(url.searchParams.get("offset") ?? "missing");
      if (url.searchParams.get("offset") === "0") {
        return jsonResponse({
          totalCount: 3,
          offset: 0,
          limit: 2,
          items: [workItemFixture(1), workItemFixture(2)],
        });
      }
      return jsonResponse({
        totalCount: 3,
        offset: 2,
        limit: 2,
        items: [workItemFixture(3)],
      });
    });
    const { client } = createClient(fetch);

    const items = await client.listAllWorkItems(10, {}, { pageSize: 2 });
    expect(items.map((item) => item.workItemId)).toEqual([1, 2, 3]);
    expect(requestedOffsets).toEqual(["0", "2"]);
  });

  it("follows paged attachment results", async () => {
    const fetch = vi.fn<FetchLike>(async (input) => {
      const offset = new URL(String(input)).searchParams.get("offset");
      return offset === "0"
        ? jsonResponse({
            totalCount: 2,
            offset: 0,
            limit: 1,
            items: [attachmentFixture(1)],
          })
        : jsonResponse({
            totalCount: 2,
            offset: 1,
            limit: 1,
            items: [attachmentFixture(2)],
          });
    });
    const { client } = createClient(fetch);

    const attachments = await client.listAllWorkItemAttachments(10, 20, { pageSize: 1 });
    expect(attachments.map((item) => item.attachmentId)).toEqual([1, 2]);
  });

  it("paginates raw-array project-file responses until a short page", async () => {
    const fetch = vi.fn<FetchLike>(async (input) => {
      const offset = new URL(String(input)).searchParams.get("offset");
      return offset === "0"
        ? jsonResponse([fileFixture(1), fileFixture(2)])
        : jsonResponse([fileFixture(3)]);
    });
    const { client } = createClient(fetch);

    const files = await client.listAllProjectFiles(10, { pageSize: 2 });
    expect(files.map((file) => file.fileId)).toEqual([1, 2, 3]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects a paged response that stops before its advertised total", async () => {
    const fetch = vi.fn<FetchLike>(async () =>
      jsonResponse({ totalCount: 2, offset: 0, limit: 100, items: [] }),
    );
    const { client } = createClient(fetch);

    await expect(client.listAllWorkItems(10)).rejects.toBeInstanceOf(
      HacknPlanInvalidResponseError,
    );
  });
});

describe("RequestScheduler", () => {
  it("refuses configuration at the documented five-request ceiling", () => {
    expect(() => new RequestScheduler({ requestsPerSecond: 5 })).toThrow(/no greater than 4/iu);
  });

  it("spaces starts at no more than four requests per second", async () => {
    const clock = new FakeClock();
    const scheduler = new RequestScheduler({ requestsPerSecond: 4, maxConcurrency: 1, clock });
    const starts: number[] = [];

    await Promise.all(
      Array.from({ length: 5 }, () =>
        scheduler.schedule(async () => {
          starts.push(clock.now());
        }),
      ),
    );

    expect(starts).toEqual([0, 250, 500, 750, 1_000]);
  });
});
