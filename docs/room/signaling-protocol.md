# CallRoom WebSocket 信令协议

- 状态：Phase A + Phase B + Phase C（房间元数据、列表、加入、分享、WebSocket 在线成员与聊天、WebRTC 信令/音视频）已实现
- 配套文档：[`README.md`](./README.md)
- 传输：Cloudflare Durable Object `CallRoom` + WebSocket（建议 Hibernation API）
- 用途：实时成员状态、WebRTC 信令转发、文字聊天、管理员操作、房间关闭

---

## 1. 连接建立

### 1.1 前置步骤

客户端必须按顺序完成：

1. 通过登录鉴权（Cookie 或 `Authorization: Bearer <token>`）
2. 调用 `POST /api/rooms/:id/join`

```http
POST /api/rooms/:id/join
Content-Type: application/json
Authorization: Bearer <optional-token>

{ "password": "optional" }
```

成功响应示例：

```json
{
  "room": {
    "id": "Ab3xK9mQ2pLz",
    "name": "晚饭后随便聊聊",
    "maxParticipants": 4,
    "hasPassword": true,
    "createdBy": "user_123",
    "adminUserId": "user_123",
    "status": "active"
  },
  "participant": {
    "userId": "user_456",
    "email": "alice@example.com",
    "role": "member",
    "joinOrder": 2
  }
}
```

### 1.2 WebSocket 连接

```http
GET /api/rooms/:id/ws
Upgrade: websocket
Connection: Upgrade
Authorization: Bearer <optional-token>   # 原生客户端
```

浏览器同源连接会自动携带共享 Cookie，无需手动设置 Authorization。

Worker 侧在升级前完成：

1. 解析 Cookie 或 `Authorization: Bearer`，调用 `getAuth().verify(token)`
2. 校验 token 有效；无效返回 `401`
3. 确认 room 存在且 `status = 'active'`
4. 将请求转发到 `env.CALL_ROOM.idFromName(roomId)` 对应的 DO
5. 只把已验证的 `x-room-user-id` / `x-room-user-email` 传给 DO；丢弃客户端自带的同名字段

DO 侧在接受连接前确认：

- 该 `userId` 已通过 `/join` 流程成为房间 participant（尚未 `left`）
- 房间未关闭
- 如果用户已有旧连接：关闭旧连接并按重连处理（或先断开旧连接再接受新连接）

握手失败返回 HTTP 状态码，不建立 WebSocket。

### 1.3 首次连接成功

DO 接受连接后立即发送一条 `room-state`：

```json
{
  "type": "room-state",
  "room": {
    "id": "Ab3xK9mQ2pLz",
    "name": "晚饭后随便聊聊",
    "maxParticipants": 4,
    "hasPassword": true,
    "createdBy": "user_123",
    "adminUserId": "user_123",
    "status": "active"
  },
  "self": {
    "userId": "user_456",
    "email": "alice@example.com",
    "role": "member",
    "joinOrder": 2
  },
  "participants": [
    {
      "userId": "user_123",
      "email": "bob@example.com",
      "role": "admin",
      "joinOrder": 1,
      "online": true
    },
    {
      "userId": "user_456",
      "email": "alice@example.com",
      "role": "member",
      "joinOrder": 2,
      "online": true
    }
  ],
  "recentMessages": []
}
```

同时向其他在线成员广播 `participant-joined`。

> `room-state.participants` 只包含当前房间有效成员；`recentMessages` 来自 DO 内存中的最近 N 条（建议 100 条）聊天记录，**不持久化**，DO 休眠/重启后丢失。

---

## 2. 消息格式约定

所有 WebSocket 消息均为 UTF-8 JSON 对象：

```json
{ "type": "message-type", "...": "payload" }
```

规则：

- `type` 必填，字符串
- 客户端发送的消息中不要包含可信身份字段；即使包含 `from`、`role`、`admin` 等，DO 也必须忽略
- 服务端广播消息中的身份字段以 DO 内部记录为准
- 未知 `type` 忽略或返回 `error`（建议返回 `error`，但不关闭连接）
- 限制单条 WebSocket 消息 ≤ 32KB；聊天文本 ≤ 2000 字符（由服务端校验）

---

## 3. 客户端 -> 服务端消息

### 3.1 `signal`

转发 WebRTC 信令给同一房间内的指定成员。

```json
{
  "type": "signal",
  "to": "user_123",
  "data": {
    "kind": "offer",
    "sdp": "..."
  }
}
```

`data` 支持：

| `data.kind` | 说明 |
| --- | --- |
| `offer` | SDP offer，`data.sdp` |
| `answer` | SDP answer，`data.sdp` |
| `ice-candidate` | ICE candidate，`data.candidate` |

`ice-candidate` 示例：

```json
{
  "type": "signal",
  "to": "user_123",
  "data": {
    "kind": "ice-candidate",
    "candidate": {
      "candidate": "candidate:...",
      "sdpMid": "0",
      "sdpMLineIndex": 0,
      "usernameFragment": "..."
    }
  }
}
```

服务端校验：

- 发送者必须是当前连接对应的有效 participant
- `to` 必须是同房间在线 participant
- `data` 必须是指定类型之一
- 不合法/目标离线时忽略或返回 `error`，不影响发送者连接

服务端转发时附加 `from`：

```json
{
  "type": "signal",
  "from": "user_456",
  "data": {
    "kind": "offer",
    "sdp": "..."
  }
}
```

### 3.2 `chat`

```json
{
  "type": "chat",
  "text": "大家好"
}
```

服务端处理：

1. 校验连接有效
2. `text` 转为字符串，`trim()`
3. 空字符串忽略
4. 超长截断或拒绝（建议拒绝并返回 `error`）
5. 简单频率限制（例如每秒最多 5 条）
6. 生成消息 id / sentAt，向所有在线成员广播 `chat`

### 3.3 `media-state`

可选，用于通知其他成员本地摄像头/麦克风状态。

```json
{
  "type": "media-state",
  "camera": true,
  "microphone": false
}
```

DO 转发（附加 `from`）：

```json
{
  "type": "media-state",
  "from": "user_456",
  "camera": true,
  "microphone": false
}
```

### 3.4 `set-admin`

仅管理员可发送：

```json
{
  "type": "set-admin",
  "userId": "user_789"
}
```

服务端校验：

- 发送者当前是管理员
- 目标 userId 是房间当前有效成员
- 目标不是当前管理员也可以（幂等）或忽略

成功后：

- 目标 `role = 'admin'`，原管理员 `role = 'member'`
- 更新 D1 `rooms.admin_user_id` 和 `room_participants.role`
- 广播 `admin-changed`

失败返回：

```json
{ "type": "error", "code": "FORBIDDEN", "message": "Only the current admin can assign a new admin" }
```

### 3.5 `close-room`

仅管理员可发送：

```json
{ "type": "close-room" }
```

服务端：

1. 校验发送者是管理员
2. 更新 D1 `rooms.status = 'closed'`, `closed_at`
3. 向所有在线成员广播 `room-closed`
4. 关闭所有 WebSocket（关闭码 `4001`）
5. 清理 DO 中房间状态/聊天记录

### 3.6 `leave`

主动离开房间：

```json
{ "type": "leave" }
```

服务端执行离开流程（立即生效，不走断线宽限）：

- 标记该 participant 离开（D1 `left_at`）
- 关闭其 WebSocket
- 如果离开者是管理员，按 `join_order` 最小在线成员转移管理员
- 如果房间没有有效成员，启动/执行房间自动关闭
- 广播 `participant-left`（如仍有其他成员）和必要的 `admin-changed`

### 3.7 `relay-state`

客户端根据 ICE candidate pair 统计上报自己是否正在通过 TURN relay 传输媒体（`candidateType === "relay"`）：

```json
{ "type": "relay-state", "relay": true }
```

DO 处理：

- 更新该参与者的 relay 状态
- 统计当前在线成员中 `relay === true` 的人数 `relayCount`
- 若 `relayCount > max_participants / 2`，广播 `quality-policy` 强制 480p（`reason: "turn-threshold"`）；否则广播允许 720p 自适应（`mode: "adaptive"`）
- 成员加入/离开时同样重新评估

### 3.8 `ping`

可选应用层心跳：

```json
{ "type": "ping", "ts": 1798200000000 }
```

服务端回复：

```json
{ "type": "pong", "ts": 1798200000000 }
```

当前实现仅回显 `pong`；连接清理由 WebSocket close 事件 + DO alarm（15 秒重连宽限）完成，心跳超时关闭（`4008`）尚未启用。

---

## 4. 服务端 -> 客户端消息

### 4.1 `participant-joined`

当新成员建立 WebSocket（或首次加入在线状态）时，广播给其他在线成员。

```json
{
  "type": "participant-joined",
  "participant": {
    "userId": "user_456",
    "email": "alice@example.com",
    "role": "member",
    "joinOrder": 2,
    "online": true
  }
}
```

> 注意：老成员收到 `participant-joined` 后，按约定由老成员向新成员发起 WebRTC offer。

### 4.2 `participant-left`

当成员明确离开或断线宽限超时被移除时广播：

```json
{
  "type": "participant-left",
  "userId": "user_456",
  "reason": "left",
  "newAdminUserId": "user_123"
}
```

- `reason`：`"left"` | `"timeout"` | `"kicked"`（预留）
- 如果该成员是管理员并完成转移，可同时或随后广播 `admin-changed`

### 4.3 `admin-changed`

管理员变化时广播：

```json
{
  "type": "admin-changed",
  "adminUserId": "user_789",
  "participants": [
    {
      "userId": "user_123",
      "email": "bob@example.com",
      "role": "member",
      "joinOrder": 1,
      "online": true
    },
    {
      "userId": "user_789",
      "email": "carol@example.com",
      "role": "admin",
      "joinOrder": 3,
      "online": true
    }
  ]
}
```

### 4.4 `signal`

转发后的信令：

```json
{
  "type": "signal",
  "from": "user_456",
  "data": {
    "kind": "ice-candidate",
    "candidate": {
      "candidate": "...",
      "sdpMid": "0",
      "sdpMLineIndex": 0
    }
  }
}
```

### 4.5 `chat`

广播的聊天消息：

```json
{
  "type": "chat",
  "message": {
    "id": "uuid",
    "fromUserId": "user_456",
    "fromEmail": "alice@example.com",
    "text": "大家好",
    "sentAt": "2026-12-23T01:00:00.000Z"
  }
}
```

### 4.6 `media-state`

```json
{
  "type": "media-state",
  "from": "user_456",
  "camera": true,
  "microphone": false
}
```

### 4.7 `room-closed`

```json
{
  "type": "room-closed",
  "reason": "admin-closed",
  "closedBy": "user_123",
  "closedAt": "2026-12-23T01:00:00.000Z"
}
```

`reason` 建议值：

- `"admin-closed"`：管理员主动关闭
- `"empty"`：所有成员退出自动关闭
- `"expired"`：创建后无人进入/超时清理

### 4.8 `quality-policy`

DO 广播的视频分辨率策略：

```json
{
  "type": "quality-policy",
  "mode": "adaptive",
  "maxResolution": "480p",
  "reason": "turn-threshold",
  "relayCount": 3,
  "maxParticipants": 4
}
```

- `mode`: `"adaptive"` | `"forced"`
- `maxResolution`: `"720p"` | `"480p"`
- `reason`: `"turn-threshold"` | `"default"`
- 收到 `mode: "forced"` / `maxResolution: "480p"` 时，客户端必须把本地上行视频降级到 480p，直到收到新策略。

### 4.9 `error`

```json
{
  "type": "error",
  "code": "ROOM_FULL",
  "message": "Room is full"
}
```

### 4.10 `pong`

对客户端 `ping` 的响应：

```json
{
  "type": "pong",
  "ts": 1798200000000
}
```

`ts` 原样回显客户端 `ping.ts`；未提供时为 `null`。

建议错误码：

| code | 说明 |
| --- | --- |
| `UNAUTHORIZED` | 连接/鉴权无效 |
| `NOT_PARTICIPANT` | 未通过 join 流程 |
| `ROOM_CLOSED` | 房间已关闭 |
| `ROOM_FULL` | 房间人数已满 |
| `FORBIDDEN` | 非管理员执行管理员操作 |
| `INVALID_MESSAGE` | 消息格式/大小不合法 |
| `RATE_LIMITED` | 操作过于频繁 |
| `TARGET_NOT_FOUND` | 信令目标不存在/已离线 |

---

## 5. WebSocket 关闭码约定

| 关闭码 | 含义 |
| --- | --- |
| `1000` | 正常关闭 |
| `4001` | 房间已被管理员关闭 |
| `4002` | 房间因无人自动关闭 |
| `4003` | 用户被移除/主动离开后关闭 |
| `4004` | 身份失效或未授权 |
| `4005` | 同一用户的新连接替换旧连接 |
| `4008` | 预留：心跳超时/连接失效（当前实现未启用；断线由 WS close + 15 秒宽限处理） |

关闭码需在客户端重连逻辑中区分：`4001`/`4002`/`4004` 不建议自动重连；网络异常导致的其他关闭可按退避重连。

---

## 6. 服务端状态机

### 6.1 房间状态

```text
active
  |-- 管理员 close-room/close -> closed
  |-- 最后一名成员离开且宽限过期 -> closed
  |-- 创建后长期无人连接清理 -> closed
closed
  |-- 不再接受 join
  |-- 不再接受 WebSocket
  |-- 列表页不展示
```

### 6.2 Participant 状态

推荐字段：

```ts
interface ParticipantState {
  userId: string;
  email: string;
  role: "admin" | "member";
  joinOrder: number;
  joinedAt: string;
  leftAt: string | null;
  online: boolean;
  connectionId: string | null;
  lastSeenAt: number | null;
}
```

状态流转：

```text
(join API)
  -> reserved / admitted（未建立 WS）
  -> online（WebSocket 建立）
  -> reconnecting（WebSocket 断开，宽限期内）
  -> online（重连）
  -> left（明确 leave 或宽限超时）
```

### 6.3 断线与定时清理

- 使用 WebSocket Hibernation API 时，通过 `webSocketClose` / `webSocketError` 触发断线处理
- 连接断开后写一个 DO alarm（或利用已有 alarm 记录最近检查时间）：
  - 宽限期内同一 userId 重新建立 WebSocket -> 取消离开
  - 宽限期后仍无连接 -> 执行 leave（更新 D1、迁移管理员、检查房间是否为空）
- 建议常量：
  - `RECONNECT_GRACE_MS = 15_000`
  - `EMPTY_CLOSE_DELAY_MS = 5_000`（可选，与重连宽限合并）
  - `PENDING_ROOM_TTL_MS = 10 * 60 * 1000`（创建后无人进入自动关闭）

---

## 7. WebRTC 信令时序

### 7.1 新成员加入

```text
新成员 A                  DO                    已有成员 B
  |  POST /join            |                         |
  |----------------------->|                         |
  |  join ok + participant |                         |
  |  WS /ws                |                         |
  |----------------------->|                         |
  |  room-state            |                         |
  |<-----------------------|                         |
  |                        | participant-joined      |
  |                        |------------------------>|
  |                        |                         | 创建 RTCPeerConnection
  |                        | signal(offer, to=A)     |
  |                        |<------------------------|
  | signal(offer, from=B)  |                         |
  |<-----------------------|                         |
  | 创建 RTCPeerConnection  |                         |
  | signal(answer, to=B)   |                         |
  |----------------------->| signal(answer, from=A)  |
  |                        |------------------------>|
  | signal(ice, to=B)      |                         |
  |----------------------->| signal(ice, from=A)     |
  |                        |------------------------>|
  | ...双向 ICE candidate 交换 ...                     |
  |<================== SRTP 媒体流 ==================>|
```

### 7.2 成员离开

```text
成员 A 发送 leave / WS 断开超时
  -> DO 标记 A left
  -> DO 广播 participant-left(A)
  -> 其他成员关闭与 A 的 RTCPeerConnection 并移除视频元素
  -> 如 A 是管理员且仍有成员：选择最小 joinOrder 的成员成为管理员，广播 admin-changed
  -> 如无剩余成员：启动自动关闭，broadcast room-closed（如有连接）并关闭
```

### 7.3 管理员指定新管理员

```text
管理员发送 set-admin(userId)
  -> DO 校验 admin 权限 + 目标有效
  -> 更新 DO/D1
  -> 广播 admin-changed
```

---

## 8. Worker 侧推荐实现顺序

1. `POST /api/rooms/:id/join`：鉴权 -> D1 校验房间/密码 -> 调用 DO `/internal/join`
2. `GET /api/rooms/:id/ws`：解析 Cookie / Bearer -> `getAuth().verify` -> 转发 Upgrade 到 DO `/ws`
3. DO `CallRoom`：
   - 初始化/加载房间状态
   - 接受 WebSocket，保存连接 attachment
   - 处理客户端消息
   - 广播事件
   - alarm 处理断线宽限与空房间清理
4. 所有 D1 状态变更保证在 DO 内按串行顺序更新，避免并发加入超员。

---

## 9. 客户端实现检查清单

- [ ] 进入房间前完成 `/api/rooms/:id/join`
- [ ] 获取 TURN 凭据 `/api/turn-credentials`，同一 PeerConnection 复用
- [ ] WebSocket 连接后处理 `room-state`、`participant-joined/left`、`admin-changed`、`signal`、`chat`、`room-closed`
- [ ] 新成员加入时由已有成员发起 offer，处理 glare
- [ ] ICE candidate 在 remote description 设置前临时排队
- [ ] 处理 `room-closed` 并提示用户房间已关闭
- [ ] 断线重连退避策略，区分不可重连关闭码
- [ ] 用户主动离开调用 `leave` 并关闭本地媒体轨道
- [ ] 摄像头/麦克风权限被拒时仍可加入房间与聊天
- [ ] 成员列表根据 `role` / `adminUserId` 显示管理员操作按钮
- [ ] 分享链接根据是否有密码生成，并对带密码链接给出提示
