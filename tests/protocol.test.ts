import { beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_V1, clearDatabase, jsonBody, registerUser, requestWorker } from "./helpers";

describe("Protocol & routing", () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  describe("GET /healthcheck", () => {
    it("returns 200 OK with JSON content type", async () => {
      const res = await requestWorker("/healthcheck", {
        method: "GET",
        headers: { Accept: ACCEPT_V1 },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(await jsonBody(res)).toEqual({ state: "OK" });
    });
  });

  describe("Accept header validation", () => {
    it("returns 412/100 when Accept header is missing or empty on /healthcheck and API routes", async () => {
      const cases = [
        { path: "/healthcheck", method: "GET", accept: null },
        { path: "/healthcheck", method: "GET", accept: "" },
        { path: "/users/auth", method: "GET", accept: null },
        { path: "/users/auth", method: "GET", accept: "" },
        { path: "/users/create", method: "POST", accept: null },
      ];

      for (const c of cases) {
        const headers = new Headers();
        if (c.accept !== null) {
          headers.set("Accept", c.accept);
        }
        const res = await requestWorker(c.path, { method: c.method, headers });
        expect(res.status).toBe(412);
        expect(res.headers.get("content-type")).toBe("application/json");
        expect(await jsonBody(res)).toEqual({
          code: 100,
          message: "Accept header not set.",
        });
      }
    });

    it("returns 412/101 for invalid Accept header formats", async () => {
      const invalidAccepts = [
        "*/*",
        "application/json",
        "application/vnd.koreader.v1json",
        "application/vndXkoreaderXv1+json",
        "application/vnd.koreader.v+json",
        "text/html",
      ];

      for (const accept of invalidAccepts) {
        const res = await requestWorker("/healthcheck", {
          method: "GET",
          headers: { Accept: accept },
        });
        expect(res.status).toBe(412);
        expect(await jsonBody(res)).toEqual({
          code: 101,
          message: "Invalid Accept header format.",
        });
      }
    });

    it("accepts valid v1 Accept header variants", async () => {
      const validAccepts = [
        "application/vnd.koreader.v1+json",
        "application/vnd.koreader.v1.0+json",
        "application/vnd.koreader.v1.2+json",
      ];

      for (const accept of validAccepts) {
        const res = await requestWorker("/healthcheck", {
          method: "GET",
          headers: { Accept: accept },
        });
        expect(res.status).toBe(200);
        expect(await jsonBody(res)).toEqual({ state: "OK" });
      }
    });

    it("returns 412/102 for unsupported major versions", async () => {
      const unsupported = [
        "application/vnd.koreader.v0+json",
        "application/vnd.koreader.v2+json",
        "application/vnd.koreader.v99+json",
      ];

      for (const accept of unsupported) {
        const res = await requestWorker("/healthcheck", {
          method: "GET",
          headers: { Accept: accept },
        });
        expect(res.status).toBe(412);
        expect(await jsonBody(res)).toEqual({
          code: 102,
          message: "Unsupported version specified in the Accept header.",
        });
      }
    });
  });

  describe("JSON body parsing", () => {
    it("returns 400/103 for malformed JSON bodies on POST and PUT routes", async () => {
      const malformed = ["not-json", "{", "   ", "{\"username\":\"a\""];
      const targets = [
        { method: "POST", path: "/users/create" },
        { method: "PUT", path: "/users/password" },
        { method: "PUT", path: "/syncs/progress" },
      ];

      for (const target of targets) {
        for (const body of malformed) {
          const res = await requestWorker(target.path, {
            method: target.method,
            headers: {
              Accept: ACCEPT_V1,
              "Content-Type": "application/json",
            },
            body,
          });
          expect(res.status).toBe(400);
          expect(res.headers.get("content-type")).toBe("application/json");
          expect(await jsonBody(res)).toEqual({
            code: 103,
            message: "Could not parse JSON in body.",
          });
        }
      }
    });

    it("returns 400/104 when JSON body is not a plain object", async () => {
      const nonObjects = ["[]", "[1,2]", "null", "42", "\"str\"", "true", "false"];

      for (const body of nonObjects) {
        const res = await requestWorker("/users/create", {
          method: "POST",
          headers: {
            Accept: ACCEPT_V1,
            "Content-Type": "application/json",
          },
          body,
        });
        expect(res.status).toBe(400);
        expect(await jsonBody(res)).toEqual({
          code: 104,
          message: "Body should be a JSON hash.",
        });
      }
    });

    it("accepts valid JSON bodies without Content-Type or with text/plain", async () => {
      const resNoCt = await requestWorker("/users/create", {
        method: "POST",
        headers: { Accept: ACCEPT_V1 },
        body: JSON.stringify({ username: "noct", password: "key" }),
      });
      expect(resNoCt.status).toBe(201);
      expect(await jsonBody(resNoCt)).toEqual({ username: "noct" });

      const resTextPlain = await requestWorker("/users/create", {
        method: "POST",
        headers: { Accept: ACCEPT_V1, "Content-Type": "text/plain" },
        body: JSON.stringify({ username: "textplain", password: "key" }),
      });
      expect(resTextPlain.status).toBe(201);
      expect(await jsonBody(resTextPlain)).toEqual({ username: "textplain" });
    });
  });

  describe("Trailing slashes and unknown routes", () => {
    it("allows 0 to 3 trailing slashes and rejects 4 trailing slashes on all routes", async () => {
      await registerUser("slashuser", "slashkey");

      for (const suffix of ["", "/", "//", "///"]) {
        const hc = await requestWorker(`/healthcheck${suffix}`, {
          method: "GET",
          headers: { Accept: ACCEPT_V1 },
        });
        expect(hc.status).toBe(200);

        const auth = await requestWorker(`/users/auth${suffix}`, {
          method: "GET",
          headers: {
            Accept: ACCEPT_V1,
            "x-auth-user": "slashuser",
            "x-auth-key": "slashkey",
          },
        });
        expect(auth.status).toBe(200);

        const putProg = await requestWorker(`/syncs/progress${suffix}`, {
          method: "PUT",
          headers: {
            Accept: ACCEPT_V1,
            "Content-Type": "application/json",
            "x-auth-user": "slashuser",
            "x-auth-key": "slashkey",
          },
          body: JSON.stringify({
            document: "doc123",
            progress: "10",
            percentage: 0.1,
            device: "kobo",
          }),
        });
        expect(putProg.status).toBe(200);

        const getProg = await requestWorker(`/syncs/progress/doc123${suffix}`, {
          method: "GET",
          headers: {
            Accept: ACCEPT_V1,
            "x-auth-user": "slashuser",
            "x-auth-key": "slashkey",
          },
        });
        expect(getProg.status).toBe(200);
      }

      const create3 = await requestWorker("/users/create///", {
        method: "POST",
        headers: { Accept: ACCEPT_V1, "Content-Type": "application/json" },
        body: JSON.stringify({ username: "u3", password: "k3" }),
      });
      expect(create3.status).toBe(201);

      const pwd3 = await requestWorker("/users/password///", {
        method: "PUT",
        headers: {
          Accept: ACCEPT_V1,
          "Content-Type": "application/json",
          "x-auth-user": "u3",
          "x-auth-key": "k3",
        },
        body: JSON.stringify({ password: "k3b" }),
      });
      expect(pwd3.status).toBe(200);

      const del3 = await requestWorker("/users/me///", {
        method: "DELETE",
        headers: {
          Accept: ACCEPT_V1,
          "x-auth-user": "u3",
          "x-auth-key": "k3b",
        },
      });
      expect(del3.status).toBe(200);

      const fourSlashPaths = [
        { method: "GET", path: "/healthcheck////" },
        { method: "POST", path: "/users/create////" },
        { method: "GET", path: "/users/auth////" },
        { method: "PUT", path: "/users/password////" },
        { method: "DELETE", path: "/users/me////" },
        { method: "PUT", path: "/syncs/progress////" },
        { method: "GET", path: "/syncs/progress/doc123////" },
      ];

      for (const item of fourSlashPaths) {
        const res = await requestWorker(item.path, {
          method: item.method,
          headers: { Accept: ACCEPT_V1 },
        });
        expect(res.status).toBe(404);
        expect(res.headers.get("content-type")).toBe("application/json");
      }
    });

    it("returns 404 with JSON content type for unknown paths and wrong HTTP methods", async () => {
      const cases = [
        { method: "GET", path: "/nonexistent" },
        { method: "POST", path: "/healthcheck" },
        { method: "GET", path: "/users/create" },
        { method: "POST", path: "/users/auth" },
        { method: "GET", path: "/syncs/progress/a/b" },
      ];

      for (const c of cases) {
        const res = await requestWorker(c.path, {
          method: c.method,
          headers: { Accept: ACCEPT_V1 },
        });
        expect(res.status).toBe(404);
        expect(res.headers.get("content-type")).toBe("application/json");
      }
    });
  });
});
