import { env } from "cloudflare:test";
import worker from "../src/index";
import type { Env } from "../src/types";

export const ACCEPT_V1 = "application/vnd.koreader.v1+json";
export const BASE_URL = "https://sync.example.com";

export async function clearDatabase(db: D1Database = env.DB): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM progress"),
    db.prepare("DELETE FROM users"),
  ]);
}

export async function requestWorker(
  path: string,
  init: RequestInit = {},
  envOverride?: Partial<Env>,
): Promise<Response> {
  const mergedEnv: Env = {
    DB: envOverride?.DB ?? env.DB,
    ENABLE_USER_REGISTRATION:
      envOverride && "ENABLE_USER_REGISTRATION" in envOverride
        ? envOverride.ENABLE_USER_REGISTRATION
        : env.ENABLE_USER_REGISTRATION,
  };
  const request = new Request(`${BASE_URL}${path}`, init);
  return worker.fetch(request, mergedEnv);
}

export function authHeaders(
  username?: string,
  authKey?: string,
  accept: string | null = ACCEPT_V1,
): Headers {
  const headers = new Headers();
  if (accept !== null) {
    headers.set("Accept", accept);
  }
  if (username !== undefined) {
    headers.set("x-auth-user", username);
  }
  if (authKey !== undefined) {
    headers.set("x-auth-key", authKey);
  }
  return headers;
}

export async function jsonBody<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export async function md5Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("MD5", new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export async function registerUser(
  username: string,
  passwordKey: string,
  envOverride?: Partial<Env>,
): Promise<Response> {
  return requestWorker(
    "/users/create",
    {
      method: "POST",
      headers: {
        Accept: ACCEPT_V1,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ username, password: passwordKey }),
    },
    envOverride,
  );
}

export async function putProgress(
  username: string,
  authKey: string,
  payload: Record<string, unknown>,
): Promise<Response> {
  const headers = authHeaders(username, authKey);
  headers.set("Content-Type", "application/json");
  return requestWorker("/syncs/progress", {
    method: "PUT",
    headers,
    body: JSON.stringify(payload),
  });
}

export async function getProgress(
  username: string,
  authKey: string,
  document: string,
): Promise<Response> {
  return requestWorker(`/syncs/progress/${document}`, {
    method: "GET",
    headers: authHeaders(username, authKey),
  });
}
