import type { D1Migration } from "@cloudflare/vitest-pool-workers";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      ENABLE_USER_REGISTRATION?: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

export {};
