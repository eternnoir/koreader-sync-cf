import { beforeEach, describe, expect, it } from "vitest";
import {
  clearDatabase,
  getProgress,
  jsonBody,
  putProgress,
  registerUser,
} from "./helpers";

describe("Progress sync endpoints", () => {
  beforeEach(async () => {
    await clearDatabase();
    await registerUser("alice", "alice-key");
  });

  describe("PUT /syncs/progress", () => {
    it("stores progress, generates Unix-second integer timestamp, and ignores metadata/client timestamp", async () => {
      const beforeSec = Math.floor(Date.now() / 1000);
      const res = await putProgress("alice", "alice-key", {
        document: "59d481d168cca6267322f150c5f6a2a3",
        progress: "/body/DocFragment[11]/body/div/p[7]/text().123",
        percentage: 0.31879884821061,
        device: "Kobo_clara",
        device_id: "1A2B3C4D5E6F",
        timestamp: 123,
        metadata: {
          filename: "leaves.epub",
          title: "Leaves of Grass",
          authors: "Walt Whitman",
        },
      });
      const afterSec = Math.floor(Date.now() / 1000);

      expect(res.status).toBe(200);
      const body = await jsonBody<{ document: string; timestamp: number }>(res);
      expect(Object.keys(body).sort()).toEqual(["document", "timestamp"]);
      expect(body.document).toBe("59d481d168cca6267322f150c5f6a2a3");
      expect(typeof body.timestamp).toBe("number");
      expect(Number.isInteger(body.timestamp)).toBe(true);
      expect(body.timestamp).toBeGreaterThanOrEqual(beforeSec);
      expect(body.timestamp).toBeLessThanOrEqual(afterSec);
      // Guard against millisecond timestamps
      expect(body.timestamp).toBeLessThan(10_000_000_000);
    });

    it("accepts percentage 0 and 1, numeric string progress, and valid doc patterns", async () => {
      for (const doc of ["0b229176d4e8db7f6d2b5a4952368d7a", "under_score", "MiXeD123"]) {
        const res = await putProgress("alice", "alice-key", {
          document: doc,
          progress: "56",
          percentage: 0,
          device: "Kindle",
        });
        expect(res.status).toBe(200);
      }

      const full = await putProgress("alice", "alice-key", {
        document: "MiXeD123",
        progress: "100",
        percentage: 1,
        device: "Kindle",
      });
      expect(full.status).toBe(200);

      const fetched = await jsonBody(await getProgress("alice", "alice-key", "under_score"));
      expect(fetched.percentage).toBe(0);
      expect(typeof fetched.percentage).toBe("number");
      expect(fetched.progress).toBe("56");
      expect(typeof fetched.progress).toBe("string");
      expect("device_id" in fetched).toBe(false);
    });

    it("uses Last-Write-Wins and clears device_id when omitted on overwrite", async () => {
      await putProgress("alice", "alice-key", {
        document: "lww_doc",
        progress: "56",
        percentage: 0.72,
        device: "Kobo",
        device_id: "DEV-A",
      });
      await putProgress("alice", "alice-key", {
        document: "lww_doc",
        progress: "36",
        percentage: 0.22,
        device: "PocketBook",
      });

      const body = await jsonBody(await getProgress("alice", "alice-key", "lww_doc"));
      expect(body.document).toBe("lww_doc");
      expect(body.percentage).toBe(0.22);
      expect(body.progress).toBe("36");
      expect(body.device).toBe("PocketBook");
      expect("device_id" in body).toBe(false);
      expect(Number.isInteger(body.timestamp)).toBe(true);
    });

    it("returns 403/2004 for missing/empty/non-string/colon document", async () => {
      for (const badDoc of [undefined, null, "", 123, "a:b"]) {
        const res = await putProgress("alice", "alice-key", {
          document: badDoc,
          progress: "10",
          percentage: 0.1,
          device: "d",
        });
        expect(res.status).toBe(403);
        expect(await jsonBody(res)).toEqual({
          code: 2004,
          message: "Field 'document' not provided.",
        });
      }
    });

    it("returns 403/2007 for document characters outside [A-Za-z0-9_]", async () => {
      for (const badDoc of ["has-a-hyphen", "has.a.dot", "has a space", "a/b"]) {
        const res = await putProgress("alice", "alice-key", {
          document: badDoc,
          progress: "10",
          percentage: 0.1,
          device: "d",
        });
        expect(res.status).toBe(403);
        expect(await jsonBody(res)).toEqual({
          code: 2007,
          message: "Field 'document' contains characters the read route cannot serve.",
        });
      }
    });

    it("returns 403/2003 for missing or invalid progress/percentage/device/device_id", async () => {
      const invalidPayloads: Record<string, unknown>[] = [
        { document: "d1", percentage: 0.5, device: "k" },
        { document: "d1", progress: 56, percentage: 0.5, device: "k" },
        { document: "d1", progress: "56", device: "k" },
        { document: "d1", progress: "56", percentage: null, device: "k" },
        { document: "d1", progress: "56", percentage: "0.5", device: "k" },
        { document: "d1", progress: "56", percentage: 0.5 },
        { document: "d1", progress: "56", percentage: 0.5, device: 99 },
        { document: "d1", progress: "56", percentage: 0.5, device: "k", device_id: 123 },
      ];

      for (const payload of invalidPayloads) {
        const res = await putProgress("alice", "alice-key", payload);
        expect(res.status).toBe(403);
        expect(await jsonBody(res)).toEqual({
          code: 2003,
          message: "Invalid request",
        });
      }
    });

    it("rejects unauthorized writes with 401/2001", async () => {
      const res = await putProgress("alice", "wrong-key", {
        document: "doc1",
        progress: "10",
        percentage: 0.1,
        device: "k",
      });
      expect(res.status).toBe(401);
      expect(await jsonBody(res)).toEqual({
        code: 2001,
        message: "Unauthorized",
      });
    });
  });

  describe("GET /syncs/progress/:document", () => {
    it("returns 200 {} for unknown document (never 404)", async () => {
      const res = await getProgress("alice", "alice-key", "never_seen_doc");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(await jsonBody(res)).toEqual({});
    });

    it("includes device_id only when non-empty", async () => {
      await putProgress("alice", "alice-key", {
        document: "with_id",
        progress: "12",
        percentage: 0.25,
        device: "Kobo",
        device_id: "ID-99",
      });
      await putProgress("alice", "alice-key", {
        document: "empty_id",
        progress: "12",
        percentage: 0.25,
        device: "Kobo",
        device_id: "",
      });

      const withId = await jsonBody(await getProgress("alice", "alice-key", "with_id"));
      expect(withId.device_id).toBe("ID-99");
      expect(withId.metadata).toBeUndefined();

      const emptyId = await jsonBody(await getProgress("alice", "alice-key", "empty_id"));
      expect("device_id" in emptyId).toBe(false);
    });

    it("isolates progress per user for the same document hash", async () => {
      await registerUser("bob", "bob-key");
      await putProgress("alice", "alice-key", {
        document: "shared_book_hash",
        progress: "10",
        percentage: 0.1,
        device: "AliceKobo",
      });

      const bobView = await getProgress("bob", "bob-key", "shared_book_hash");
      expect(bobView.status).toBe(200);
      expect(await jsonBody(bobView)).toEqual({});

      await putProgress("bob", "bob-key", {
        document: "shared_book_hash",
        progress: "80",
        percentage: 0.8,
        device: "BobKindle",
      });

      const aliceAfter = await jsonBody(await getProgress("alice", "alice-key", "shared_book_hash"));
      const bobAfter = await jsonBody(await getProgress("bob", "bob-key", "shared_book_hash"));
      expect(aliceAfter.progress).toBe("10");
      expect(bobAfter.progress).toBe("80");
    });

    it("validates auth first, then colon (2004) and invalid characters (2007)", async () => {
      const unauth = await getProgress("alice", "bad-key", "has-a-hyphen");
      expect(unauth.status).toBe(401);
      expect(await jsonBody(unauth)).toEqual({
        code: 2001,
        message: "Unauthorized",
      });

      for (const colonDoc of ["a:b", "a%3Ab"]) {
        const res = await getProgress("alice", "alice-key", colonDoc);
        expect(res.status).toBe(403);
        expect(await jsonBody(res)).toEqual({
          code: 2004,
          message: "Field 'document' not provided.",
        });
      }

      for (const invalidDoc of ["has-a-hyphen", "has.a.dot", "has%20space"]) {
        const res = await getProgress("alice", "alice-key", invalidDoc);
        expect(res.status).toBe(403);
        expect(await jsonBody(res)).toEqual({
          code: 2007,
          message: "Field 'document' contains characters the read route cannot serve.",
        });
      }
    });
  });
});
