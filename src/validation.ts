import { ApiError, ErrorCode } from "./errors";
import type { Env } from "./types";

const ACCEPT_HEADER_RE = /^application\/vnd\.koreader\.v(\d+)(.*)\+json$/;
const SERVABLE_DOCUMENT_RE = /^[A-Za-z0-9_]+$/;

export function validateAcceptHeader(accept: string | null): void {
  if (accept === null || accept === "") {
    throw new ApiError(ErrorCode.ACCEPT_HEADER_MISSING);
  }
  const match = ACCEPT_HEADER_RE.exec(accept);
  if (!match) {
    throw new ApiError(ErrorCode.ACCEPT_HEADER_INVALID);
  }
  if (Number(match[1]) !== 1) {
    throw new ApiError(ErrorCode.ACCEPT_VERSION_UNSUPPORTED);
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (raw.length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new ApiError(ErrorCode.JSON_PARSE_ERROR);
    }
    throw err;
  }
  if (!isPlainObject(parsed)) {
    throw new ApiError(ErrorCode.BODY_NOT_OBJECT);
  }
  return parsed;
}

export function isValidField(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function isValidKeyField(value: unknown): value is string {
  return isValidField(value) && !value.includes(":");
}

export function isServableDocument(doc: string): boolean {
  return SERVABLE_DOCUMENT_RE.test(doc);
}

export function isRegistrationEnabled(env: Env): boolean {
  return env.ENABLE_USER_REGISTRATION === "true" || env.ENABLE_USER_REGISTRATION === "1";
}
