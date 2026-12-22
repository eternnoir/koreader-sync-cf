import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { UserRow } from "../src/types";
import {
  ACCEPT_V1,
  authHeaders,
  clearDatabase,
  getProgress,
  jsonBody,
  md5Hex,
  putProgress,
  registerUser,
  requestWorker,
} from "./helpers";

describe("Users endpoints", () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  describe("POST /users/create", () => {
    it("registers a user and stores PBKDF2-SHA256 hash with random salt instead of raw MD5", async () => {
      const rawKey = await md5Hex("secret-pass");
      const res = await registerUser("alice", rawKey);
      expect(res.status).toBe(201);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(await jsonBody(res)).toEqual({ username: "alice" });

      const row = await env.DB.prepare("SELECT * FROM users WHERE username = ?")
        .bind("alice")
        .first<UserRow>();
      expect(row).not.toBeNull();
      expect(row!.password_hash).not.toBe(rawKey);
      expect(row!.password_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row!.password_salt).toMatch(/^[0-9a-f]{32}$/);
      expect(Number.isInteger(row!.created_at)).toBe(true);
      expect(Number.isInteger(row!.updated_at)).toBe(true);

      // Registering a second user with the same key must produce a different salt and hash
      expect((await registerUser("bob", rawKey)).status).toBe(201);
      const bobRow = await env.DB.prepare("SELECT * FROM users WHERE username = ?")
        .bind("bob")
        .first<UserRow>();
      expect(bobRow!.password_salt).not.toBe(row!.password_salt);
      expect(bobRow!.password_hash).not.toBe(row!.password_hash);
    });

    it("rejects duplicate username with 402/2002", async () => {
      expect((await registerUser("dupuser", "key1")).status).toBe(201);
      const dup = await registerUser("dupuser", "key2");
      expect(dup.status).toBe(402);
      expect(await jsonBody(dup)).toEqual({
        code: 2002,
        message: "Username is already registered.",
      });
    });

    it("rejects missing, empty, non-string, or colon-containing fields with 403/2003", async () => {
      const invalidPayloads = [
        {},
        { username: "u" },
        { password: "p" },
        { username: "", password: "p" },
        { username: "u", password: "" },
        { username: "u:ser", password: "p" },
        { username: 123, password: "p" },
        { username: "u", password: 456 },
        { username: null, password: "p" },
        { username: "u", password: true },
      ];

      for (const payload of invalidPayloads) {
        const res = await requestWorker("/users/create", {
          method: "POST",
          headers: { Accept: ACCEPT_V1, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        expect(res.status).toBe(403);
        expect(await jsonBody(res)).toEqual({
          code: 2003,
          message: "Invalid request",
        });
      }
    });

    it("allows special characters such as '*' in username", async () => {
      const res = await registerUser("user*one", "key*1");
      expect(res.status).toBe(201);
      expect(await jsonBody(res)).toEqual({ username: "user*one" });
    });

    it("respects ENABLE_USER_REGISTRATION strictly ('true' and '1' only)", async () => {
      for (const val of ["true", "1"]) {
        const res = await registerUser(`ok_${val}`, "key", {
          ENABLE_USER_REGISTRATION: val,
        });
        expect(res.status).toBe(201);
      }

      for (const val of [undefined, "", "false", "0", "TRUE", "yes"]) {
        const res = await registerUser("blocked", "key", {
          ENABLE_USER_REGISTRATION: val,
        });
        expect(res.status).toBe(402);
        expect(await jsonBody(res)).toEqual({
          code: 2005,
          message: "User registration is disabled.",
        });
      }
    });
  });

  describe("GET /users/auth", () => {
    it("authorizes valid credentials and rejects invalid/missing/case-mismatched credentials", async () => {
      const key = await md5Hex("my-password");
      await registerUser("reader", key);

      const ok = await requestWorker("/users/auth", {
        method: "GET",
        headers: authHeaders("reader", key),
      });
      expect(ok.status).toBe(200);
      expect(await jsonBody(ok)).toEqual({ authorized: "OK" });

      const failures = [
        authHeaders(undefined, key),
        authHeaders("", key),
        authHeaders("reader:other", key),
        authHeaders("reader", undefined),
        authHeaders("reader", ""),
        authHeaders("reader", "wrong-key"),
        authHeaders("reader", key.toUpperCase()),
        authHeaders("nonexistent", key),
      ];

      for (const headers of failures) {
        const res = await requestWorker("/users/auth", { method: "GET", headers });
        expect(res.status).toBe(401);
        expect(await jsonBody(res)).toEqual({
          code: 2001,
          message: "Unauthorized",
        });
      }
    });
  });

  describe("PUT /users/password", () => {
    it("updates password with fresh salt & hash, ignores body username, and preserves progress", async () => {
      const oldKey = await md5Hex("old-pass");
      const newKey = await md5Hex("new-pass");
      await registerUser("reader", oldKey);
      await registerUser("other", "other-key");

      await putProgress("reader", oldKey, {
        document: "doc_keep_1",
        progress: "/body/DocFragment[3]/body/p[1]",
        percentage: 0.42,
        device: "Kobo",
        device_id: "DEV1",
      });

      const before = await env.DB.prepare("SELECT * FROM users WHERE username = ?")
        .bind("reader")
        .first<UserRow>();

      const headers = authHeaders("reader", oldKey);
      headers.set("Content-Type", "application/json");
      const res = await requestWorker("/users/password", {
        method: "PUT",
        headers,
        body: JSON.stringify({ username: "other", password: newKey }),
      });
      expect(res.status).toBe(200);
      expect(await jsonBody(res)).toEqual({ updated: true });

      const after = await env.DB.prepare("SELECT * FROM users WHERE username = ?")
        .bind("reader")
        .first<UserRow>();
      expect(after!.password_salt).not.toBe(before!.password_salt);
      expect(after!.password_hash).not.toBe(before!.password_hash);
      expect(after!.password_hash).not.toBe(newKey);
      expect(after!.updated_at).toBeGreaterThanOrEqual(before!.created_at);

      // Old key rejected, new key works, other user unaffected
      const oldAuth = await requestWorker("/users/auth", {
        method: "GET",
        headers: authHeaders("reader", oldKey),
      });
      expect(oldAuth.status).toBe(401);

      const newAuth = await requestWorker("/users/auth", {
        method: "GET",
        headers: authHeaders("reader", newKey),
      });
      expect(newAuth.status).toBe(200);

      const otherAuth = await requestWorker("/users/auth", {
        method: "GET",
        headers: authHeaders("other", "other-key"),
      });
      expect(otherAuth.status).toBe(200);

      // Progress preserved
      const prog = await getProgress("reader", newKey, "doc_keep_1");
      expect(prog.status).toBe(200);
      const progBody = await jsonBody(prog);
      expect(progBody.document).toBe("doc_keep_1");
      expect(progBody.percentage).toBe(0.42);
      expect(progBody.progress).toBe("/body/DocFragment[3]/body/p[1]");
      expect(progBody.device).toBe("Kobo");
      expect(progBody.device_id).toBe("DEV1");
    });

    it("allows updating to the same key and re-salts", async () => {
      await registerUser("same", "same-key");
      const before = await env.DB.prepare("SELECT * FROM users WHERE username = ?")
        .bind("same")
        .first<UserRow>();

      const headers = authHeaders("same", "same-key");
      headers.set("Content-Type", "application/json");
      const res = await requestWorker("/users/password", {
        method: "PUT",
        headers,
        body: JSON.stringify({ password: "same-key" }),
      });
      expect(res.status).toBe(200);
      expect(await jsonBody(res)).toEqual({ updated: true });

      const after = await env.DB.prepare("SELECT * FROM users WHERE username = ?")
        .bind("same")
        .first<UserRow>();
      expect(after!.password_salt).not.toBe(before!.password_salt);
      expect(
        (
          await requestWorker("/users/auth", {
            method: "GET",
            headers: authHeaders("same", "same-key"),
          })
        ).status,
      ).toBe(200);
    });

    it("rejects invalid replacement passwords with 403/2003 and bad auth with 401/2001", async () => {
      await registerUser("reader", "old-key");

      for (const payload of [
        {},
        { password: "" },
        { password: 123 },
        { password: false },
        { password: null },
        { password: {} },
      ]) {
        const headers = authHeaders("reader", "old-key");
        headers.set("Content-Type", "application/json");
        const res = await requestWorker("/users/password", {
          method: "PUT",
          headers,
          body: JSON.stringify(payload),
        });
        expect(res.status).toBe(403);
        expect(await jsonBody(res)).toEqual({
          code: 2003,
          message: "Invalid request",
        });
      }

      for (const headers of [
        authHeaders(undefined, "old-key"),
        authHeaders("", "old-key"),
        authHeaders("reader:x", "old-key"),
        authHeaders("reader", undefined),
        authHeaders("reader", ""),
        authHeaders("reader", "wrong"),
        authHeaders("missing", "old-key"),
      ]) {
        headers.set("Content-Type", "application/json");
        const res = await requestWorker("/users/password", {
          method: "PUT",
          headers,
          body: JSON.stringify({ password: "new-key" }),
        });
        expect(res.status).toBe(401);
        expect(await jsonBody(res)).toEqual({
          code: 2001,
          message: "Unauthorized",
        });
      }
    });
  });

  describe("DELETE /users/me", () => {
    it("deletes account and cascades all progress rows without affecting other users", async () => {
      await registerUser("reader", "key1");
      await registerUser("other", "key2");
      await putProgress("reader", "key1", {
        document: "doc1",
        progress: "10",
        percentage: 0.1,
        device: "k1",
      });
      await putProgress("reader", "key1", {
        document: "doc2",
        progress: "20",
        percentage: 0.2,
        device: "k1",
      });
      await putProgress("other", "key2", {
        document: "doc1",
        progress: "99",
        percentage: 0.99,
        device: "k2",
      });

      const del = await requestWorker("/users/me", {
        method: "DELETE",
        headers: authHeaders("reader", "key1"),
      });
      expect(del.status).toBe(200);
      expect(await jsonBody(del)).toEqual({ deleted: true });

      const userCount = await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM users WHERE username = ?",
      )
        .bind("reader")
        .first<{ count: number }>();
      const progressCount = await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM progress WHERE username = ?",
      )
        .bind("reader")
        .first<{ count: number }>();
      expect(userCount!.count).toBe(0);
      expect(progressCount!.count).toBe(0);

      // Other user untouched
      const otherProg = await getProgress("other", "key2", "doc1");
      expect(otherProg.status).toBe(200);
      expect((await jsonBody(otherProg)).progress).toBe("99");

      // Retry returns 404/2006
      const retry = await requestWorker("/users/me", {
        method: "DELETE",
        headers: authHeaders("reader", "key1"),
      });
      expect(retry.status).toBe(404);
      expect(await jsonBody(retry)).toEqual({
        code: 2006,
        message: "Account not found.",
      });

      // Re-registering starts with empty progress
      expect((await registerUser("reader", "new-key")).status).toBe(201);
      const empty = await getProgress("reader", "new-key", "doc1");
      expect(empty.status).toBe(200);
      expect(await jsonBody(empty)).toEqual({});
    });

    it("does not treat glob characters in usernames as wildcards", async () => {
      await registerUser("user*one", "p1");
      await registerUser("userXone", "p2");
      await putProgress("user*one", "p1", {
        document: "doc1",
        progress: "10",
        percentage: 0.1,
        device: "d1",
      });
      await putProgress("userXone", "p2", {
        document: "doc2",
        progress: "20",
        percentage: 0.2,
        device: "d2",
      });

      const del = await requestWorker("/users/me", {
        method: "DELETE",
        headers: authHeaders("user*one", "p1"),
      });
      expect(del.status).toBe(200);

      const other = await getProgress("userXone", "p2", "doc2");
      expect(other.status).toBe(200);
      expect((await jsonBody(other)).document).toBe("doc2");
    });

    it("distinguishes wrong password (401/2001) from absent account (404/2006) and validates header format", async () => {
      await registerUser("reader", "key1");
      await putProgress("reader", "key1", {
        document: "doc1",
        progress: "10",
        percentage: 0.1,
        device: "d1",
      });

      const wrong = await requestWorker("/users/me", {
        method: "DELETE",
        headers: authHeaders("reader", "wrong"),
      });
      expect(wrong.status).toBe(401);
      expect(await jsonBody(wrong)).toEqual({
        code: 2001,
        message: "Unauthorized",
      });

      // Account and progress preserved after failed delete
      expect(
        (
          await requestWorker("/users/auth", {
            method: "GET",
            headers: authHeaders("reader", "key1"),
          })
        ).status,
      ).toBe(200);

      const absent = await requestWorker("/users/me", {
        method: "DELETE",
        headers: authHeaders("missing", "any-key"),
      });
      expect(absent.status).toBe(404);
      expect(await jsonBody(absent)).toEqual({
        code: 2006,
        message: "Account not found.",
      });

      for (const headers of [
        authHeaders(undefined, "key"),
        authHeaders("", "key"),
        authHeaders("a:b", "key"),
        authHeaders("missing", undefined),
        authHeaders("missing", ""),
      ]) {
        const bad = await requestWorker("/users/me", { method: "DELETE", headers });
        expect(bad.status).toBe(401);
        expect(await jsonBody(bad)).toEqual({
          code: 2001,
          message: "Unauthorized",
        });
      }
    });
  });
});
