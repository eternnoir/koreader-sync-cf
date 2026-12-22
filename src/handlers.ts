import { hashAuthKey, verifyAuthKey } from "./crypto";
import { ApiError, ErrorCode, jsonResponse } from "./errors";
import type { Env, ProgressResponse, ProgressRow, UserRow } from "./types";
import {
  isRegistrationEnabled,
  isServableDocument,
  isValidField,
  isValidKeyField,
} from "./validation";

interface AuthenticatedUser {
  username: string;
  passwordHash: string;
  passwordSalt: string;
}

function nowUnixSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function authenticate(request: Request, env: Env): Promise<AuthenticatedUser> {
  const username = request.headers.get("x-auth-user");
  const authKey = request.headers.get("x-auth-key");
  if (!isValidKeyField(username) || !isValidField(authKey)) {
    throw new ApiError(ErrorCode.UNAUTHORIZED);
  }

  const row = await env.DB.prepare(
    "SELECT username, password_hash, password_salt FROM users WHERE username = ?",
  )
    .bind(username)
    .first<Pick<UserRow, "username" | "password_hash" | "password_salt">>();

  if (!row) {
    throw new ApiError(ErrorCode.UNAUTHORIZED);
  }

  const ok = await verifyAuthKey(authKey, row.password_hash, row.password_salt);
  if (!ok) {
    throw new ApiError(ErrorCode.UNAUTHORIZED);
  }

  return {
    username: row.username,
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt,
  };
}

export function handleHealthcheck(): Response {
  return jsonResponse({ state: "OK" }, 200);
}

export async function handleCreateUser(
  body: Record<string, unknown>,
  env: Env,
): Promise<Response> {
  if (!isRegistrationEnabled(env)) {
    throw new ApiError(ErrorCode.REGISTRATION_DISABLED);
  }
  if (!isValidKeyField(body.username) || !isValidField(body.password)) {
    throw new ApiError(ErrorCode.INVALID_FIELDS);
  }

  const { hash, salt } = await hashAuthKey(body.password);
  const now = nowUnixSeconds();

  const result = await env.DB.prepare(
    `INSERT OR IGNORE INTO users (username, password_hash, password_salt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(body.username, hash, salt, now, now)
    .run();

  if ((result.meta.changes ?? 0) === 0) {
    throw new ApiError(ErrorCode.USER_EXISTS);
  }

  return jsonResponse({ username: body.username }, 201);
}

export async function handleAuthUser(request: Request, env: Env): Promise<Response> {
  await authenticate(request, env);
  return jsonResponse({ authorized: "OK" }, 200);
}

export async function handleUpdatePassword(
  request: Request,
  body: Record<string, unknown>,
  env: Env,
): Promise<Response> {
  const auth = await authenticate(request, env);
  if (!isValidField(body.password)) {
    throw new ApiError(ErrorCode.INVALID_FIELDS);
  }

  const { hash, salt } = await hashAuthKey(body.password);
  const now = nowUnixSeconds();

  const result = await env.DB.prepare(
    `UPDATE users
     SET password_hash = ?, password_salt = ?, updated_at = ?
     WHERE username = ? AND password_hash = ? AND password_salt = ?`,
  )
    .bind(hash, salt, now, auth.username, auth.passwordHash, auth.passwordSalt)
    .run();

  if ((result.meta.changes ?? 0) !== 1) {
    throw new ApiError(ErrorCode.UNAUTHORIZED);
  }

  return jsonResponse({ updated: true }, 200);
}

export async function handleDeleteUser(request: Request, env: Env): Promise<Response> {
  const username = request.headers.get("x-auth-user");
  const currentKey = request.headers.get("x-auth-key");
  if (!isValidKeyField(username) || !isValidField(currentKey)) {
    throw new ApiError(ErrorCode.UNAUTHORIZED);
  }

  const row = await env.DB.prepare(
    "SELECT password_hash, password_salt FROM users WHERE username = ?",
  )
    .bind(username)
    .first<Pick<UserRow, "password_hash" | "password_salt">>();

  if (!row) {
    await env.DB.prepare("DELETE FROM progress WHERE username = ?").bind(username).run();
    throw new ApiError(ErrorCode.ACCOUNT_NOT_FOUND);
  }

  const ok = await verifyAuthKey(currentKey, row.password_hash, row.password_salt);
  if (!ok) {
    throw new ApiError(ErrorCode.UNAUTHORIZED);
  }

  const [, deleteUserRes] = await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM progress
       WHERE username = ?
         AND EXISTS (
           SELECT 1 FROM users WHERE username = ? AND password_hash = ? AND password_salt = ?
         )`,
    ).bind(username, username, row.password_hash, row.password_salt),
    env.DB.prepare(
      "DELETE FROM users WHERE username = ? AND password_hash = ? AND password_salt = ?",
    ).bind(username, row.password_hash, row.password_salt),
  ]);

  if ((deleteUserRes.meta.changes ?? 0) === 0) {
    const stillExists = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?")
      .bind(username)
      .first();
    if (stillExists) {
      throw new ApiError(ErrorCode.UNAUTHORIZED);
    }
    throw new ApiError(ErrorCode.ACCOUNT_NOT_FOUND);
  }

  return jsonResponse({ deleted: true }, 200);
}

export async function handleUpdateProgress(
  request: Request,
  body: Record<string, unknown>,
  env: Env,
): Promise<Response> {
  const auth = await authenticate(request, env);

  if (!isValidKeyField(body.document)) {
    throw new ApiError(ErrorCode.DOCUMENT_MISSING);
  }
  if (!isServableDocument(body.document)) {
    throw new ApiError(ErrorCode.DOCUMENT_NOT_SERVABLE);
  }

  if (
    typeof body.progress !== "string" ||
    typeof body.percentage !== "number" ||
    !Number.isFinite(body.percentage) ||
    typeof body.device !== "string"
  ) {
    throw new ApiError(ErrorCode.INVALID_FIELDS);
  }

  let deviceId: string | null = null;
  if (body.device_id !== undefined && body.device_id !== null) {
    if (typeof body.device_id !== "string") {
      throw new ApiError(ErrorCode.INVALID_FIELDS);
    }
    deviceId = body.device_id.length > 0 ? body.device_id : null;
  }

  const timestamp = nowUnixSeconds();

  const result = await env.DB.prepare(
    `INSERT INTO progress (username, document, progress, percentage, device, device_id, timestamp)
     SELECT ?, ?, ?, ?, ?, ?, ?
     WHERE EXISTS (
       SELECT 1 FROM users WHERE username = ? AND password_hash = ? AND password_salt = ?
     )
     ON CONFLICT(username, document) DO UPDATE SET
       progress = excluded.progress,
       percentage = excluded.percentage,
       device = excluded.device,
       device_id = excluded.device_id,
       timestamp = excluded.timestamp`,
  )
    .bind(
      auth.username,
      body.document,
      body.progress,
      body.percentage,
      body.device,
      deviceId,
      timestamp,
      auth.username,
      auth.passwordHash,
      auth.passwordSalt,
    )
    .run();

  if ((result.meta.changes ?? 0) === 0) {
    throw new ApiError(ErrorCode.UNAUTHORIZED);
  }

  return jsonResponse({ document: body.document, timestamp }, 200);
}

export async function handleGetProgress(
  request: Request,
  rawDocument: string,
  env: Env,
): Promise<Response> {
  const auth = await authenticate(request, env);

  const doc = safeDecodeURIComponent(rawDocument);
  if (!isValidKeyField(doc)) {
    throw new ApiError(ErrorCode.DOCUMENT_MISSING);
  }
  if (!isServableDocument(doc)) {
    throw new ApiError(ErrorCode.DOCUMENT_NOT_SERVABLE);
  }

  const row = await env.DB.prepare(
    `SELECT document, progress, percentage, device, device_id, timestamp
     FROM progress
     WHERE username = ? AND document = ?`,
  )
    .bind(auth.username, doc)
    .first<Omit<ProgressRow, "username">>();

  if (!row) {
    return jsonResponse({}, 200);
  }

  const payload: ProgressResponse = {
    document: row.document,
    percentage: Number(row.percentage),
    progress: row.progress,
    device: row.device,
    timestamp: Math.trunc(Number(row.timestamp)),
  };

  if (typeof row.device_id === "string" && row.device_id.length > 0) {
    payload.device_id = row.device_id;
  }

  return jsonResponse(payload, 200);
}
