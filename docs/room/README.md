# CallRoom 设计文档

- 状态：Phase A + Phase B + Phase C（房间元数据、列表、加入、分享、Durable Object 在线成员与聊天、WebRTC 音视频、自适应分辨率/TURN 策略）已实现；Phase D 已补充 fixtures 契约测试、真实 Worker 集成契约测试、GitHub Actions 校验与部署流水线
- 目标：在 dashboard 中提供基于 Cloudflare Durable Object 的多人 WebRTC 房间，支持房间创建/加入、密码校验、链接分享、视频通话、文字聊天、管理员机制与自动关闭。
- 相关文档：[信令协议](./signaling-protocol.md) · [实现核对](./implementation-audit.md) · [Rust 客户端接入方案](./rust-client-integration.md) · [共享协议 schema](./protocol/v1/room-protocol.schema.json)

---

## 1. 需求范围

1. 用户在 `/room` 列表页创建 CallRoom
   - 设置房间名
   - 设置容纳人数：最低 2，最高 4，创建者自己算 1 人
   - 设置密码：可选
   - 房间信息持久化到 `misc` 数据库的 `ROOM_DB`
   - 创建者自动成为管理员
2. `/room` 列表展示进行中的房间
   - 其他用户点击加入
   - 有密码的房间进入时需要验证
   - 已加入的用户可以分享房间链接
   - 分享链接可以直接携带密码
   - 点击链接时先判断登录，未登录跳转 `login.ebichu.cc`，登录后回到原 room 链接
3. 进入 `/room/:id` 后
   - 调用现有 `GET /api/turn-credentials` 获取 TURN 凭据
   - 前端创建 `RTCPeerConnection` 实现 WebRTC 连接
4. 房间内能力
   - 开启/关闭自己的摄像头视频
   - 文字聊天
5. 房间生命周期与管理
   - 所有用户退出（包括直接关闭网页）后房间自动关闭
   - 管理员可以主动关闭房间
   - 管理员可以指定任意参与人成为管理员
   - 管理员退出时，按进入顺序选择最先进入的当前成员成为管理员

---

## 2. 现有基础设施

已经具备、可直接复用的部分：

| 能力 | 现状 |
| --- | --- |
| 鉴权 | `@ebichu-cc/auth@0.1.7`，Astro 中间件支持共享 Cookie 与 `Authorization: Bearer <token>` |
| 登录跳转 | `src/lib/login.ts` 的 `buildLoginHref(returnTo)` |
| D1 绑定 | `wrangler.jsonc` 已有 `ROOM_DB` 绑定到 `misc` 数据库，迁移目录 `./migrations/room`，迁移表 `room_migrations` |
| TURN 凭据 | `GET /api/turn-credentials` 已实现，返回 4 小时有效期的 coturn REST API 凭据，要求登录 |
| Worker 入口 | `src/worker.ts` 使用 `@astrojs/cloudflare/entrypoints/server` 的 `fetch`，并已有 `scheduled` |
| 前端 | Astro 7 + React 19 + Tailwind CSS 4 + shadcn（base-vega）组件 |

需要新增的基础设施：

- Cloudflare Durable Object 绑定 `CALL_ROOM`
- `migrations/room/0001_init.sql`
- `src/worker.ts` 导出 `CallRoom` Durable Object 类，并处理 WebSocket 升级路由
- 房间相关 Actions / API / 页面 / React 组件

---

## 3. 整体架构

```text
                        +----------------------+
                        |   /room 列表页        |
                        |  (Astro SSR + React) |
                        +----------+-----------+
                                   |
                                   | 创建 / 加入 / 密码校验
                                   v
+----------------+      +----------------------+      +----------------------+
|  AUTH_DB       |<---->|  Astro Actions / API |----->|  ROOM_DB (misc D1)   |
|  共享会话      |      |  room.create/join    |      |  rooms / participants|
+----------------+      +----------+-----------+      +----------------------+
                                   |
                                   | Durable Object 内部调用
                                   v
                        +----------------------+
                        |  CALL_ROOM DO        |
                        |  每个活跃房间一个实例  |
                        |  - 在线连接/成员       |
                        |  - 管理员与进入顺序    |
                        |  - WebSocket 信令      |
                        |  - 聊天广播            |
                        |  - 自动关闭/超时清理   |
                        +----------+-----------+
                                   ^
                                   | WebSocket 信令
                    +--------------+--------------+
                    |                             |
                    v                             v
              +----------+                  +----------+
              | 浏览器端  |  <--- WebRTC ---> | 其他成员  |
              | React     |   P2P 视频/音频   |           |
              +-----+----+                  +----------+
                    |
                    | GET /api/turn-credentials
                    v
              +--------------------+
              |  coturn / TURN     |
              | turn.ebichu.cc    |
              +--------------------+
```

职责划分：

- **D1 `ROOM_DB`**：房间持久化信息、成员记录、管理员/进入顺序、房间关闭状态；列表页和 SSR 鉴权/权限判断的数据来源。
- **Durable Object `CallRoom`**：每个房间一个实例，负责在线 WebSocket 连接、实时成员状态、容量控制、管理员变更、聊天广播、信令转发、断线宽限与自动关闭。
- **客户端**：通过 WebSocket 与 DO 交换信令和聊天；通过 WebRTC 网格连接传输音视频；通过 `/api/turn-credentials` 获取 TURN 凭据。

---

## 4. D1 数据模型

迁移文件：`migrations/room/0001_init.sql`

```sql
CREATE TABLE IF NOT EXISTS rooms (
  id               TEXT PRIMARY KEY,              -- 随机 URL-safe 短 ID
  name             TEXT NOT NULL,
  max_participants INTEGER NOT NULL
                   CHECK (max_participants BETWEEN 2 AND 4),
  password_hash    TEXT,                          -- 可选；PBKDF2 哈希
  password_salt    TEXT,                          -- 与 password_hash 配对
  created_by       TEXT NOT NULL,                 -- 创建者 user_id
  admin_user_id    TEXT NOT NULL,                 -- 当前管理员 user_id
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'closed')),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  closed_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_rooms_status_created
  ON rooms (status, created_at DESC);

CREATE TABLE IF NOT EXISTS room_participants (
  room_id    TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  email      TEXT NOT NULL,                       -- 房间内展示用快照
  role       TEXT NOT NULL DEFAULT 'member'
             CHECK (role IN ('admin', 'member')),
  join_order INTEGER NOT NULL,                    -- 进入顺序，从 1 开始递增
  joined_at  TEXT NOT NULL,
  left_at    TEXT,                                -- NULL 表示仍在房间中
  PRIMARY KEY (room_id, user_id),
  UNIQUE (room_id, join_order)
);

CREATE INDEX IF NOT EXISTS idx_room_participants_room_order
  ON room_participants (room_id, join_order);

CREATE INDEX IF NOT EXISTS idx_room_participants_user_active
  ON room_participants (user_id, left_at);
```

### 4.1 字段约定

- `rooms.id`：建议使用 12 位 URL-safe 随机字符串（`crypto.getRandomValues` + base64url/自定义字母表），碰撞时重试；便于分享链接，避免自增 ID。
- `max_participants`：服务端强制校验 `2..4`，创建者占用 1 个名额。
- 密码：
  - 不存明文。
  - 复用 `@ebichu-cc/auth` 的 `createSalt` / `hashPassword` / `verifyPassword`（PBKDF2-SHA256，迭代次数写入哈希字符串）。
  - 前端只在加入/分享时持有明文密码，不写回 D1。
  - 管理员可在房间页「重置密码 / 移除密码」（`room.resetPassword`）；创建者忘密码时自己仍可免密进入（活跃 participant），重置后重新分享即可。
- `admin_user_id`：当前管理员，同一时间只有一个管理员。
- `join_order`：首次成功加入房间时分配递增序号；重连复用原 participant 记录，不改变顺序。
- `left_at`：成员离开/被移除时写入；当前在线成员以 `left_at IS NULL` 为准。
- 房间关闭后 `status = 'closed'`，列表页不再展示。

### 4.2 房间统计

`/room` 列表页展示房间时可使用：

- 房间名
- 创建者（email 或本地部分）
- 人数上限 / 当前已占用人数
- 是否需要密码
- 创建时间
- 进入房间按钮

当前已占用人数 = `room_participants` 中 `left_at IS NULL` 的数量。DO 在成员加入/离开时同步更新 D1。

---

## 5. 房间创建流程

### 5.1 创建入口

`/room` 页面顶部提供创建表单：

- 房间名：必填，去除首尾空白，限制长度（例如 1–50 字符）
- 容纳人数：shadcn Select / 原生选择，选项 2 / 3 / 4（创建者算 1 人）
- 密码：可选；为空表示无密码；非空时限制长度（例如 4–64 字符）

提交调用 Astro Action：`room.create`。

### 5.2 服务端创建逻辑

1. 校验登录态（`context.locals.user`），未登录返回 `UNAUTHORIZED`。
2. 校验输入：
   - 房间名长度
   - `maxParticipants` 为 2–4 的整数
   - 密码可选；有密码时生成 salt + PBKDF2 hash
   - 限制同一用户创建频率 / 活跃房间数量（可选，防止滥用）
3. 生成随机 room id；插入 `rooms`：
   - `created_by = admin_user_id = user.id`
   - `status = 'active'`
4. 插入 `room_participants`：
   - 创建者 `role = 'admin'`、`join_order = 1`
   - 创建者即使尚未打开房间 WebSocket，也占用 1 个名额
5. 返回 `roomId`，前端跳转 `/room/:id`（创建者自动进入房间；首次进入时建立 WebSocket/WebRTC）。
6. 可选：创建后初始化对应 DO 实例；也可由首次加入/连接时按需初始化 DO。

### 5.3 房间列表

- 查询 `rooms WHERE status = 'active' ORDER BY created_at DESC`。
- 关联/聚合 `room_participants` 统计当前占用人数（`left_at IS NULL`）。
- 页面需要登录；未登录访问 `/room` 重定向到 `buildLoginHref(Astro.url.href)`。
- 列表可先采用页面刷新/短轮询；后续如需实时更新再加 SSE / WebSocket（非本次必须）。

---

## 6. 加入房间、密码与分享链接

### 6.1 访问 `/room/:id`

服务端页面渲染前：

1. 读取 `Astro.locals.user`；未登录：
   - `return Astro.redirect(buildLoginHref(Astro.url.href))`
   - 保留原始 `/room/:id?password=...` 路径和查询参数，登录后自动回到房间页
2. 查询 `rooms`：
   - 不存在 -> `404` / 提示房间不存在
   - `status = 'closed'` -> 显示「房间已关闭」
3. 如果房间有密码：
   - 查询参数带 `?password=...`：服务端校验密码哈希
     - 正确：渲染房间客户端
     - 错误：显示密码错误并展示密码输入框
   - 未带密码：展示密码输入表单
4. 无密码房间：直接渲染房间客户端

> 也可以让页面始终渲染客户端并由客户端调用 join API 校验密码；页面 SSR 校验的好处是分享链接进入时少一次闪烁。最终实现应保证 **join API 和 WebSocket 侧都做服务端校验**，不能只依赖页面。

### 6.2 加入 API

```http
POST /api/rooms/:id/join
Content-Type: application/json

{ "password": "optional" }
```

鉴权：复用现有中间件，支持 Cookie 或 `Authorization: Bearer <token>`。

处理逻辑：

1. 校验登录态。
2. 查询房间，确认 `status = 'active'`。
3. 如果房间有密码：
   - 请求未带密码 -> `403 { code: "PASSWORD_REQUIRED", error: "..." }`
   - 密码错误 -> `403 { code: "INVALID_PASSWORD", error: "..." }`
   - 使用 `verifyPassword` 常量时间校验
4. 调用 `CALL_ROOM` DO 的加入逻辑（或内部 RPC）：
   - 检查是否是已有 participant：
     - 如果该 `user_id` 已存在且 `left_at IS NULL`，视为重连，复用 `join_order`（不占用新名额）
     - 如果之前离开过，按重新加入处理，分配新的 `join_order`（待确认）
   - 校验容量：当前活跃 participant 数量（含创建者保留位）是否达到 `max_participants`
     - 已满 -> `409 { code: "ROOM_FULL" }`
   - 分配 `join_order`（从 1 开始；创建者已占 1）
   - 写入/更新 D1 `room_participants`
   - 返回 `{ room, participant }`
5. 返回后客户端连接 WebSocket。

### 6.3 分享链接

- 任意已加入用户都可以点击「分享房间」：
  - 无密码房间：`https://dashboard.ebichu.cc/room/:id`
  - 有密码房间：`https://dashboard.ebichu.cc/room/:id?password=<encodeURIComponent(password)>`
- 密码来源：
  - 用户从携带密码的链接进入：客户端可从 URL query 读取
  - 用户手动输入密码加入：加入成功后保留在组件内存和 React state 中，用于生成分享链接
- 分享前可以提示：链接会包含房间密码，请只分享给可信的人。
- 安全注意：
  - URL query 中的密码可能出现在浏览器历史、代理日志、Referer 中。
  - 房间页面建议设置 `Referrer-Policy: no-referrer`，服务端日志避免记录完整 query。
  - 如果后续有更高安全要求，可改为一次性邀请链接或服务端生成短期邀请 token；当前需求按 URL 携带密码实现。

### 6.4 未登录访问分享链接

```text
点击 /room/:id?password=abc
  -> Astro 中间件确认未登录
  -> redirect buildLoginHref("http://localhost:4323/room/:id?password=abc")
  -> 登录完成后回到原链接
  -> 页面校验密码 / 客户端调用 join API
```

登录跳转逻辑直接复用现有 `buildLoginHref` 和 `@ebichu-cc/auth` 共享会话。

---

## 7. Durable Object 设计

### 7.1 绑定与配置

在 `wrangler.jsonc` 中增加：

```jsonc
"durable_objects": {
  "bindings": [
    { "name": "CALL_ROOM", "class_name": "CallRoom" }
  ]
},
"migrations": [
  { "tag": "v1", "new_sqlite_classes": ["CallRoom"] }
]
```

`src/worker.ts` 需要导出 Durable Object 类（类必须从 Worker 入口模块导出）：

```ts
// 规划中的结构
import serverEntry from "@astrojs/cloudflare/entrypoints/server";
import { CallRoom } from "./lib/room/call-room";

export { CallRoom };

export default {
  fetch: serverEntry.fetch,
  async scheduled(...) { ... },
};
```

每个房间对应一个 Durable Object 实例：

```ts
env.CALL_ROOM.idFromName(roomId)
```

`ROOM_DB` 已在 `wrangler.jsonc` 中绑定到 `misc`；DO 也可以通过 `env.ROOM_DB` 读写房间/参与者状态。

### 7.2 DO 职责

- 维护活跃房间状态：
  - 在线连接
  - participant 列表（user_id、email、join_order、role、在线状态）
  - 管理员 `admin_user_id`
  - 当前 `join_order` 计数器
- 容量检查：加入时严格保证不超过 `max_participants`
- WebSocket 连接管理：
  - 接收 Worker 转发来的已鉴权 WebSocket 升级
  - 校验 participant 已通过 join 流程并属于该房间
  - 维护连接与 participant 的映射
  - 断线重连宽限
- 实时消息：
  - 转发 WebRTC `offer` / `answer` / `ice-candidate`
  - 广播文字聊天
  - 广播成员加入/离开/管理员变化/房间关闭
- 自动关闭：
  - 所有在线成员离开且宽限期结束后关闭房间
  - 管理员主动关闭
  - 清理 DO 状态与 D1 状态

### 7.3 DO 存储与休眠

推荐使用 SQLite-backed Durable Object（`new_sqlite_classes`）并启用 WebSocket Hibernation API：

- `ctx.acceptWebSocket(server)` 接受连接，使用 `webSocketMessage` / `webSocketClose` / `webSocketError` 处理事件
- 通过 WebSocket attachment 保存最小连接标识（例如 `{ userId, connectionId }`），避免休眠唤醒后丢失连接映射
- 房间元数据、参与者、join_order、管理员和角色以 D1 为准，DO 唤醒后从 D1 重新加载
- DO 内存只维护在线连接、运行时在线状态与最近聊天消息；**聊天记录只保存在 DO 内存中，不写入 DO SQLite 存储或 D1**，DO 休眠/重启后历史消息丢失属于预期行为，房间关闭时一并清理
- 如果首版不使用休眠，也可以使用 `server.accept()` 在内存维护连接，但需要额外的 DO 重启恢复处理；建议直接按休眠 API 设计

### 7.4 DO 内部接口（Worker -> DO）

由 Worker 侧 join API / WebSocket 路由通过 `stub.fetch()` 调用（或使用 Durable Object RPC）：

| 内部入口 | 用途 |
| --- | --- |
| `POST /internal/init` | 创建房间后初始化 DO：记录 roomId，并设置 10 分钟后检查空房间的 alarm |
| `POST /internal/join` | join API 校验完登录与房间密码后，请求 DO 分配/恢复 participant、检查容量、分配 join_order，并同步 D1 |
| `GET /ws` | WebSocket Upgrade；Worker 已校验登录态并传入可信的 `roomId` / `userId` / `email`（内部 header），DO 校验 participant 已 join 后接受连接 |
| `POST /internal/close` | 预留的兜底关闭入口（当前管理员关闭通过 WS `close-room` 完成；未单独实现） |

安全约定：

- DO 内部入口不能信任客户端直接传来的 `userId`；WebSocket 路由必须先经过 Worker 鉴权，只由 Worker 注入可信身份 header。
- 客户端 WebSocket 消息中的 `from`、`role` 等字段一律忽略，由 DO 根据连接 attachment 推导。
- DO 返回给客户端的 participant 信息不包含 D1 密码哈希等敏感字段。

---

## 8. WebSocket 与信令

详细消息协议见 [`docs/room/signaling-protocol.md`](./signaling-protocol.md)。

### 8.1 连接认证

- 浏览器客户端：同源 WebSocket 握手会自动携带共享 Cookie，由 Worker/中间件验证。
- 原生客户端（GPUI / Flutter）：WebSocket 握手请求携带 `Authorization: Bearer <token>`（与 `/api/turn-credentials` 使用同一套会话 token）。
- 如果需要支持无法设置自定义 WebSocket header 的客户端，可评估短时效 room ticket 或 query token 方案；不要把长期 session token 放入 URL。
- 必须先在 `/api/rooms/:id/join` 完成登录、密码和容量校验，再建立 WebSocket 连接。
- 房间关闭、用户不匹配、未 join、房间满等异常返回明确的 HTTP/WS 错误或关闭码。

### 8.2 信令消息类型

客户端 -> 服务端：

- `signal`：转发 `offer` / `answer` / `ice-candidate` 给指定 participant
- `chat`：发送文本聊天
- `media-state`：可选，广播自己的摄像头/麦克风开关状态
- `set-admin`：管理员指定新管理员
- `close-room`：管理员关闭房间
- `leave`：主动离开房间
- `ping`：可选应用层心跳

- 服务端 -> 客户端：

- `room-state`：连接成功后的完整房间快照（成员、角色、管理员、自己信息、可选最近聊天）
- `participant-joined` / `participant-left`
- `admin-changed`
- `signal`
- `chat`
- `media-state`
- `room-closed`
- `quality-policy`
- `pong`
- `error`

---

## 9. WebRTC 音视频连接

### 9.1 TURN 凭据

进入房间后、创建 PeerConnection 前：

```http
GET /api/turn-credentials
Authorization: Bearer <token>   # 原生客户端；浏览器可用同源 Cookie
```

现有接口返回：

```json
{
  "username": "expiresAt:userId",
  "credential": "base64-hmac-sha1",
  "ttl": 14400,
  "expiresAt": 1798200000,
  "iceServers": [
    {
      "urls": [
        "turn:turn.ebichu.cc:3478?transport=udp",
        "turn:turn.ebichu.cc:3478?transport=tcp"
      ],
      "username": "...",
      "credential": "..."
    }
  ]
}
```

客户端配置：

```ts
const iceServers = [
  { urls: "stun:stun.l.google.com:19302" },
  ...credentials.iceServers,
];
```

- 同一场通话/同一个 PeerConnection 复用同一组 TURN 凭据，不要每次 ICE candidate 都请求。
- TURN 凭据有效期 4 小时；长时间通话或重连时，如临近过期重新请求并重建连接。
- 优先使用 TURN relay 保障 NAT/跨运营商连通性；`iceTransportPolicy` 默认 `all`，测试阶段可切 `relay` 验证 TURN。

### 9.2 视频与网格拓扑

房间最多 4 人，采用 **full mesh**：

- 每个客户端与其余最多 3 个成员分别建立 `RTCPeerConnection`
- 每个客户端只上传一路本地音视频，不经过服务器媒体转发
- 成员加入顺序：
  1. 新用户调用 `/api/rooms/:id/join` 加入
  2. DO 广播 `participant-joined` 给房间内其他人
  3. **已有成员主动向新成员发起 offer**（固定由旧成员发起，避免双方同时 offer 产生 glare）
  4. 新成员收到 offer 后创建对应 PeerConnection 并返回 answer
  5. 双方通过 `signal` 交换 `answer` 和 `ice-candidate`
  6. 收到 remote track 后绑定到视频元素
- ICE candidate 可能早于 remote description 到达，需要按 peer 排队缓存，设置 remote description 后再 addIceCandidate。
- 成员离开时关闭对应 PeerConnection 并移除视频元素；重连时按新的连接重新协商。

#### 9.2.1 视频分辨率策略（480p / 720p 自适应）

- 本地视频默认在 480p 与 720p 之间自适应：
  - 采集宽高比：桌面 `4:3`；移动端竖屏 `9:16`、横屏 `16:9`。展示框统一 `4:3`，视频以 `object-contain` 居中显示，不同比例内容自动留黑边。
  - 720p 使用短边 720（4:3 约 `960×720`，16:9 约 `1280×720`）；480p 使用短边 480（4:3 约 `640×480`，16:9 约 `854×480`）。视频最大码率为 720p `1_500_000` bps / 480p `800_000` bps；音频使用浏览器默认 Opus，当前未显式设置音频码率上限。
  - 客户端通过 `getUserMedia` 约束（优先 `aspectRatio: exact`，失败回退 `ideal`）与 `RTCRtpSender.setParameters()`（`maxBitrate`）或 `applyConstraints()` 动态切换；参考 `getStats()` 的可用发送带宽、丢包与 RTT 在带宽不足时降级到 480p，恢复后升回 720p。
- TURN 中继阈值（服务端强制）：
  - 客户端通过 `RTCPeerConnection.getStats()` 检查当前选中的 ICE candidate pair，若 `candidateType === "relay"` 则视为正在通过 TURN 服务器传输，并通过 WebSocket `relay-state` 消息上报给 DO。
  - DO 维护每个在线参与者的 relay 状态，并统计 `relayCount`。
  - 当 `relayCount > max_participants / 2` 时，DO 通过 `quality-policy` 广播强制所有成员使用 **480p**（`reason: "turn-threshold"`）；成员加入、离开或 `relay-state` 变化时重新评估并广播。
    - 2 人房：2 人走 TURN（`2 > 1`）时强制 480p；
    - 3 人房：2 人及以上走 TURN（`2 > 1.5`）时强制 480p；
    - 4 人房：3 人及以上走 TURN（`3 > 2`）时强制 480p。
  - 未触发阈值时 `quality-policy` 为 `maxResolution: "720p"` 且 `mode: "adaptive"`，允许客户端在 480p–720p 间自适应。
- 收到强制 480p 策略的客户端必须将本地上行视频降级到 480p，直到策略解除。

### 9.3 本地媒体

- 进入房间后请求 `getUserMedia`，视频约束为 720p 短边 + 当前场景宽高比（桌面 `4:3`、移动竖屏 `9:16`、移动横屏 `16:9`），音频启用 echoCancellation / noiseSuppression / autoGainControl。
- 用户可随时开启/关闭摄像头（`track.enabled` 切换）和麦克风
- 用户拒绝权限 / 无设备：
  - 仍允许加入房间（无摄像头、仅音频、无声无摄像头均可，仅接收/聊天）
  - 展示提示，后续可重新请求权限；如果需要从无轨道变为有轨道，需要重新协商（SDP）
- 本地预览静音显示在网格中；远端视频带声音播放
- 浏览器自动播放策略：远端视频元素设置 `playsInline`、`autoPlay`，必要时在用户点击后处理播放权限

### 9.4 连接失败与重连

- 监听 WebRTC `iceconnectionstatechange` / `connectionstatechange`，`connectionState = failed` 时尝试 `restartIce()`（当前未自动重建 PeerConnection）
- WebSocket 断线后自动重连（指数退避 1s–10s，最大 10s）；服务端给予 15 秒宽限期保留 participant，重连成功后重新同步房间状态；非可重连关闭码（4001/4002/4003/4004/4005）停止重连
- 如果重连失败或离开房间，按成员离开处理

### 9.5 调试面板、音量监测与移动端体验

- `RoomDebugPanel` / `roomDebugStore`：按 PeerConnection 展示连接状态、ICE candidate pair、RTT、FPS、收发带宽、丢包率、连接事件和错误，每 5 秒在浏览器空闲时更新（不参与 React 主渲染循环）。
- `VolumeMeter`：通过共享 `AudioContext` + `AnalyserNode` 分析每个音视频流，5 级圆角矩形音量条（整体呈斜三角轮廓），默认淡灰、已到达级数绿色。
- 移动端：视频框统一 `4:3`；点击放大进入全屏遮罩，主视频撑满，其他成员视频右侧悬浮排列并可向上收起/展开；底部即时消息使用 shadcn Drawer，展开高度不超过视口 `1/3` 并可滚动；遮罩内提供麦克风/摄像头悬浮控制条。打开遮罩时卸载原 `VideoGrid`，避免重复挂载 `<video>` 导致卡顿。

---

## 10. 文字聊天

- 客户端通过 WebSocket 发送：

```json
{ "type": "chat", "text": "hello" }
```

- DO 校验：
  - 发送者必须是当前连接对应 participant
  - 去掉首尾空白，空消息忽略
  - 长度上限（例如 2000 字符）
  - 简单频率限制（例如每秒最多 5 条，防止刷屏）
- DO 广播给房间内当前在线成员：

```json
{
  "type": "chat",
  "message": {
    "id": "uuid",
    "fromUserId": "u_...",
    "fromEmail": "user@example.com",
    "text": "hello",
    "sentAt": "2026-12-23T01:00:00.000Z"
  }
}
```

- 聊天记录只保存在 DO 内存中（保留最近 100 条），不写入 DO SQLite 存储或 D1；新加入者在 `room-state.recentMessages` 中仅能获取当前 DO 实例内存中的最近消息。
- DO 休眠/重启后内存中的聊天历史会丢失，属于明确取舍；房间关闭后同样清理。
- 渲染时作为纯文本显示，由 React 自动转义，禁止 `dangerouslySetInnerHTML`。

---

## 11. 房间生命周期与管理规则

### 11.1 进入顺序

- 创建者创建房间时即为 participant，`join_order = 1`，`role = 'admin'`，占用 1 个名额。
- 其他用户成功 join 时，DO 原子分配下一个递增 `join_order`。
- 同一用户 WebSocket 断线重连：复用原 participant 和 `join_order`，不重复占名额、不改变进入顺序。
- 用户明确离开后再次加入：默认作为新加入处理，分配新的 `join_order`（可后续按产品需要调整为保留原顺序）。

### 11.2 管理员

- 房间同一时间只有一个管理员（`role = 'admin'` / `rooms.admin_user_id`）。
- 创建者自动成为管理员。
- 管理员可通过 `set-admin` 指定任意当前成员成为新管理员：
  - DO 校验发送者当前是管理员
  - 目标必须是当前房间内有效 participant
  - 目标角色设为 admin，原管理员降为 member
  - 更新 D1 `rooms.admin_user_id` 和 `room_participants.role`
  - 广播 `admin-changed`（含新管理员 user_id 和成员列表）
- 管理员退出房间（主动 leave 或断线超时 -> 离开）：
  - 如果房间还有其他当前成员：选择 `join_order` 最小的在线成员成为新管理员，更新 D1/DO 并广播 `admin-changed`
  - 如果没有其他成员：房间进入关闭流程
- 管理员主动关闭房间：
  - 只有管理员可以发送 `close-room`
  - DO 标记房间关闭、更新 D1 `status = 'closed' / closed_at`、广播 `room-closed`、关闭所有 WebSocket、清理 DO 状态

### 11.3 离开与断线处理

在线状态以 WebSocket 连接为准：

- 客户端主动点击「离开」：发送 `leave` -> 立即从房间移除（按离开流程处理），关闭 WebSocket
- 直接关闭网页 / 网络断开：触发 `webSocketClose` / 心跳超时
  - 不立即移除，先进入 15 秒宽限期，允许网络抖动重连
  - 宽限期内同一用户重连：恢复原 participant，不改变管理员和 join_order
  - 宽限期结束仍未重连：执行离开流程
- 离开流程：
  1. 从在线连接/成员中移除或标记 `left_at`
  2. 如果离开者是管理员，按 `join_order` 最小者转移管理员
  3. 如果房间中不再有任何成员（含创建者保留位/在线成员均为空），进入自动关闭流程
  4. 广播 `participant-left` / `admin-changed` 等事件

### 11.4 所有人退出后自动关闭

- 最后一个成员离开后，DO 启动关闭确认：
  - 给极短宽限（例如等待所有连接关闭/心跳超时，避免网络闪断误关闭）
  - 确认无任何活跃 participant 后：
    - 更新 D1 `rooms.status = 'closed'`, `closed_at = now`
    - 将 `room_participants.left_at` 补齐
    - 通知/关闭剩余连接（理论上已无）
    - 清理 DO 聊天记录和房间运行时状态
- 创建者创建房间后长期未进入：
  - 建议 DO/定时任务增加「房间无人连接且超过 N 分钟自动关闭」的清理策略（例如 10 分钟），避免创建未使用的僵尸房间长期出现在列表中
- 房间关闭后：
  - `/room` 列表隐藏该房间
  - 直接访问 `/room/:id` 显示房间已关闭
  - 旧 WebSocket 收到 `room-closed` 并关闭

---

## 12. 服务端 API / Actions 规划

### 12.1 Astro Actions（`src/actions/room.ts`，注册到 `src/actions/index.ts`）

| Action | 用途 |
| --- | --- |
| `room.create` | 创建房间：校验名称/人数/可选密码，写入 `rooms` 和创建者 participant，初始化 DO，返回房间信息 |
| `room.list` | 获取活跃房间列表（也可由 `/room` 页面 SSR 直接查 D1） |
| `room.get` | 获取单个房间元信息（可选；页面 SSR 可直接查） |
| `room.resetPassword` | 管理员重置或移除房间密码（只更新密码哈希/salt，重新生成分享链接即可） |

### 12.2 HTTP API

| API | 方法 | 鉴权 | 用途 |
| --- | --- | --- | --- |
| `/api/rooms` | GET | Cookie 或 Bearer | 获取活跃房间列表 `{ rooms: RoomSummary[] }` |
| `/api/rooms` | POST | Cookie 或 Bearer | 创建房间（请求体同 `room.create`），返回 `{ room }` 并初始化 DO |
| `/api/rooms/:id/join` | POST | Cookie 或 Bearer | 验证密码、调用 DO 加入、返回房间/participant 信息 |
| `/api/rooms/:id/ws` | GET Upgrade | Cookie 或 Bearer（握手阶段） | Worker 鉴权并转发到对应 `CallRoom` DO 的 WebSocket |
| `/api/turn-credentials` | GET | Cookie 或 Bearer | 已有接口，返回 4 小时 TURN 凭据 |

### 12.3 鉴权复用

- 复用现有 Astro 中间件 + `@ebichu-cc/auth@0.1.7`，支持 Cookie 与 `Authorization: Bearer <token>`。
- 房间页面未登录：使用 `buildLoginHref(Astro.url.href)`，保留 room 完整路径和 `password` query。
- WebSocket 升级需要从 `Authorization` header / Cookie 解析 token 并调用 `getAuth().verify(token)`；可在 `src/worker.ts` 中复用一个服务端鉴权 helper（从请求头读取 Bearer / Cookie），不要把鉴权逻辑只放在浏览器端。

---

## 13. 页面与组件

```text
src/pages/
├── room/
│   ├── index.astro          # /room 列表 + 创建入口（需登录）
│   └── [id].astro           # /room/:id 独立房间页（需登录 + 密码校验）
├── api/
│   ├── rooms/
│   │   ├── index.ts         # GET / POST /api/rooms（列表 / 创建）
│   │   └── [id]/
│   │       └── join.ts      # 加入 API（密码验证 + DO 加入）
│   └── turn-credentials.ts  # TURN 凭据
src/components/room/
├── RoomList.tsx             # 列表展示、创建表单、刷新
├── RoomPage.tsx             # 房间主客户端（join -> WS -> WebRTC、聊天、成员、分享）
├── VideoGrid.tsx            # 本地/远端视频网格、VideoSurface
├── MobileRoomOverlay.tsx    # 移动端全屏放大遮罩、悬浮控制条、Drawer 聊天
├── VolumeMeter.tsx          # 共享 AudioContext 的 5 级音量条
├── RoomDebugPanel.tsx       # 调试面板
├── useRoomMedia.ts          # 本地媒体、PeerConnection mesh、信令、质量策略
├── useVideoLayout.ts        # 宽高比 / 移动端布局检测
└── RoomAvatar.tsx           # 头像
```

说明：`src/pages/api/rooms/[id]/ws` 由 `src/worker.ts` + `src/lib/room/ws-route.ts` 在 Astro 中间件/渲染之前拦截处理。导航在 `src/consts/nav.ts` 中注册 `Room -> /room`。

---

## 14. 安全与隐私

- 密码只存 PBKDF2 哈希，不在 D1、日志、API 响应中返回哈希。
- 分享链接携带密码是需求明确的取舍：UI 提示只分享给可信成员；页面设置 `Referrer-Policy: no-referrer`，避免把密码带到外部 Referer。
- 房间 ID 使用足够随机的值，不能通过递增 ID 枚举；仍需登录和密码校验。
- 所有容量、权限、管理员、密码校验均在服务端/DO 做，不能只依赖前端隐藏按钮。
- WebSocket 消息：
  - 严格从连接身份推导发送者，忽略客户端伪造的 userId/role
  - 限制消息体大小（例如信令 32KB、聊天 2KB）
  - 对聊天和加入尝试做基础频率限制
  - 只转发信令给同房间成员
- 媒体不经过 Worker/DO 存储，也不录制；WebRTC 媒体为端到端 DTLS-SRTP 加密，TURN 只做加密包中继。
- 聊天消息渲染为纯文本，防止 XSS。
- 房间关闭后清理 DO 中聊天和运行时数据，D1 只保留房间/成员关闭记录（可按需增加归档清理策略）。

---

## 15. 文件清单

```text
docs/room/
├── README.md
├── signaling-protocol.md
├── implementation-audit.md
├── rust-client-integration.md
└── protocol/
    ├── README.md
    └── v1/
        ├── room-protocol.schema.json
        └── fixtures/*.json

migrations/room/0001_init.sql

src/lib/room/
├── types.ts                 # DTO / 消息类型 / 房间状态类型
├── store.ts                 # D1 房间、参与者读写
├── service.ts               # 创建房间校验、DO 初始化（Action 与 HTTP 共用）
├── password.ts              # 复用 @ebichu-cc/auth 的密码哈希封装
├── call-room.ts             # Durable Object 实现
├── ws-route.ts              # Worker WS 路由鉴权与转发
├── media.ts                 # 媒体约束、ICE、stats 分析
└── debug-store.ts           # 调试信息外部 store

src/actions/room.ts
src/actions/index.ts         # 注册 room actions

src/pages/room/index.astro
src/pages/room/[id].astro
src/pages/api/rooms/index.ts        # GET / POST /api/rooms
src/pages/api/rooms/[id]/join.ts
src/pages/api/turn-credentials.ts

src/components/room/*
src/consts/nav.ts

src/worker.ts                # 导出 CallRoom，处理 WS 升级路由
wrangler.jsonc               # durable_objects / migrations 配置
worker-configuration.d.ts    # 重新生成

tests/room-schema.mjs            # 共享 Ajv schema 校验辅助
tests/room-protocol.test.mjs     # 共享协议 schema + fixtures 契约测试
tests/room-integration.test.mjs  # 真实 Worker/DO HTTP + WebSocket 集成契约测试
.github/workflows/deploy.yml     # verify -> deploy
```

---

## 16. 实施阶段建议

### Phase A：房间元数据与列表（无 WebRTC）

1. 迁移 `migrations/room/0001_init.sql`
2. 创建房间 Action 与 D1 读写
3. `/room` 列表页 + 创建房间表单
4. `/room/:id` 页面、登录跳转、密码校验和 join API 初版
5. 分享链接带密码

### Phase B：Durable Object 与在线成员/聊天

1. 配置 `CALL_ROOM` DO binding / migrations
2. 实现 `CallRoom` WebSocket 接入、join/leave、成员列表、管理员规则、自动关闭
3. 客户端 WebSocket 连接、成员列表、文字聊天
4. 管理员关闭、指定管理员、进入顺序转移

### Phase C：WebRTC 视频

1. 接入 `/api/turn-credentials`
2. 实现 `RTCPeerConnection` mesh、offer/answer/ICE 信令
3. 本地视频预览、远端视频网格、摄像头/麦克风开关
4. 断线重连、ICE restart/重连

### Phase D：加固与测试

1. 消息大小/频率限制、异常处理和错误提示（已实现）
2. 共享协议 JSON Schema + fixtures 契约测试（`tests/room-protocol.test.mjs`）
3. 真实 Worker/DO 集成契约测试（`tests/room-integration.test.mjs`，`wrangler dev --local` 启动构建产物，HTTP 与 WebSocket 响应逐条校验 schema 并断言业务语义）
4. 多客户端验证（人工测试为主；CI 覆盖协议契约、集成契约与构建，浏览器端真实 WebRTC 连通性待补）
5. GitHub Actions 部署：先 verify，再 deploy（需要 `CLOUDFLARE_API_TOKEN` secret）
6. 文档更新：已补充实现核对、Rust 接入方案、协议 schema 及近期媒体/移动端/调试能力

---

## 17. 已确认的产品细节

1. **显示名称与头像**：房间内展示完整 email + 头像（复用 `@ebichu-cc/auth` 的 `avatarFor`），不提供自定义昵称。
2. **管理员数量**：单一管理员；指定新管理员时旧管理员降为普通成员。
3. **断线宽限期**：15 秒（`RECONNECT_GRACE_MS = 15_000`）。
4. **创建后未进入的清理时间**：10 分钟自动关闭空房间。
5. **历史离开后重新加入**：按新加入处理，分配新的 `join_order`（Phase A 已按此实现）。
6. **分享链接密码形式**：沿用 `?password=...`，不增加一次性邀请 token。
7. **是否保存聊天历史**：只保存在 DO 内存（最近 100 条），不持久化到 DO 存储或 D1，房间关闭清理。
8. **无摄像头/仅音频**：支持无摄像头或仅音频加入；无设备时仍可观看/接收视频和聊天，后续可再请求权限。
9. **房间密码恢复**：已确认采用方案 1——保留 PBKDF2 hash，管理员可在房间页重置或移除密码；不存储明文密码。
