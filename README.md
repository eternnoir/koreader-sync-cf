# koreader-sync-cf

A lightweight, 100% protocol-compatible port of the official [`koreader/koreader-sync-server`](https://github.com/koreader/koreader-sync-server) (Progress Sync v1) for **Cloudflare Workers (TypeScript)** and **Cloudflare D1 (SQLite)**.

- Native Fetch Handler with **zero runtime dependencies**
- Full parity with official `koreader-sync-server` / `ostinelli/gin` v1 protocol (error codes, messages, `Accept` header checks, trailing-slash tolerance, and empty-object lookups)
- Upgraded credential security: re-hashes KOReader's client-side unsalted MD5 key using Web Crypto **PBKDF2-SHA256** (100,000 iterations + unique 16-byte per-user random salt) and verifies with `crypto.subtle.timingSafeEqual`
- Full automated test suite using Vitest + `@cloudflare/vitest-pool-workers` running against a real local `workerd` + D1 SQLite instance

---

## API Endpoints (Progress Sync v1)

Every route (including `/healthcheck`) validates the `Accept` header against `^application/vnd\.koreader\.v(\d+)(.*)\+json$` and requires major version `1` (e.g. `application/vnd.koreader.v1+json`). All routes tolerate 0–3 trailing slashes (e.g. `/healthcheck///`); 4 or more return `404`. All responses return `Content-Type: application/json`, and request `Content-Type` headers are not enforced.

| Method | Path | Auth | Description | Success Response |
| --- | --- | --- | --- | --- |
| `GET` | `/healthcheck` | No | Health check | `200` `{"state":"OK"}` |
| `POST` | `/users/create` | No | Register a user (requires `ENABLE_USER_REGISTRATION` = `"true"` or `"1"`) | `201` `{"username":"<str>"}` |
| `GET` | `/users/auth` | Yes | Validate `x-auth-user` / `x-auth-key` credentials | `200` `{"authorized":"OK"}` |
| `PUT` | `/users/password` | Yes | Update password (uses `x-auth-user` header only, ignores body `username`, preserves reading progress) | `200` `{"updated":true}` |
| `DELETE` | `/users/me` | Yes | Atomically delete the user and all associated reading progress (`404/2006` if account does not exist) | `200` `{"deleted":true}` |
| `PUT` | `/syncs/progress` | Yes | Upload/overwrite reading progress (Last-Write-Wins; ignores extra fields such as `metadata` and client `timestamp`) | `200` `{"document":"<doc>","timestamp":<int>}` |
| `GET` | `/syncs/progress/:document` | Yes | Fetch reading progress; **returns `200 {}` (not `404`) when not found**, and includes `device_id` only when non-empty | `200` `{...}` or `{}` |

### Error Codes

| `code` | HTTP | Message | Condition |
| ---: | ---: | --- | --- |
| `100` | `412` | `Accept header not set.` | Missing or empty `Accept` header |
| `101` | `412` | `Invalid Accept header format.` | `Accept` header does not match expected pattern |
| `102` | `412` | `Unsupported version specified in the Accept header.` | Parsed major version is not `1` |
| `103` | `400` | `Could not parse JSON in body.` | Non-empty request body is not valid JSON |
| `104` | `400` | `Body should be a JSON hash.` | Parsed JSON body is not a plain object (e.g. array, `null`, primitive) |
| `2000` | `502` | `Unknown server error.` | Unexpected D1 or internal error |
| `2001` | `401` | `Unauthorized` | Missing, malformed, or invalid `x-auth-user` / `x-auth-key` |
| `2002` | `402` | `Username is already registered.` | Duplicate username on `POST /users/create` |
| `2003` | `403` | `Invalid request` | Missing or invalid field types on create, password update, or progress update |
| `2004` | `403` | `Field 'document' not provided.` | `document` missing, non-string, empty, or contains `:` |
| `2005` | `402` | `User registration is disabled.` | `ENABLE_USER_REGISTRATION` is neither `"true"` nor `"1"` |
| `2006` | `404` | `Account not found.` | Account does not exist on `DELETE /users/me` |
| `2007` | `403` | `Field 'document' contains characters the read route cannot serve.` | `document` does not match `^[A-Za-z0-9_]+$` |

---

## Security Hardening

KOReader's native `kosync.koplugin` hashes the user's password into a lowercase hex MD5 string on the device and sends it in `x-auth-key` (and `password` during registration/password changes).

To stay 100% compatible with unmodified KOReader clients without storing raw unsalted MD5 hashes in D1:

- User creation (`POST /users/create`) and password updates (`PUT /users/password`) generate a fresh **16-byte random salt** via `crypto.getRandomValues`.
- The incoming key is derived with Web Crypto **PBKDF2-SHA256** (`100,000` iterations, `256`-bit output) before storage.
- Verification uses **`crypto.subtle.timingSafeEqual`** for constant-time digest comparison.
- Password updates and account deletions use atomic SQL conditions (`WHERE` CAS / `D1.batch` + `FOREIGN KEY ... ON DELETE CASCADE`) to prevent race conditions and orphaned progress rows.

> Note: Because incoming MD5 keys are re-hashed with per-user salts, raw Redis dumps from the original server cannot be imported directly, while the wire protocol for all KOReader clients remains identical.

---

## Local Development & Testing

Requirements: Node.js v22+, `pnpm`

```bash
# Install dependencies
pnpm install

# Create local dev environment variables
cp .dev.vars.example .dev.vars

# Apply D1 schema migration locally
pnpm run db:migrate:local

# Start local Wrangler dev server
pnpm run dev
```

Run TypeScript type-checking and the full test suite against a real local `workerd` + D1 instance:

```bash
pnpm run typecheck
pnpm test
```

---

## Deploying to Cloudflare Workers + D1

### 1. Create a D1 Database

```bash
pnpm exec wrangler d1 create koreader-sync-db
```

Copy the returned `database_id` into `wrangler.jsonc` (or a gitignored `wrangler.deploy.jsonc` if you keep your personal config out of version control), replacing `00000000-0000-0000-0000-000000000000`.

### 2. Apply Remote Migrations

```bash
pnpm run db:migrate:remote
```

### 3. Configure Registration & Deploy

Set `vars.ENABLE_USER_REGISTRATION` to `"true"` (or `"1"`) for initial account creation, then deploy:

```bash
pnpm run deploy
```

### 4. Verify the Deployment

```bash
curl -i -H "Accept: application/vnd.koreader.v1+json" https://<your-worker-domain>/healthcheck
```

Expected response: `HTTP/2 200` with `{"state":"OK"}`.

### 5. Disable Public Registration (Recommended)

Once you have registered your account(s) from KOReader, set `ENABLE_USER_REGISTRATION` to `"false"` and redeploy:

```bash
pnpm run deploy
```

Existing users can continue logging in, syncing progress, changing passwords, and deleting their accounts, while new `POST /users/create` calls will return `402` (`code: 2005`).

---

## Configuring KOReader

1. Open KOReader and go to **Tools → Progress sync**.
2. Tap **Custom sync server** and enter your Worker URL (e.g. `https://sync.example.com`, with no trailing slash or version path).
3. Tap **Register / Login** and enter your username and password.
4. Make sure **Document matching method** is identical across all your devices (default: **Binary** partial MD5), otherwise devices will compute different `document` hashes and will not match each other's progress.

---

## Important Note: Cloudflare Custom Domains & Bot Fight Mode / WAF

If you attach a Cloudflare **Custom Domain** to this Worker, note that KOReader's built-in Lua HTTP client does not execute JavaScript challenges and can be blocked by Cloudflare bot protections.

In Cloudflare Dashboard → **Security → WAF → Custom rules**, add a **Skip** rule for your sync hostname:

- **When incoming requests match**: `Hostname` equals your sync domain AND `URI Path` starts with `/healthcheck`, `/users/`, or `/syncs/`
- **Action**: `Skip`
  - **Super Bot Fight Mode / Bot Fight Mode** (on Free plans where Bot Fight Mode cannot be skipped per rule, either disable Bot Fight Mode on the zone or use a `*.workers.dev` URL)
  - **Managed Challenge / Browser Integrity Check / Security Level**

Without this rule, KOReader may receive an HTTP `403` HTML challenge page and report a sync error.

---

## License

[MIT](./LICENSE)
