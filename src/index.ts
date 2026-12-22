import { ApiError, ErrorCode, errorResponse, jsonResponse } from "./errors";
import {
  handleAuthUser,
  handleCreateUser,
  handleDeleteUser,
  handleGetProgress,
  handleHealthcheck,
  handleUpdatePassword,
  handleUpdateProgress,
} from "./handlers";
import type { Env } from "./types";
import { parseJsonBody, validateAcceptHeader } from "./validation";

const HEALTHCHECK_RE = /^\/healthcheck\/{0,3}$/;
const USERS_CREATE_RE = /^\/users\/create\/{0,3}$/;
const USERS_AUTH_RE = /^\/users\/auth\/{0,3}$/;
const USERS_PASSWORD_RE = /^\/users\/password\/{0,3}$/;
const USERS_ME_RE = /^\/users\/me\/{0,3}$/;
const SYNCS_PROGRESS_RE = /^\/syncs\/progress\/{0,3}$/;
const SYNCS_PROGRESS_DOC_RE = /^\/syncs\/progress\/([^/]+)\/{0,3}$/;

export async function fetch(request: Request, env: Env): Promise<Response> {
  try {
    validateAcceptHeader(request.headers.get("accept"));

    const { pathname } = new URL(request.url);
    const { method } = request;

    if (method === "GET" && HEALTHCHECK_RE.test(pathname)) {
      return handleHealthcheck();
    }

    if (method === "POST" && USERS_CREATE_RE.test(pathname)) {
      const body = await parseJsonBody(request);
      return await handleCreateUser(body, env);
    }

    if (method === "GET" && USERS_AUTH_RE.test(pathname)) {
      return await handleAuthUser(request, env);
    }

    if (method === "PUT" && USERS_PASSWORD_RE.test(pathname)) {
      const body = await parseJsonBody(request);
      return await handleUpdatePassword(request, body, env);
    }

    if (method === "DELETE" && USERS_ME_RE.test(pathname)) {
      return await handleDeleteUser(request, env);
    }

    if (method === "PUT" && SYNCS_PROGRESS_RE.test(pathname)) {
      const body = await parseJsonBody(request);
      return await handleUpdateProgress(request, body, env);
    }

    if (method === "GET") {
      const docMatch = SYNCS_PROGRESS_DOC_RE.exec(pathname);
      if (docMatch) {
        return await handleGetProgress(request, docMatch[1], env);
      }
    }

    return jsonResponse({ message: "Not Found" }, 404);
  } catch (err) {
    if (err instanceof ApiError) {
      return errorResponse(err.code);
    }
    return errorResponse(ErrorCode.INTERNAL_ERROR);
  }
}

export default {
  fetch,
} satisfies ExportedHandler<Env>;
