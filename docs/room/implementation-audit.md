# CallRoom 文档与实现核对

- 核对基准：`docs/room/README.md`、`docs/room/signaling-protocol.md`
- 核对范围：`src/lib/room/*`、`src/actions/room.ts`、`src/pages/api/rooms/[id]/join.ts`、`src/pages/api/turn-credentials.ts`、`src/pages/room/*`、`src/components/room/*`、`src/worker.ts`、`wrangler.jsonc`、`migrations/room/0001_init.sql`
- 结论：Phase A / B / C 的主流程均已实现。后续已补齐 `quality-policy` 离开重算、管理员在线优先转移、`GET/POST /api/rooms`、fixtures 契约测试、真实 Worker 集成契约测试与 GitHub Actions 校验/部署流水线；仍剩余心跳超时 `4008` 未启用、浏览器多客户端自动化（真实 WebRTC 连通）测试待补。

---

## 1. README 对照

| 文档章节 | 状态 | 实现位置 / 说明 |
| --- | --- | --- |
| 1 需求范围 | 已实现 | 房间创建/列表/加入/密码/分享、TURN、摄像头/麦克风、聊天、自动关闭、管理员流转均可用 |
| 2 现有基础设施 | 已实现 | `wrangler.jsonc` 已有 `ROOM_DB`、`CALL_ROOM`；`src/worker.ts` 导出 `CallRoom` 并拦截 WS 路由 |
| 3 整体架构 | 已实现 | D1 + Durable Object + WebSocket 信令 + 浏览器 P2P mesh |
| 4 D1 数据模型 | 已实现 | `migrations/room/0001_init.sql` 与文档一致；PBKDF2 复用 `@ebichu-cc/auth` |
| 5 房间创建流程 | 已实现 | `src/actions/room.ts` 校验名称/人数/密码，创建房间与创建者 participant，并调用 `/internal/init` |
| 6.1 `/room/:id` 服务端校验 | 已实现 | `src/pages/room/[id].astro` 处理登录跳转、房间状态、密码校验、`Referrer-Policy: no-referrer` |
| 6.2 加入 API | 已实现 | `POST /api/rooms/:id/join` 校验密码并调用 DO `/internal/join`；D1 层容量校验在 DO 内串行执行 |
| 6.3 分享链接 | 已实现 | `RoomPage.handleCopyShareLink` 生成 `/room/:id` 或带 `?password=` 的链接 |
| 6.4 未登录访问分享链接 | 已实现 | `buildLoginHref` 保留原始路径和 query |
| 7 Durable Object 设计 | 已实现 | Hibernation API、WebSocket attachment、alarm 断线宽限、10 分钟空闲关闭、聊天仅内存保存 |
| 7.4 内部接口 | 已实现 | `/internal/init`、`/internal/join`、`/ws` 已实现；`/internal/close` 按文档为预留未实现 |
| 8 WebSocket 与信令 | 基本实现 | 消息类型与转发均已实现，详见第 2 节差异 |
| 9.1 TURN 凭据 | 已实现 | `/api/turn-credentials` + `src/lib/turn.ts`，4 小时 TTL；客户端获取失败会回退到默认 STUN |
| 9.2 全 mesh / 旧成员发起 offer | 已实现 | `useRoomMedia.handleParticipantJoined` 发起 offer；新成员通过 `room-state` 同步成员 |
| 9.2.1 分辨率与 TURN 策略 | 基本实现 | 720p/480p 约束、sender bitrate、自适应降级、`relay-state`、`quality-policy` 已实现；存在 2 个差异见第 3 节 |
| 9.3 本地媒体 | 已实现，文档滞后 | 文档仍写 `getUserMedia({ video: true, audio: true })`；实际已按设备/方向选择 4:3、9:16、16:9 采集，并统一用 4:3 视频框 + `object-contain` 展示 |
| 9.4 连接失败与重连 | 已实现 | WS 指数退避重连（1s–10s）；PeerConnection `failed` 时调用 `restartIce()`；15 秒重连宽限由 DO alarm 维护 |
| 10 文字聊天 | 已实现 | 2000 字符限制、每秒 5 条限流、最近 100 条内存历史、新成员 `recentMessages` 下发 |
| 11.1 进入顺序 | 已实现 | 创建者 `join_order = 1`；重连复用；离开后再加入分配新序号 |
| 11.2 管理员 | 已实现 | 指定管理员、管理员离开转移均已实现；转移时优先选择当前在线（有 WebSocket）成员，无在线成员时回退到活跃 participant |
| 11.3 离开与断线处理 | 已实现 | 主动 `leave` 立即离开；断线进入 15 秒宽限；宽限后 `processParticipantLeave` |
| 11.4 所有人退出后自动关闭 | 已实现 | 最后一名成员离开后关闭；创建后 10 分钟无连接也会 `expired` 关闭 |
| 12.1 Actions | 已实现 | `room.create`、`room.list`、`room.resetPassword`；`room.get` 为可选未实现 |
| 12.2 HTTP API | 已实现 | `GET/POST /api/rooms`、`/api/rooms/:id/join`、`/api/rooms/:id/ws`（由 `ws-route.ts` + `worker.ts` 处理）、`/api/turn-credentials` |
| 12.3 鉴权复用 | 已实现 | 中间件与 WS 路由均支持 Cookie 和 `Authorization: Bearer` |
| 13 页面与组件规划 | 已实现，结构不同 | 实际文件为 `RoomPage.tsx`、`RoomList.tsx`、`VideoGrid.tsx`、`MobileRoomOverlay.tsx`、`VolumeMeter.tsx`、`RoomDebugPanel.tsx` 等，未拆出文档中的 `RoomClient/ChatPanel/MemberList/PasswordGate/ShareRoomButton/CreateRoomDialog` |
| 14 安全与隐私 | 基本实现 | 密码哈希、服务端权限校验、消息 32KB 上限、信令仅转发给已加入成员、纯文本聊天均实现；聊天实际限制 2000 字符而非严格 2KB |
| 15 文件规划 | 文档滞后 | 实际为 `src/lib/room/ws-route.ts`（非 `ws-auth.ts`）；无独立 `src/pages/api/rooms/[id]/ws.ts`；另有 `useRoomMedia.ts`、`useVideoLayout.ts`、`debug-store.ts`、`media.ts` |
| 16 Phase D | 基本完成 | 消息大小/频率限制已做；已新增 `tests/room-protocol.test.mjs` fixtures 契约测试、`tests/room-integration.test.mjs` 真实 Worker/DO 集成契约测试、共享 schema + fixtures 及 `.github/workflows/deploy.yml`（verify -> deploy）；浏览器端真实 WebRTC 多客户端自动化待补 |
| 17 已确认产品细节 | 已实现 | 头像/email、单一管理员、15 秒宽限、10 分钟清理、重新加入新序号、密码 hash、聊天内存保存、无设备可加入、密码重置均符合 |

---

## 2. signaling-protocol 对照

已实现的消息：

- 客户端 -> 服务端：`signal`、`chat`、`media-state`、`relay-state`、`set-admin`、`close-room`、`leave`、`ping`
- 服务端 -> 客户端：`room-state`、`participant-joined`、`participant-left`、`admin-changed`、`signal`、`chat`、`media-state`、`room-closed`、`quality-policy`、`error`、`pong`

已实现的约束：

- 32KB 消息体上限、仅文本消息、未知 `type` 返回 `INVALID_MESSAGE`
- 聊天字符上限 2000、每秒 5 条限流、发送者身份由连接 attachment 推导
- `signal` 的 `offer` / `answer` / `ice-candidate` 校验及目标存在性校验
- ICE candidate 在 remote description 前排队；offer glare 使用 `polite = selfUserId > peerId` 处理
- 浏览器断线重连区分 `4001/4002/4003/4004/4005`，其余按指数退避重连

文档与实现差异（含后续处理结果）：

1. **`quality-policy` 成员离开后重新评估 — 已修复**
   - `handleLeave` 与 `processParticipantLeave` 现在会在离开流程后调用 `broadcastQualityPolicy()`，并在广播/统计时排除正在离开的连接和已关闭连接。
2. **管理员转移在线优先 — 已修复**
   - `leaveRoomParticipant` 新增可选 `onlineUserIds`，`CallRoom` 传入当前在线连接集合；转移时优先选择在线成员，无在线成员时回退到 `join_order` 最小的活跃 participant。
3. **心跳超时 `4008` 未实现 — 保留**
   - 协议支持 `ping` -> `pong` 回显，但 DO 没有记录 `lastSeenAt`，也没有心跳超时关闭逻辑，不会发送 `4008`。协议文档已标注该关闭码为预留，断线清理由 WebSocket close + 15 秒宽限处理。
4. **`4005` 关闭码未写入协议文档 — 已修复**
   - `signaling-protocol.md` 关闭码表已补充 `4005`（同用户新连接替换旧连接），并补充 `pong` 服务端消息小节。
5. **聊天消息大小限制口径不同 — 已同步文档**
   - 实现是聊天文本 ≤ 2000 字符、单条 WS 消息 ≤ 32KB；协议与 README 已按实际口径更新。
6. **音频码率约 64kbps 未显式设置 — 已同步文档**
   - 实际只设置了视频 `maxBitrate`（720p 1.5Mbps / 480p 800kbps）和帧率；文档已改为描述当前实现（音频默认 Opus，未显式限制码率）。
7. **协议文档缺少 `pong` 的独立服务端消息小节 — 已修复**
   - 已新增 `4.10 pong`。

---

## 3. 需要同步到文档的新增实现

以下能力已经实现但尚未写入 `README.md` / `signaling-protocol.md`：

- 视频采集宽高比策略：桌面 `4:3`，移动端竖屏 `9:16`、横屏 `16:9`；展示框统一 4:3，视频以 `object-contain` 居中留黑边。
- 移动端全屏放大遮罩 `MobileRoomOverlay`：主视频撑满、右侧悬浮其他成员视频（可收起/展开）、即时消息 Drawer、麦克风/摄像头悬浮控制条。
- 音量监测 `VolumeMeter`：共享 `AudioContext`，对每个视频流/音频流做 5 级圆角矩形音量条，默认淡灰、已到达级数绿色。
- 调试面板 `RoomDebugPanel` / `debug-store.ts`：按 PeerConnection 展示状态、ICE candidate pair、实时带宽/丢包/FPS、连接事件和错误。
- 本地视频约束当前还包含取景宽高比与 `exact/ideal` 回退逻辑。

---

## 4. 后续处理结果

1. **服务端行为差异 — 已完成**
   - `handleLeave` / `processParticipantLeave` 后重算并广播 `quality-policy`。
   - 管理员离开时优先选择当前有 WebSocket 连接的成员；仅在无在线成员时回退到活跃 participant。
2. **文档同步 — 已完成**
   - `signaling-protocol.md` 补充 `4005`、`pong`，标注 `4008` 预留，并同步消息大小口径。
   - README 更新 9.2/9.3/9.5、采集宽高比、近期 UI 能力、API、组件与文件清单。
3. **Phase D 测试 — 基本完成**
   - 新增共享协议 `docs/room/protocol/v1/room-protocol.schema.json` + `fixtures/*.json`。
   - 新增 `tests/room-protocol.test.mjs` fixtures 契约测试。
   - 新增 `tests/room-integration.test.mjs` 集成契约测试：启动本地真实 Worker + Durable Object + D1，调用 HTTP API 与 WebSocket 信令，逐条用共享 schema 校验真实响应，并断言 join/leave、管理员转移、`quality-policy` 重算、密码/容量错误、关闭码等业务语义。
   - `npm run verify` 与 `.github/workflows/deploy.yml` 的 `verify` 任务按 `test:contract` → `build` → `test:integration` 顺序执行，全部通过后才部署。
   - 浏览器端真实 WebRTC（glare、ICE 排队、断线重连、实际音视频连通）的自动化端到端测试仍需后续补充。
4. **非浏览器客户端 API — 已完成**
   - 新增 `GET /api/rooms`（活跃房间列表）与 `POST /api/rooms`（创建房间并初始化 DO），与 `room.create` 共用 `src/lib/room/service.ts` 校验逻辑，支持 Cookie 或 Bearer。

Rust 客户端接入方案见 [`rust-client-integration.md`](./rust-client-integration.md)，共享协议 schema 见 [`protocol/v1/room-protocol.schema.json`](./protocol/v1/room-protocol.schema.json)。
