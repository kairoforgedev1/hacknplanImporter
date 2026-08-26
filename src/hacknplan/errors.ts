export type HacknPlanErrorCode =
  | "authentication"
  | "authorization"
  | "not_found"
  | "conflict"
  | "rate_limit"
  | "http"
  | "network"
  | "timeout"
  | "cancelled"
  | "invalid_response"
  | "configuration"
  | "unsafe_download";

export interface HacknPlanErrorOptions {
  code: HacknPlanErrorCode;
  status?: number;
  retryable?: boolean;
  responseBody?: string;
  cause?: unknown;
}

export class HacknPlanError extends Error {
  readonly code: HacknPlanErrorCode;
  readonly status: number | undefined;
  readonly retryable: boolean;
  readonly responseBody: string | undefined;

  constructor(message: string, options: HacknPlanErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "HacknPlanError";
    this.code = options.code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.responseBody = options.responseBody;
  }
}

export class HacknPlanConfigurationError extends HacknPlanError {
  constructor(message: string) {
    super(message, { code: "configuration" });
    this.name = "HacknPlanConfigurationError";
  }
}

export class HacknPlanInvalidResponseError extends HacknPlanError {
  constructor(message: string, cause?: unknown) {
    super(message, { code: "invalid_response", ...(cause === undefined ? {} : { cause }) });
    this.name = "HacknPlanInvalidResponseError";
  }
}

export class HacknPlanUnsafeDownloadError extends HacknPlanError {
  constructor(message: string) {
    super(message, { code: "unsafe_download" });
    this.name = "HacknPlanUnsafeDownloadError";
  }
}

export function redactString(value: string, secrets: readonly string[]): string {
  let redacted = value;
  for (const secret of secrets) {
    if (secret.length > 0) {
      redacted = redacted.split(secret).join("[REDACTED]");
    }
  }
  redacted = redacted.replace(/\bApiKey\s+[^\s"',}\]]+/giu, "ApiKey [REDACTED]");
  redacted = redacted.replace(
    /(authorization\s*[:=]\s*)([^\s,;}]+)/giu,
    "$1[REDACTED]",
  );
  return redacted;
}

export function redactValue(value: unknown, secrets: readonly string[]): unknown {
  return redactValueInternal(value, secrets, new WeakSet<object>());
}

function redactValueInternal(
  value: unknown,
  secrets: readonly string[],
  seen: WeakSet<object>,
): unknown {
  if (typeof value === "string") {
    return redactString(value, secrets);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message, secrets),
    };
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactValueInternal(entry, secrets, seen));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (/authorization|api[-_]?key|token|secret/iu.test(key)) {
      output[key] = "[REDACTED]";
    } else {
      output[key] = redactValueInternal(entry, secrets, seen);
    }
  }
  return output;
}

/** Removes credentials, query parameters, and fragments from diagnostic URLs. */
export function safeDiagnosticUrl(value: string | URL): string {
  try {
    const url = value instanceof URL ? new URL(value.href) : new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return "[invalid URL]";
  }
}
