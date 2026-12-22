# koreader-sync-cf

將官方 [`koreader/koreader-sync-server`](https://github.com/koreader/koreader-sync-server)（Progress Sync v1）100% 協定相容地移植到 **Cloudflare Workers (TypeScript) + Cloudflare D1 (SQLite)** 的輕量同步伺服器。

- 原生 Fetch Handler，**零執行期相依套件**
- 完整對齊官方 `koreader-sync-server` 與 `ostinelli/gin` v1 協定（含錯誤碼、訊息、`Accept` header 與尾端斜線規則）
- 使用 Web Crypto `PBKDF2-SHA256`（100,000 次迭代 + 每位使用者獨立 16-byte 隨機 salt）與 `crypto.subtle.timingSafeEqual` 強化憑證儲存，不明文存放用戶端 MD5
- 內附 Vitest + `@cloudflare/vitest-pool-workers` 自動化測試，直接針對真實本地 `workerd` + D1 實例驗證

---

## API 端點對照（Progress Sync v1）

所有路由（含 `/healthcheck`）皆須攜帶符合 `^application/vnd\.koreader\.v(\d+)(.*)\+json$` 且主版本為 `1` 的 `Accept` header（例如 `application/vnd.koreader.v1+json`）。所有路徑均容許尾端 0～3 個斜線（如 `/healthcheck///`），超過 3 個回 `404`。所有回應的 `Content-Type` 皆為 `application/json`，且伺服器不檢查請求的 `Content-Type` header。

| 方法 | 路徑 | 認證 | 說明 | 成功回應 |
| --- | --- | --- | --- | --- |
| `GET` | `/healthcheck` | 無 | 健康檢查 | `200` `{"state":"OK"}` |
| `POST` | `/users/create` | 無 | 註冊帳號（需 `ENABLE_USER_REGISTRATION` 為 `"true"` 或 `"1"`） | `201` `{"username":"<str>"}` |
| `GET` | `/users/auth` | 是 | 驗證 `x-auth-user` / `x-auth-key` | `200` `{"authorized":"OK"}` |
| `PUT` | `/users/password` | 是 | 更改密碼（僅認 header 的 `x-auth-user`，忽略 body 的 `username`，保留既有進度） | `200` `{"updated":true}` |
| `DELETE` | `/users/me` | 是 | 原子刪除帳號與其所有閱讀進度（帳號不存在回 `404/2006`） | `200` `{"deleted":true}` |
| `PUT` | `/syncs/progress` | 是 | 上傳／覆寫閱讀進度（Last-Write-Wins，忽略 `metadata` 與用戶端 `timestamp`） | `200` `{"document":"<doc>","timestamp":<int>}` |
| `GET` | `/syncs/progress/:document` | 是 | 讀取閱讀進度；**查無紀錄回 `200 {}`（非 `404`）**，`device_id` 僅在非空時附帶 | `200` `{...}` 或 `{}` |

### 錯誤碼一覽

| `code` | HTTP | 官方 `message` | 觸發條件 |
| ---: | ---: | --- | --- |
| `100` | `412` | `Accept header not set.` | 缺少或空字串 `Accept` header |
| `101` | `412` | `Invalid Accept header format.` | `Accept` 格式不符正則 |
| `102` | `412` | `Unsupported version specified in the Accept header.` | 解析出的主版本非 `1` |
| `103` | `400` | `Could not parse JSON in body.` | 非空 body 無法解析為 JSON |
| `104` | `400` | `Body should be a JSON hash.` | JSON 解析結果非物件（如陣列、`null`、純量） |
| `2000` | `502` | `Unknown server error.` | 未預期的 D1 或內部錯誤 |
| `2001` | `401` | `Unauthorized` | 缺少、格式錯誤或錯誤的 `x-auth-user` / `x-auth-key` |
| `2002` | `402` | `Username is already registered.` | `POST /users/create` 帳號已存在 |
| `2003` | `403` | `Invalid request` | 欄位缺失或型別不合法（註冊、改密碼、`PUT /syncs/progress` 非 `document` 欄位） |
| `2004` | `403` | `Field 'document' not provided.` | `document` 缺失、非字串、空字串或含 `:` |
| `2005` | `402` | `User registration is disabled.` | `ENABLE_USER_REGISTRATION` 非 `"true"` 且非 `"1"` |
| `2006` | `404` | `Account not found.` | `DELETE /users/me` 帳號不存在 |
| `2007` | `403` | `Field 'document' contains characters the read route cannot serve.` | `document` 不符 `^[A-Za-z0-9_]+$` |

---

## 安全性強化

官方 KOReader 用戶端（`kosync.koplugin`）會在裝置端先將密碼計算為小寫十六進位 MD5 字串，再透過 `x-auth-key` 或註冊／改密碼的 `password` 欄位送出。

為了與原生用戶端 100% 相容、同時避免伺服器直接明存無鹽 MD5：

- 註冊（`POST /users/create`）與改密碼（`PUT /users/password`）皆會以 `crypto.getRandomValues` 產生獨立的 **16-byte 隨機 salt**。
- 使用 Cloudflare Workers Web Crypto 的 **`PBKDF2` + `SHA-256`（100,000 次迭代、256-bit 輸出）** 對用戶端傳來的 key 再次雜湊後才寫入 D1。
- 驗證時使用 **`crypto.subtle.timingSafeEqual`** 進行常數時間比對，降低 timing attack 風險。
- 改密碼與刪除帳號均以原子條件（`WHERE` / `D1.batch` + `FOREIGN KEY ... ON DELETE CASCADE`）防止併發競態條件與殘留進度資料。

> 注意：因伺服器對收到的 MD5 再雜湊儲存，無法直接匯入官方 Redis 明文 MD5 資料庫，但對所有 KOReader 用戶端的網路協定完全一致。

---

## 本機開發與測試

需求：Node.js v22+、`pnpm`

```bash
# 安裝相依套件
pnpm install

# 建立本機開發環境變數（可依需求調整 ENABLE_USER_REGISTRATION）
cp .dev.vars.example .dev.vars

# 套用 D1 schema 到本地開發資料庫
pnpm run db:migrate:local

# 啟動本地 Worker 開發伺服器
pnpm run dev
```

執行型別檢查與自動化測試（會啟動真實本地 `workerd` + D1 並自動套用 `migrations/0001_init.sql`）：

```bash
pnpm run typecheck
pnpm test
```

---

## 部署到 Cloudflare Workers + D1

### 1. 建立 D1 資料庫

```bash
pnpm exec wrangler d1 create koreader-sync-db
```

複製指令輸出的 `database_id`，填入 [wrangler.jsonc](./wrangler.jsonc) 中 `d1_databases[0].database_id`（取代原本的 `00000000-0000-0000-0000-000000000000`）。

### 2. 套用資料庫 Migration（遠端）

```bash
pnpm run db:migrate:remote
```

### 3. 設定註冊開關並部署

在 [wrangler.jsonc](./wrangler.jsonc) 的 `vars.ENABLE_USER_REGISTRATION` 控制是否開放註冊（只有 `"true"` 或 `"1"` 會開放）：

- 初次建立自己的帳號時保持 `"true"`
- 部署 Worker：

```bash
pnpm run deploy
```

### 4. 驗證伺服器

```bash
curl -i -H "Accept: application/vnd.koreader.v1+json" https://<你的-worker-網址>/healthcheck
```

預期回傳 `HTTP/2 200` 與 `{"state":"OK"}`。

### 5. 關閉公開註冊（強烈建議）

用 KOReader 註冊完成所有個人帳號後，將 [wrangler.jsonc](./wrangler.jsonc) 的 `ENABLE_USER_REGISTRATION` 改為 `"false"`，並再次執行：

```bash
pnpm run deploy
```

既有帳號登入、密碼修改、進度同步與刪除帳號皆不受影響，但任何新的 `POST /users/create` 都會回傳 `402`（`code: 2005`）。

---

## KOReader 端設定方式

1. 開啟 KOReader，進入 **Tools（工具）→ Progress sync（進度同步）**。
2. 點選 **Custom sync server（自訂同步伺服器）**，填入你的 Worker 網址（例如 `https://sync.example.com`，不需加上尾端斜線或版本路徑）。
3. 點選 **Register / Login（註冊／登入）**，輸入使用者名稱與密碼。
4. 確認所有裝置的 **Document matching method（文件比對方式）** 設定一致（預設皆為 Binary / 檔案內容 Partial MD5），否則不同裝置會產生不同的 `document` hash 而無法互相同步。

---

## 重要提醒：Cloudflare 自訂網域 WAF / Bot Fight Mode

如果你將這個 Worker 綁定到 Cloudflare **自訂網域（Custom Domain）**，KOReader 內建的 Lua HTTP client 不會執行 JavaScript challenge，也常被 Cloudflare 的機器人防護誤判。

請務必到 Cloudflare Dashboard → **Security → WAF → Custom rules（或 Skip rules）**，為你的同步網域路徑設定跳過（Skip）規則：

- **條件**：`Hostname` 等於你的同步網域，且 `URI Path` 符合 `/healthcheck`、`/users/*` 或 `/syncs/*`
- **動作**：`Skip`
  - 勾選跳過 **All remaining custom rules**（如適用）
  - 勾選跳過 **Super Bot Fight Mode / Bot Fight Mode**（視方案而定；若免費方案的 Bot Fight Mode 無法以 WAF 規則跳過，請關閉該網域的 Bot Fight Mode 或改用獨立 `*.workers.dev` 子網域）
  - 勾選跳過 **Managed Challenge / Browser Integrity Check / Security Level**

若未設定跳過，KOReader 端通常會看到 HTTP `403` HTML 挑戰頁或同步失敗錯誤。
