import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_V1, BASE_URL, clearDatabase, jsonBody, md5Hex } from "./helpers";

describe("E2E KOReader kosync.koplugin workflow", () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  it("completes healthcheck -> register -> auth -> sync A -> read B -> overwrite B -> read A -> password change -> delete", async () => {
    const username = "frank";
    const initialKey = await md5Hex("initial-secret");
    const updatedKey = await md5Hex("updated-secret");
    const bookHash = await md5Hex("leaves-of-grass.epub");

    // 1. Healthcheck
    const hc = await SELF.fetch(`${BASE_URL}/healthcheck`, {
      method: "GET",
      headers: { Accept: ACCEPT_V1 },
    });
    expect(hc.status).toBe(200);
    expect(await jsonBody(hc)).toEqual({ state: "OK" });

    // 2. Register user
    const reg = await SELF.fetch(`${BASE_URL}/users/create`, {
      method: "POST",
      headers: {
        Accept: ACCEPT_V1,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ username, password: initialKey }),
    });
    expect(reg.status).toBe(201);
    expect(await jsonBody(reg)).toEqual({ username });

    // 3. Auth check
    const auth = await SELF.fetch(`${BASE_URL}/users/auth`, {
      method: "GET",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": initialKey,
      },
    });
    expect(auth.status).toBe(200);
    expect(await jsonBody(auth)).toEqual({ authorized: "OK" });

    // 4. Device A pulls unknown book -> 200 {}
    const pullEmpty = await SELF.fetch(`${BASE_URL}/syncs/progress/${bookHash}`, {
      method: "GET",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": initialKey,
      },
    });
    expect(pullEmpty.status).toBe(200);
    expect(await jsonBody(pullEmpty)).toEqual({});

    // 5. Device A (Kobo Clara) pushes progress with metadata
    const xpA = "/body/DocFragment[5]/body/div/p[12]/text().34";
    const pushA = await SELF.fetch(`${BASE_URL}/syncs/progress`, {
      method: "PUT",
      headers: {
        Accept: ACCEPT_V1,
        "Content-Type": "application/json",
        "x-auth-user": username,
        "x-auth-key": initialKey,
      },
      body: JSON.stringify({
        document: bookHash,
        progress: xpA,
        percentage: 0.25,
        device: "Kobo_clara",
        device_id: "KOBO_001",
        metadata: {
          filename: "leaves-of-grass.epub",
          title: "Leaves of Grass",
          authors: "Walt Whitman",
        },
      }),
    });
    expect(pushA.status).toBe(200);
    const pushABody = await jsonBody<{ document: string; timestamp: number }>(pushA);
    expect(pushABody.document).toBe(bookHash);
    expect(Number.isInteger(pushABody.timestamp)).toBe(true);

    // 6. Device B (Kindle Paperwhite) reads progress
    const pullB = await SELF.fetch(`${BASE_URL}/syncs/progress/${bookHash}`, {
      method: "GET",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": initialKey,
      },
    });
    expect(pullB.status).toBe(200);
    const pullBBody = await jsonBody(pullB);
    expect(pullBBody).toEqual({
      document: bookHash,
      progress: xpA,
      percentage: 0.25,
      device: "Kobo_clara",
      device_id: "KOBO_001",
      timestamp: pushABody.timestamp,
    });

    // 7. Device B pushes further progress
    const xpB = "/body/DocFragment[18]/body/div/p[2]/text().8";
    const pushB = await SELF.fetch(`${BASE_URL}/syncs/progress`, {
      method: "PUT",
      headers: {
        Accept: ACCEPT_V1,
        "Content-Type": "application/json",
        "x-auth-user": username,
        "x-auth-key": initialKey,
      },
      body: JSON.stringify({
        document: bookHash,
        progress: xpB,
        percentage: 0.62,
        device: "Kindle_PW5",
        device_id: "KINDLE_002",
      }),
    });
    expect(pushB.status).toBe(200);
    const pushBBody = await jsonBody<{ document: string; timestamp: number }>(pushB);

    // 8. Device A reads updated progress
    const pullA2 = await SELF.fetch(`${BASE_URL}/syncs/progress/${bookHash}`, {
      method: "GET",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": initialKey,
      },
    });
    expect(pullA2.status).toBe(200);
    expect(await jsonBody(pullA2)).toEqual({
      document: bookHash,
      progress: xpB,
      percentage: 0.62,
      device: "Kindle_PW5",
      device_id: "KINDLE_002",
      timestamp: pushBBody.timestamp,
    });

    // 9. Change password: old key fails, new key works and retains progress
    const pwdRes = await SELF.fetch(`${BASE_URL}/users/password`, {
      method: "PUT",
      headers: {
        Accept: ACCEPT_V1,
        "Content-Type": "application/json",
        "x-auth-user": username,
        "x-auth-key": initialKey,
      },
      body: JSON.stringify({ password: updatedKey }),
    });
    expect(pwdRes.status).toBe(200);
    expect(await jsonBody(pwdRes)).toEqual({ updated: true });

    const oldAuth = await SELF.fetch(`${BASE_URL}/users/auth`, {
      method: "GET",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": initialKey,
      },
    });
    expect(oldAuth.status).toBe(401);
    expect(await jsonBody(oldAuth)).toEqual({ code: 2001, message: "Unauthorized" });

    const pullAfterPwd = await SELF.fetch(`${BASE_URL}/syncs/progress/${bookHash}`, {
      method: "GET",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": updatedKey,
      },
    });
    expect(pullAfterPwd.status).toBe(200);
    expect((await jsonBody(pullAfterPwd)).percentage).toBe(0.62);

    // 10. Delete account -> retry returns 404/2006 -> auth fails -> D1 completely empty
    const del = await SELF.fetch(`${BASE_URL}/users/me`, {
      method: "DELETE",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": updatedKey,
      },
    });
    expect(del.status).toBe(200);
    expect(await jsonBody(del)).toEqual({ deleted: true });

    const delRetry = await SELF.fetch(`${BASE_URL}/users/me`, {
      method: "DELETE",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": updatedKey,
      },
    });
    expect(delRetry.status).toBe(404);
    expect(await jsonBody(delRetry)).toEqual({
      code: 2006,
      message: "Account not found.",
    });

    const authAfterDel = await SELF.fetch(`${BASE_URL}/users/auth`, {
      method: "GET",
      headers: {
        Accept: ACCEPT_V1,
        "x-auth-user": username,
        "x-auth-key": updatedKey,
      },
    });
    expect(authAfterDel.status).toBe(401);

    const usersLeft = await env.DB.prepare("SELECT COUNT(*) AS count FROM users").first<{
      count: number;
    }>();
    const progressLeft = await env.DB.prepare("SELECT COUNT(*) AS count FROM progress").first<{
      count: number;
    }>();
    expect(usersLeft!.count).toBe(0);
    expect(progressLeft!.count).toBe(0);
  });
});
