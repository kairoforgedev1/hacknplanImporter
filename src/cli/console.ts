import { inspect } from "node:util";

const SECRET_FIELD = /authorization|api[-_]?key|token|secret/i;

export interface ProgressSink {
  info(message: string): void;
  success(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug(message: string, details?: unknown): void;
  progress(section: string, current: number, total: number, message: string): void;
}

/** A programmatic mirror whose strings/details have already been redacted. */
export type ConsoleProgressEvent =
  | { readonly level: "banner"; readonly message: string }
  | {
      readonly level: "info" | "success" | "warn" | "error";
      readonly message: string;
    }
  | { readonly level: "debug"; readonly message: string; readonly details?: unknown }
  | {
      readonly level: "progress";
      readonly section: string;
      readonly current: number;
      readonly total: number;
      readonly message: string;
    };

function redact(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") {
    return secrets.reduce(
      (text, secret) =>
        secret.length > 0 ? text.replaceAll(secret, "[REDACTED]") : text,
      value,
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, secrets));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SECRET_FIELD.test(key) ? "[REDACTED]" : redact(item, secrets),
      ]),
    );
  }
  return value;
}

export class ConsoleProgress implements ProgressSink {
  readonly #verbose: boolean;
  readonly #secrets: readonly string[];
  readonly #onEvent: ((event: ConsoleProgressEvent) => void) | undefined;

  constructor(
    options: {
      verbose?: boolean;
      secrets?: readonly string[];
      onEvent?: (event: ConsoleProgressEvent) => void;
    } = {},
  ) {
    this.#verbose = options.verbose ?? false;
    this.#secrets = options.secrets ?? [];
    this.#onEvent = options.onEvent;
  }

  banner(execute: boolean): void {
    const line = execute
      ? "EXECUTE MODE — REAL HACKNPLAN DATA WILL BE CREATED"
      : "DRY RUN — NO HACKNPLAN DATA WILL BE MODIFIED";
    console.log(`\n${"=".repeat(line.length)}\n${line}\n${"=".repeat(line.length)}\n`);
    this.#emit({ level: "banner", message: line });
  }

  info(message: string): void {
    const safe = this.#safe(message);
    console.log(safe);
    this.#emit({ level: "info", message: safe });
  }

  success(message: string): void {
    const safe = this.#safe(message);
    console.log(`✓ ${safe}`);
    this.#emit({ level: "success", message: safe });
  }

  warn(message: string): void {
    const safe = this.#safe(message);
    console.warn(`⚠ ${safe}`);
    this.#emit({ level: "warn", message: safe });
  }

  error(message: string): void {
    const safe = this.#safe(message);
    console.error(`✗ ${safe}`);
    this.#emit({ level: "error", message: safe });
  }

  debug(message: string, details?: unknown): void {
    if (!this.#verbose) return;
    const safeMessage = this.#safe(message);
    if (details === undefined) {
      console.debug(`debug: ${safeMessage}`);
      this.#emit({ level: "debug", message: safeMessage });
      return;
    }
    const safeDetails = redact(details, this.#secrets);
    console.debug(
      `debug: ${safeMessage} ${inspect(safeDetails, {
        depth: 5,
        breakLength: 120,
      })}`,
    );
    this.#emit({ level: "debug", message: safeMessage, details: safeDetails });
  }

  progress(section: string, current: number, total: number, message: string): void {
    const safeSection = this.#safe(section);
    const safeMessage = this.#safe(message);
    console.log(`${safeSection} [${current}/${total}] ${safeMessage}`);
    this.#emit({
      level: "progress",
      section: safeSection,
      current,
      total,
      message: safeMessage,
    });
  }

  #safe(message: string): string {
    return redact(message, this.#secrets) as string;
  }

  #emit(event: ConsoleProgressEvent): void {
    try {
      this.#onEvent?.(event);
    } catch {
      // Observability must never interrupt an import.
    }
  }
}
