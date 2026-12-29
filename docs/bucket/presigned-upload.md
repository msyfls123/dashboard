# Bucket Presigned URL 直传技术方案

- 状态：方案设计（未实现）
- 目标：把 Bucket 上传链路从「浏览器 → Astro Actions → Worker → R2」改为「Astro Actions 签发临时凭证，浏览器直传 R2」
- 相关代码：
  - `src/actions/upload.ts`
  - `src/components/bucket/SingleUpload.tsx`
  - `src/components/bucket/MultipartUpload.tsx`
  - `src/components/bucket/directories-context.tsx`

---

## 1. 背景与现状

当前上传流程：

1. 浏览器在 `SingleUpload` 中切片文件（5MB 一片）。
2. 每个分片以 `FormData` 提交到 `upload.part` Astro Action。
3. Worker 解析 FormData，再调用 `env.bucket.uploadPart` 上传到 R2。
4. `upload.create` / `upload.complete` / `upload.abort` 通过 R2 Workers Binding 完成。

存在的问题：

- 大文件的所有字节都要经过 Worker：受 Worker 请求体大小、内存、CPU 和超时限制，成本与延迟都高。
- 当前 `astro.config.mjs` 的 `actionBodySizeLimit` 是 20MB，限制了单次 Action 请求体。
- 小文件已经优化为单次 `upload.put`（1 次 Class A），否则 multipart 小文件会消耗 `create + uploadPart + complete` 3 次 Class A。
- Worker 目前承担了文件数据传输，而直传后 Worker 只处理少量 JSON 元数据请求。

新方案目标：

- Astro Actions 负责登录态校验、权限校验、key 校验、生成临时上传凭证。
- 浏览器使用 presigned URL 直接 `PUT` 文件到 R2 S3 endpoint。
- 保持现有页面上传交互：选择/拖拽文件、目录选择、进度、失败重试、删除、完成后刷新目录提示。
- 尽量减少 R2 Class A/B 操作。

---

## 2. 需要准备的 Secret 与配置

### 2.1 Cloudflare R2 凭据

需要在 Worker 环境中新增：

| 变量 | 类型 | 说明 |
| --- | --- | --- |
| `R2_ACCOUNT_ID` | Secret / Var | Cloudflare Account ID，用于拼接 `https://<account_id>.r2.cloudflarestorage.com` |
| `R2_ACCESS_KEY_ID` | Secret | R2 API Token 的 Access Key ID |
| `R2_SECRET_ACCESS_KEY` | Secret | R2 API Token 的 Secret Access Key |
| `R2_BUCKET_NAME` | Var | R2 bucket 名称，当前为 `common` |

建议使用独立的 `R2_*` 前缀，不要在 Worker 中复用泛化的 `ACCESS_KEY_ID` / `SECRET_ACCESS_KEY`，避免与现有配置语义混淆。

需要更新：

- `wrangler.jsonc` 的 `secrets.required`
- `.dev.vars.example`
- 部署环境 Secrets（`wrangler secret put` 或 Cloudflare Dashboard）

本地开发注意：presigned URL 指向的是真实 R2 S3 endpoint（不是 Miniflare 的本地 `env.bucket` 模拟），因此本地联调会向真实 bucket 上传。建议：

- 为开发环境单独创建一个 bucket，或
- 在 `.dev.vars` 使用单独的 `R2_BUCKET_NAME` / 测试 token，或
- 明确定义本地开发只做签名结果单测，真实直传仅在 preview/production 验证。

### 2.2 Bucket CORS

浏览器直传需要给 bucket 配置 CORS，且不能简单使用 `*`（建议明确列出站点 origin）：

```json
[
  {
    "AllowedOrigins": [
      "https://<dashboard-production-origin>",
      "http://localhost:4323"
    ],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-Type", "Content-MD5", "If-None-Match"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

要点：

- 需要 `PUT`，因为单文件直传和分片上传都是 `PUT` 到 presigned URL。
- 浏览器需要读取响应头 `ETag`，用于 multipart `CompleteMultipartUpload`，所以必须配置 `ExposeHeaders: ["ETag"]`。
- 浏览器发起带 `Content-Type` 的 PUT 时会产生 CORS 预检请求，需要允许 `Content-Type`。
- 如果后续使用 `If-None-Match` 防覆盖，需要允许该请求头并参与签名。
- 如果采用浏览器直接调用 S3 `POST ?uploads` / `POST ?uploadId=`（不推荐，见下文），还需要暴露更多 XML 相关头部；本方案推荐 create/complete/abort 由 Worker 调用。

### 2.3 R2 Lifecycle（强烈建议）

配置 R2 bucket 的生命周期规则：

- Abort incomplete multipart uploads after 1 day（或更短）。

原因：

- 用户关闭页面、网络中断或浏览器崩溃时，浏览器无法保证调用 abort。
- 未完成的 multipart 分片会占用存储并产生费用。
- `upload.abort` 仍然保留用于主动清理和失败快速回收。

---

## 3. 总体架构

```text
浏览器 (React)                         Worker / Astro Actions                  Cloudflare R2
     |                                         |                                    |
     |-- upload.presignPut (JSON) ------------>| requireUser + key/size 校验         |
     |                                         | SigV4 生成 presigned PUT URL        |
     |<---------------- { url, headers } ------|                                    |
     |                                                                              |
     |-- PUT file (直接到 S3 endpoint) -------------------------------------------->|
     |<------------------------------------------------------------ 200 + ETag -----|
     |                                                                              |
     |  小文件完成：Done                                                            |
     |                                                                              |
     |-- upload.createMultipart (JSON) ------->| requireUser + key 校验              |
     |                                         | 签名调用 CreateMultipartUpload ---->|
     |<------------- { uploadId, partSize, ...}|<---------------------------- uploadId|
     |                                                                              |
     |-- upload.presignParts (JSON) ---------->| 校验上传会话 + SigV4 presign         |
     |<---------------- [{ partNumber, url }] -|                                    |
     |                                                                              |
     |-- PUT part N (直接到 S3 endpoint) ------------------------------------------->|
     |<------------------------------------------------------------ 200 + ETag -----|
     |   (并发 3，失败重试/重新 presign)                                              |
     |                                                                              |
     |-- upload.completeMultipart (JSON) ----->| requireUser + 校验 part 列表         |
     |                                         | 签名调用 CompleteMultipartUpload --->|
     |<------------- { key, etag } ------------|<---------------------------- 200 ----|
     |                                                                              |
     |  失败/取消：upload.abortMultipart ----->| 签名调用 AbortMultipartUpload ----->|
```

设计决策：

1. **单文件上传 ≤ 阈值**：使用一次 presigned PUT，1 次 Class A。
2. **大文件**：使用 multipart：
   - `CreateMultipartUpload` 由 Worker 通过签名 S3 API 完成；
   - `UploadPart` 由浏览器用 presigned URL 直传；
   - `CompleteMultipartUpload` 由 Worker 通过签名 S3 API 完成；
   - `AbortMultipartUpload` 由 Worker 通过签名 S3 API 完成。
3. **不推荐**让浏览器直接调用 `CreateMultipartUpload` / `CompleteMultipartUpload` 的 presigned URL，原因：
   - 需要浏览器解析 S3 XML 响应并处理 CORS 暴露的 XML 头；
   - 增加前端逻辑复杂度；
   - Worker 完成 create/complete/abort 只传递很小的 XML/JSON，不传输文件 body，不会带来带宽成本；
   - 权限校验、参数校验、错误信息统一在 Worker 侧处理。
4. **保留 Workers Binding `env.bucket`** 用于 `list` / `directories` / `exists` / `move` / `rename`，这些操作不走 S3 API，不需要新增 S3 签名请求逻辑。
5. multipart 的 `uploadId` 创建和完成都使用 S3 API（与 presigned UploadPart URL 使用同一套 S3 协议）。不要假设 Workers Binding `createMultipartUpload` 生成的 `uploadId` 一定能直接用于 S3 API presign，需统一协议来源。

---

## 4. 服务端设计

### 4.1 S3 / SigV4 工具模块

建议新增 `src/lib/r2-s3.ts`，职责：

- 构造 S3 endpoint：`https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
- 构造对象 URL：`/${bucketName}/${encodedKey}`
  - 注意 key 可以包含中文、空格、`+`、`%`、`/`，必须按 S3 RFC3986 规则做路径编码（保留 `/` 作为路径分隔，逐段编码）。
  - 签名 URL 的 path、query 编码必须与实际请求完全一致，否则会出现 `SignatureDoesNotMatch`。
- SigV4 参数：
  - `region`: `auto`
  - `service`: `s3`
  - `X-Amz-Algorithm`: `AWS4-HMAC-SHA256`
  - `X-Amz-Credential`: `${accessKeyId}/${date}/auto/s3/aws4_request`
  - `X-Amz-Date`: UTC `yyyyMMdd'T'HHmmss'Z'`
  - `X-Amz-Expires`: 秒数（单文件上传建议 300s，分片 URL 建议 600s）
  - `X-Amz-SignedHeaders`
  - `X-Amz-Signature`
- 使用 WebCrypto `crypto.subtle` 实现 HMAC-SHA256（无需 Node `crypto`），或者引入轻量依赖 `aws4fetch` 统一处理（如果选择引入，需要确认其 presign 能力满足 query/header 约束）。
- 提供两类能力：
  1. `presignR2Url({ method, key, query, headers, expiresIn })`：用于返回给浏览器的 PUT URL。
  2. `signedR2Fetch({ method, key, query, body, headers })`：用于 Worker 内部的 S3 API：
     - CreateMultipartUpload：`POST /key?uploads`
     - CompleteMultipartUpload：`POST /key?uploadId=<uploadId>`，body 为 XML
     - AbortMultipartUpload：`DELETE /key?uploadId=<uploadId>`

签名注意事项：

- 浏览器直传无法预先计算文件整块 SHA256，presigned PUT 使用 `UNSIGNED-PAYLOAD`（需用 R2 S3 endpoint 实测确认兼容；如果不兼容，调整为仅签名 `host`，body 不做 payload hash 校验，并记录实测结果）。
- 如果 `Content-Type` 参与签名，浏览器必须发送完全一致的 `Content-Type`，否则签名失败；值由 Worker 根据用户文件类型写入返回的 `headers` 中，前端不要自行修改。
- multipart 的 `UploadPart` 需要签入 query 参数：`partNumber`、`uploadId`。
- Worker 内部调用 create/complete/abort 需要带 `x-amz-content-sha256` 头，并对 XML body 计算真实 SHA256。

### 4.2 Actions 设计

所有上传相关 Action 必须加 `requireUser(context)`，未登录直接返回 `UNAUTHORIZED`。这是当前实现需要顺手修复的安全缺口。

#### A. `upload.presignPut`（小文件单次上传）

输入：

```ts
{
  key: string;        // 完整 R2 key，例如 "default/123.txt"
  contentType: string;
  size: number;
}
```

输出：

```ts
{
  url: string;
  method: "PUT";
  headers: { "Content-Type": string };
  expiresAt: number;  // 毫秒时间戳，用于前端提示/重试
}
```

校验：

- `requireUser`
- key 不能为空、不能以 `/` 开头/结尾、长度 ≤ 1024
- 目录深度校验：沿用当前 bucket 规则（最多一级，例如 `default/file.pdf`，不允许 `default/sub/file.pdf`）
- `size` 必须为正数，并受单文件大小上限限制（建议服务端配置上限）
- `contentType` 做基础清理，禁止换行/控制字符
- 默认禁止 silent overwrite：
  - 方案一：presign 时签名 `If-None-Match: *`（浏览器 PUT 需要带该 header，CORS 需允许），已存在时返回 412；
  - 方案二：UI 允许覆盖时使用普通 PUT，存在时覆盖。
  - 需确认当前产品预期（当前 `upload.put` 是覆盖语义）。建议默认保留覆盖语义，或在 UI 上显式提示覆盖。

#### B. `upload.createMultipart`

输入：

```ts
{
  key: string;
  contentType: string;
  size: number;
}
```

输出：

```ts
{
  uploadId: string;
  partSize: number;      // 每个分片字节数
  partCount: number;
  uploadToken: string;   // 可选但推荐：HMAC 签名的上传会话令牌，见 4.3
  expiresAt?: number;
}
```

实现：

- `requireUser` + key/size 校验
- 计算分片策略：
  - 最小分片 5MiB（R2/S3 multipart 要求，最后一片可小于 5MiB）
  - 默认分片建议 16MiB（可配置），既减少 `UploadPart` Class A 次数，也避免单 part 过大导致移动端失败成本高
  - 保证 `partCount <= 10000`；如果文件过大，自动增大分片
- Worker 使用 S3 API 调用 CreateMultipartUpload（带 `Content-Type` metadata）
- 返回 uploadId 等信息

#### C. `upload.presignParts`

输入：

```ts
{
  key: string;
  uploadId: string;
  partNumbers: number[]; // 一次最多批量 20~100 个，减少 Action 调用次数
  uploadToken?: string;  // 如果启用上传会话校验
}
```

输出：

```ts
Array<{
  partNumber: number;
  url: string;
  method: "PUT";
  expiresAt: number;
}>
```

实现：

- `requireUser` + key/uploadId/partNumber 范围校验
- 校验 `uploadToken`（若启用）与 key/uploadId/userId 绑定
- 生成每个 part 的 presigned PUT URL：
  - path：`/${bucket}/${encodedKey}`
  - query：`partNumber=N&uploadId=...&X-Amz-...`
  - 过期时间建议 10 分钟
- 不在一次返回中预先签所有 part，避免大文件一次返回几百个 URL 且部分 URL 在上传开始前就过期；前端按批次/按窗口请求。

#### D. `upload.completeMultipart`

输入：

```ts
{
  key: string;
  uploadId: string;
  parts: Array<{ partNumber: number; etag: string }>;
  uploadToken?: string;
}
```

输出：

```ts
{
  key: string;
  etag: string;
}
```

实现：

- `requireUser` + key/uploadId 校验
- 校验 part 列表：非空、partNumber 去重、顺序稳定、数量与预期一致（若启用 uploadToken 中的 partCount，则校验）
- 按 `partNumber` 排序，构造 CompleteMultipartUpload XML
- 通过签名 S3 fetch 提交
- 成功后返回最终 key/etag
- 失败时不要吞掉错误，前端需要收到明确原因；可提示重新上传/重试

#### E. `upload.abortMultipart`

输入：

```ts
{
  key: string;
  uploadId: string;
  uploadToken?: string;
}
```

实现：

- `requireUser` + key/uploadId 校验
- 签名调用 AbortMultipartUpload
- abort 失败不必阻塞 UI（尤其页面卸载场景），但应记录日志

#### F. 旧 Action 处理

现有 `upload.create` / `upload.part` / `upload.complete` / `upload.abort` / `upload.put` 在迁移期间可以：

- 先保留（兼容旧前端），新前端切换到 presign 流程并验证通过后再删除；
- 或者通过运行时开关/分支同时保留一个 release 周期。

最终建议移除 Worker 传输文件 body 的 `upload.part` / `upload.put`（FormData 接收文件），避免留下绕过 presign 的大文件上传路径和高成本风险。

### 4.3 上传会话与防滥用（建议）

如果只依赖 `requireUser` + key 校验，有两点需要评估：

- 任意登录用户都可以为任意合法 key 申请 presign（与当前上传能力一致，但如果未来 bucket 有权限分级需扩展 ACL）。
- multipart 的 `uploadId` / `partNumber` 可以组合成签名 URL；需要防止用户拿到别人的 uploadId 后继续上传 part。

可选但推荐的加固：

- `createMultipart` 生成一个 `uploadToken`：
  - HMAC-SHA256（由 Worker secret 派生）签名 payload：`{ userId, key, uploadId, partCount, partSize, exp }`
  - `presignParts` / `completeMultipart` / `abortMultipart` 校验 token 的 userId、key、uploadId、exp。
- 不引入 KV/D1 表，保持无状态；token 较短，随 Action 请求 JSON 传输。
- 如果未来需要真正确认某个 uploadId 仍存在，可以在 Worker 侧使用 ListParts（注意：这会增加 R2 操作成本，不建议每个 part 都调用）。

---

## 5. 前端设计

### 5.1 上传策略

在 `src/components/bucket/SingleUpload.tsx` 中按文件大小选择：

| 条件 | 流程 |
| --- | --- |
| `file.size <= SINGLE_PUT_THRESHOLD`（建议 32~64MiB，可配置） | 调 `upload.presignPut` → `fetch(url, PUT, body=file)` → 成功 |
| 大于阈值 | `upload.createMultipart` → 分片并发直传 → `upload.completeMultipart` |

说明：

- 阈值越小，越快进入可重试/可断点式分片流程；阈值越大，小文件 Class A 越省。建议先设 32MiB，后续根据实际文件分布调整。
- 单文件 PUT 没有分片级别的进度和重试；文件较大时选择 multipart 更稳妥。
- 分片大小服务端返回，前端不要硬编码；但前端需要缓存 `partSize`、`partCount`、`uploadId`、`uploadToken`。

### 5.2 浏览器直传请求

- 使用 `fetch(presignedUrl, { method: "PUT", body: blobPart, headers })`。
- 不要设置 `Content-Type` 以外的额外请求头，除非 presign 签名时明确允许；不要修改 Worker 返回的 `headers`。
- 对 `fetch` 响应检查 `response.ok`，并读取 `response.headers.get("ETag")`。
  - 如果 `ETag` 为 `null`，说明 CORS `ExposeHeaders` 未配置或 R2 未暴露，必须报错并提示配置问题。
  - `ETag` 在 CompleteMultipartUpload XML 中的引号格式需要统一处理（保留/补齐引号，具体以 R2 实测为准）。
- 错误处理：
  - `403` / URL 过期：重新调用 `upload.presignParts` 获取新 URL 后重试一次；
  - 网络错误：同一 part 重试 2~3 次（带退避）；
  - 4xx 非重试错误：终止上传并调用 `upload.abortMultipart`；
  - 用户删除/取消：使用 `AbortController.abort()` 中止正在进行的 fetch，并调用 abort action。
- 并发：建议保持 3 并发（当前 `MAX_CONCURRENT_PARTS = 3`），每个 part 独立重试；不要一次性启动所有 part 请求。

### 5.3 状态与 UI

`SingleUpload` 的状态机保持：

- `Idle` → `Created`（multipart 创建成功）/ 直接 `Uploading`
- `Uploading` → `Completed` / `Error` / `Aborted`
- 进度从按分片计数更新为按已上传字节数或已完成分片数/总分片数展示
- 删除按钮在 `Uploading` 时建议变为「取消」，点击取消执行 abort；已完成状态保持删除
- 上传完成后继续调用 `notifyPrefixUsed(prefix)` 刷新目录下拉缓存（与现有一致）

### 5.4 完成后的列表刷新

当前上传完成只刷新目录集合，不自动刷新 BucketList 列表。直传后行为保持一致；如果需要自动刷新列表，建议通过 `directories-context` 或事件通知 `BucketList` 重新拉取当前目录（会增加一次 Class A `list`，按需开启）。

---

## 6. 错误与重试策略

| 场景 | 前端行为 | 服务端/运维处理 |
| --- | --- | --- |
| 未登录 / session 过期 | 提示重新登录，不继续上传 | Action 返回 `UNAUTHORIZED` |
| key 非法 / 目录层级过深 | 上传前/创建失败提示错误 | Action 返回 `BAD_REQUEST` |
| presign URL 过期（403） | 重新 presign 该 part 或单文件并重试一次 | 返回新 URL；TTL 设 5~15 分钟 |
| part 上传网络失败 | part 级重试 2~3 次 | 无 R2 状态变化，失败后 abort |
| complete 失败 | 保留 uploadId，允许用户重试或 abort | 排查 XML/ETag/part 列表 |
| 用户关闭页面/崩溃 | 无法保证 abort | R2 lifecycle 自动 abort 未完成分片 |
| 目标文件已存在 | 根据覆盖策略提示冲突或覆盖 | 单文件可用 `If-None-Match`；multipart 在 create 前 `head` 检查或 UI 确认 |

日志与可观测性：

- 记录 `userId`、`key`、`uploadId`、`partNumber`、错误 code/message。
- **不要记录完整的 presigned URL**（URL 内含签名，日志泄露可被利用至过期前）。
- 不记录 Access Key / Secret。

---

## 7. 成本分析（R2 Class A / Class B）

R2 计费关键点：

- Class A：`PutObject`、`CopyObject`、`ListObjects`、`CreateMultipartUpload`、`UploadPart`、`CompleteMultipartUpload`、`AbortMultipartUpload` 等。
- Class B：`GetObject`、`HeadObject` 等。
- 当前免费额度：Class A 100 万次/月，Class B 1000 万次/月（以 Cloudflare 当前价格页面为准）。

直传后的操作数：

| 操作 | 当前 | 直传方案 |
| --- | --- | --- |
| ≤ 阈值小文件 | 当前已是 1 次 `put`（Class A）；若走 multipart 是 3 次 Class A | 1 次 `PutObject`（Class A） |
| 大文件 multipart | create(1A) + N × uploadPart(N A) + complete(1A) + 失败 abort(1A) | 同样 create(1A) + N × UploadPart(N A) + complete(1A) + abort(1A)；但文件字节不再经过 Worker |
| 分片数量 | 5MiB 一片 | 建议 16MiB 一片，N 减少约 3 倍 |
| Worker 流量 | 全量文件经过 Worker | 仅少量 JSON/XML |
| 未完成分片 | 失败时调 abort | 主动 abort + lifecycle 兜底 |

因此直传的核心收益是：

- 消除 Worker 请求体限制和带宽/内存成本；
- 降低大文件分片数量（通过调整 partSize）；
- 小文件保持 1 次 Class A；
- presign 生成是 Worker CPU/请求成本，不是 R2 Class A。

避免额外 Class A 的建议：

- `presignParts` 一次批量签多个 part URL，减少 Action 请求，但不增加 R2 操作。
- 不在每个 part 上传前调用 `HeadObject` 或 `ListParts`。
- `completeMultipart` 不需要再 `head` 目标文件（除非产品要求严格防覆盖）。
- 保留现有 `directories` 缓存、默认目录缓存和列表分页优化。

---

## 8. 安全清单

- 所有新 Action 都 `requireUser`。
- 严格校验 `key`：
  - 非空、长度上限；
  - 不允许空文件名、尾部斜杠、目录层级超过现有规则；
  - 保留中文、空格等合法字符，但签名时使用正确的 RFC3986 编码；
  - 拒绝控制字符/协议头注入字符（`\r\n`）。
- 每个 presigned URL：
  - 只签一个 method（`PUT`）；
  - 只签一个 key + （multipart 时）一个 partNumber/uploadId；
  - 短 TTL（建议 5~15 分钟）；
  - 不在 URL 之外暴露长期凭证。
- 禁止向浏览器返回 Account ID 之外任何 secret；Account ID/token 只存在 Worker environment。
- 防止覆盖：按产品需求选择：
  - 允许覆盖：明确 UI 提示；或
  - 禁止覆盖：单文件使用 `If-None-Match: *`，multipart 在 create 前检查（注意并发竞争）并在 UI 先提示。
- CORS origin 使用白名单，不用 `*`；限制 AllowedHeaders，只允许签名需要的头。
- 不对 presigned URL 打印日志。
- 上传目录权限：目前只限制一级目录；如果未来有用户级目录/ACL，应在 `createMultipart`、`presignPut`、`complete` 统一校验用户对 prefix 的写权限。

---

## 9. 实施步骤

1. **准备 R2 S3 凭据与配置**
   - 创建/确认 R2 API Token（Object Read & Write，限定 bucket）
   - 增加 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_BUCKET_NAME`
   - 更新 `.dev.vars.example`、`wrangler.jsonc` secrets、部署 Secrets
2. **配置 R2 CORS + Lifecycle**
   - 允许站点 origin + localhost:4323
   - `ExposeHeaders: ["ETag"]`
   - Abort incomplete multipart uploads after 1 day
3. **实现 `src/lib/r2-s3.ts`**
   - SigV4 presign + signed fetch
   - 单元测试固定时间/固定 key 的 canonical request 与 signature（可对照已知签名向量）
   - 重点测试中文、空格、`+`、`%`、多级 key 编码
4. **实现新 Actions**
   - `upload.presignPut`
   - `upload.createMultipart`
   - `upload.presignParts`
   - `upload.completeMultipart`
   - `upload.abortMultipart`
   - 统一 `requireUser` + key/大小校验 + 错误码
5. **改造前端**
   - `SingleUpload` 按阈值选择单 PUT / multipart
   - partSize 使用服务端返回值；并发 3；重试与重新 presign
   - 读取 ETag 并完成/终止上传
   - 取消上传时 abort；更新 Item 进度展示
6. **迁移与清理**
   - 保留旧 actions 灰度一个版本后删除表单上传路径
   - 更新文档与 `.dev.vars.example`
7. **验证**
   - 先使用独立测试 bucket 在 preview 环境验证实际 CORS 和直传
   - 再切换生产 bucket

---

## 10. 验证清单

- [ ] 小文件（≤ 阈值）直传成功，浏览器 Network 中请求为 `PUT https://<account>.r2.cloudflarestorage.com/...`，Worker 日志无文件 body。
- [ ] 大文件 multipart：create → 并发 3 part PUT → complete 成功，CDN 下载内容校验一致。
- [ ] 中文、空格、`+`、`%` 文件名上传成功（验证 URL 编码与签名）。
- [ ] 分片失败自动重试；presigned URL 过期后重新 presign 重试。
- [ ] 取消/删除上传会 abort；中断页面后 lifecycle 能清理未完成上传。
- [ ] 未登录调用 action 返回 401。
- [ ] 非法 key（深层目录、空名、`\r\n`）被服务端拒绝。
- [ ] CORS 预检通过，`ETag` 可读；缺失 CORS 时有明确错误提示。
- [ ] 目标文件冲突行为符合产品预期（覆盖或拒绝）。
- [ ] 上传完成后目录列表/缓存正常刷新，BucketList 仍能 list/rename/move/delete。
- [ ] R2 Class A 操作数符合预期：小文件 1 次，大文件 N+2 次（+失败 abort 1 次）。

---

## 11. 待确认问题

1. **生产站点 origin**：Bucket 页面实际部署域名是什么（例如 `https://cf.ebichu.cc` 或其他）？CORS 白名单需要准确值。
2. **是否允许覆盖已有同名文件**：保持当前覆盖语义，还是默认拒绝并要求 UI 确认？
3. **单文件直传阈值与分片大小**：建议 `SINGLE_PUT_THRESHOLD = 32MiB`、`PART_SIZE = 16MiB`，是否接受？
4. **是否引入上传会话 token**：是否需要 HMAC `uploadToken` 做强一致校验，还是先依赖 login + key 校验？
5. **开发环境 R2 策略**：本地 dev 是否允许直传真实 `common` bucket（需配置 localhost CORS），还是必须使用单独测试 bucket？
6. **是否自动刷新 BucketList**：上传完成后是否需要自动重拉当前列表，还是保持现有手动 Refresh？
