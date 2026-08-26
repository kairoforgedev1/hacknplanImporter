import { basename } from "node:path";
import { isIP } from "node:net";

import { ImportSafetyError } from "./errors.js";

export function normalizeExactName(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

export function assertDestinationIsNotSource(sourceProjectId: number, destinationProjectId: number): void {
  if (sourceProjectId === destinationProjectId) {
    throw new ImportSafetyError("The source project can never be used as the import destination");
  }
}

export function assertSafeAttachmentUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ImportSafetyError("Attachment download URL is invalid");
  }
  if (url.protocol !== "https:") {
    throw new ImportSafetyError("Attachment downloads require HTTPS");
  }
  if (url.username !== "" || url.password !== "") {
    throw new ImportSafetyError("Attachment download URL must not contain credentials");
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new ImportSafetyError("Attachment download URL points to a local host");
  }
  const ipVersion = isIP(hostname);
  if (ipVersion === 4 && isUnsafeIpv4(hostname)) {
    throw new ImportSafetyError("Attachment download URL points to a private or local IPv4 address");
  }
  if (ipVersion === 6 && isUnsafeIpv6(hostname)) {
    throw new ImportSafetyError("Attachment download URL points to a private or local IPv6 address");
  }
  return url;
}

export function safeAttachmentFilename(value: string): string {
  const cleaned = basename(value.replaceAll("\\", "/"))
    .replace(/[\u0000-\u001f\u007f]/gu, "_")
    .trim();
  if (cleaned === "" || cleaned === "." || cleaned === "..") return "attachment";
  return cleaned.slice(0, 255);
}

export function isPremiumFeatureError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const candidate = error as Error & { code?: unknown; status?: unknown };
  if (candidate.code === "PREMIUM_FEATURE" || candidate.status === 402) return true;
  return (
    candidate.status === 403 &&
    /premium|subscription|plan does not support|upgrade/iu.test(candidate.message)
  );
}

function isUnsafeIpv4(hostname: string): boolean {
  const parts = hostname.split(".").map(Number);
  const first = parts[0] ?? -1;
  const second = parts[1] ?? -1;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    first >= 224
  );
}

function isUnsafeIpv6(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    /^fe[89ab]/u.test(normalized)
  );
}
