# Rust 客户端接入 CallRoom 方案（gollum / GPUI）

- 目标：在现有 Rust 桌面应用（`gollum`，GPUI）中，通过同一套 Cloudflare Worker + Durable Object + WebRTC mesh 加入 CallRoom，与浏览器端互通音视频、聊天和成员状态。
- 结论：**服务端无需改动即可支持 Rust 加入已有房间**（`join`、`turn-credentials`、WebSocket 都是标准 HTTP/WS + JSON）；为了共享数据格式和后续扩展，建议新增一份共享 JSON Schema 与代码生成。
- 相关文档：[`README.md`](./README.md)、[`signaling-protocol.md`](./signaling-protocol.md)、[`implementation-audit.md`](./implementation-audit.md)、[`protocol/v1/room-protocol.schema.json`](./protocol/v1/room-protocol.schema.json)

---

## 1. 接入范围与前置条件

Rust 客户端需要完成的事情与浏览器一致：

1. 复用 `gollum-auth` 的 `ebichu.cc` 会话 cookie 鉴权；
2. 调用 `POST /api/rooms/:id/join` 完成密码/容量校验并成为 participant；
3. 调用 `GET /api/turn-credentials` 获取 ICE/TURN 配置；
4. 建立到 `GET /api/rooms/:id/ws` 的 WebSocket；
5. 处理 `room-state`、成员事件、信令、聊天、质量策略和关闭事件；
6. 建立最多 3 条 `RTCPeerConnection`（full mesh）；
7. 本地采集摄像头/麦克风，发送音视频；接收远端音视频并渲染；
8. 断线时按关闭码决定重连或退出，并处理 15 秒服务端重连宽限。

基础地址建议作为配置项：

| 环境 | HTTP Base | WebSocket Base |
| --- | --- | --- |
| 生产 | `https://dashboard.ebichu.cc` | `wss://dashboard.ebichu.cc` |
| 本地 | `http://localhost:4323` | `ws://localhost:4323` |

房间 id 来自分享链接 `/room/:id` 或用户输入；密码来自链接 `?password=` 或用户输入，仅保存在内存中，不落盘。

---

## 2. 鉴权方式

### 2.1 复用 gollum 已有会话

`gollum-auth` 已经实现了登录并持久化 session cookie：

- `AuthClient::session_cookie() -> Option<SessionCookie>`
- `SessionCookie::header_value() -> "__Secure-ebichu_session=<value>"`
- 鉴权服务位于 `crates/gollum-auth/src/auth/cookie.rs`、`client.rs`

Dashboard 的中间件和 WebSocket 路由都支持：

- `Cookie: __Secure-ebichu_session=<value>`（推荐，直接复用 gollum 已存储的 cookie）
- `Authorization: Bearer <session-token>`

生产环境必须使用 HTTPS/WSS；本地调试时注意本地 cookie 名称可能不同，建议在 HTTP/WS 客户端中允许注入完整 `Cookie` header。

### 2.2 HTTP 请求头

```http
POST /api/rooms/Ab3xK9mQ2pLz/join HTTP/1.1
Host: dashboard.ebichu.cc
Content-Type: application/json
Cookie: __Secure-ebichu_session=<value>
```

WebSocket 握手同样携带 Cookie：

```http
GET /api/rooms/Ab3xK9mQ2pLz/ws HTTP/1.1
Host: dashboard.ebichu.cc
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: ...
Sec-WebSocket-Version: 13
Cookie: __Secure-ebichu_session=<value>
```

`401` 表示会话失效：应通过 `gollum-auth` 重新登录后再重试，而不是把 token 放进 URL query。

---

## 3. 共享数据格式与类型

### 3.1 规范文件

已补充中立的协议 schema：

- `docs/room/protocol/v1/room-protocol.schema.json`
- `docs/room/protocol/v1/fixtures/*.json`
- 说明：`docs/room/protocol/README.md`

覆盖：

- HTTP：`JoinRequest`、`JoinResponse`、`JoinError`、`TurnCredentials`
- 公共模型：`RoomSummary`、`RoomParticipant`、`ParticipantPresence`、`ChatMessage`、`QualityPolicy`、`IceCandidateInit`
- 客户端消息：`signal`、`chat`、`media-state`、`relay-state`、`set-admin`、`close-room`、`leave`、`ping`
- 服务端消息：`room-state`、`participant-joined`、`participant-left`、`admin-changed`、`signal`、`chat`、`media-state`、`room-closed`、`quality-policy`、`error`、`pong`

字段约定：

- camelCase；
- `type` 字段区分 WebSocket 顶层消息；
- `signal.data.kind` 区分 `offer` / `answer` / `ice-candidate`；
- 时间使用 ISO-8601 UTC 字符串；
- 新增字段向后兼容；破坏性变更升 `v2`。

### 3.2 Rust 类型生成

建议在 gollum 中新增独立 crate：

```text
crates/
  gollum-room-protocol/     # schema -> Rust 类型（build.rs + typify 或手写 + fixtures 测试）
  gollum-room/              # HTTP / WS / WebRTC / 会话状态机
```

推荐 `gollum-room-protocol` 的 `build.rs` 用 `typify` 从 schema 生成类型，或手写 `serde` 类型并用 `fixtures` 做契约测试。注意以下 serde 映射：

- `self` 是 Rust 关键字：`#[serde(rename = "self")] pub self_: ParticipantPresence`
- 顶层消息使用 `#[serde(tag = "type", rename_all = "kebab-case")]`；如果内部标签 enum 无法容忍未知消息类型，可以先反序列化为 `{ "type": String, "payload": serde_json::Value }`，再按 `type` 分发，未知类型只记录日志，不中断连接。
- `signal.data` 使用：

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum SignalData {
    Offer { sdp: String },
    Answer { sdp: String },
    IceCandidate { candidate: IceCandidateInit },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IceCandidateInit {
    pub candidate: String,
    #[serde(default)]
    pub sdp_mid: Option<String>,
    #[serde(default)]
    pub sdp_m_line_index: Option<u32>,
    #[serde(default)]
    pub username_fragment: Option<String>,
}
```

- 客户端发送消息使用 `#[serde(rename = "signal")]` 等显式命名，确保与服务端完全一致。
- `ParticipantPresence` 继承 `RoomParticipant` 并多一个 `online: bool`；`room-state.self` 也带 `online: true`。
- `participant-left.newAdminUserId` 可能缺失，`ChatMessage.text` 最多 2000 字符；服务端单条 WS 消息上限 32KB。
- 当前服务端不会发送 WebRTC 的 `end-of-candidates` 事件；不要在 Rust 端依赖它，使用 trickle ICE + 连接状态判断。

### 3.3 TypeScript 侧同步

Dashboard 当前类型在 `src/lib/room/types.ts` 和 `RoomPage.tsx`/`useRoomMedia.ts` 中手写。建议后续至少做两件事：

1. CI 已通过 `tests/room-integration.test.mjs` 对真实 Worker/DO 的 HTTP 与 WebSocket 响应做 schema 校验（`npm run test:integration`），fixtures 自身由 `npm run test:contract` 校验；
2. 可选使用 `json-schema-to-typescript` 生成 dashboard 侧类型，逐步替换手写类型。

> 已知局限：dashboard 的 TypeScript 类型仍为手写，编译期不与 schema 联动，由上述运行时集成测试在 CI 中拦截结构漂移。

---

## 4. Rust 客户端分层设计

建议模块划分：

```text
crates/gollum-room/
├── src/lib.rs
├── src/http.rs          # join / turn-credentials / 错误映射
├── src/ws.rs            # tokio-tungstenite、握手 header、重连
├── src/session.rs       # RoomSession actor：状态机、命令/事件通道
├── src/webrtc/
│   ├── mod.rs           # PeerMap、协商调度
│   ├── peer.rs          # 单 PeerConnection 生命周期、glare、ICE 队列
│   ├── capture.rs       # 摄像头 + 麦克风采集
│   ├── codec.rs         # VP8 / Opus 编解码
│   ├── playout.rs       # 远端音频播放、视频帧输出
│   └── stats.rs         # getStats、relay-state、quality-policy
└── src/model.rs         # UI 状态（成员、聊天、连接状态、音量）
```

推荐并发模型：

- `RoomSession` 作为 actor 独占 WebSocket 和 PeerConnection 集合；
- GPUI UI 线程通过 `tokio::sync::mpsc` / `gpui` 的异步通道发送命令：
  `Join`、`Leave`、`SendChat`、`ToggleMic`、`ToggleCamera`、`SetAdmin`、`CloseRoom`；
- Session 通过事件通道向 UI 推送：
  `RoomState`、`ParticipantChanged`、`Chat`、`PeerState`、`LocalMediaChanged`、`RemoteVideoFrame`、`Closed`、`Error`；
- 视频解码和音频处理放在 tokio 任务/专用线程，**绝不阻塞 GPUI 主线程**；帧队列使用有界队列，积压时丢旧帧降低延迟。

---

## 5. 加入房间流程

### 5.1 时序

```text
Rust App                    Worker / DO                      其他成员
   |  POST /api/rooms/:id/join  |                                 |
   |--------------------------->|                                 |
   |  JoinResponse(room,self)   |                                 |
   |<---------------------------|                                 |
   |  GET /api/turn-credentials |                                 |
   |--------------------------->|                                 |
   |  TurnCredentials           |                                 |
   |<---------------------------|                                 |
   |  WS /api/rooms/:id/ws      |                                 |
   |--------------------------->|                                 |
   |  room-state                |  participant-joined             |
   |<---------------------------|-------------------------------->|
   |                            |                                 | 已有成员创建 offer
   |  signal(offer, from=B)     |                                 |
   |<---------------------------|                                 |
   |  创建 RTCPeerConnection     |                                 |
   |  signal(answer, to=B)      |                                 |
   |--------------------------->|-------------------------------->|
   |  trickle ICE candidates    |                                 |
   |<===================== SRTP 媒体 ============================>|
```

### 5.2 步骤

1. **Join**：`POST /api/rooms/:id/join`，body 为 `{}` 或 `{"password":"..."}`。
   - 成功：保存 `room`、`participant` 和当前 `participants`；
   - 错误：按 `code` 处理：
     - `401 UNAUTHORIZED`：重新登录；
     - `404 ROOM_NOT_FOUND`；
     - `409 ROOM_CLOSED` / `ROOM_FULL`；
     - `403 PASSWORD_REQUIRED` / `INVALID_PASSWORD`：展示密码输入框。
2. **TURN**：`GET /api/turn-credentials`，解析 `iceServers`、`expiresAt`（约 4 小时有效）。同一 PeerConnection 复用；重连或临近过期时重新请求。可同时加入默认 STUN（与 Web 端 `DEFAULT_ICE_SERVERS` 对齐）。
3. **WebSocket**：建立到 `/api/rooms/:id/ws` 的连接，携带 Cookie。
4. **`room-state`**：
   - 更新本地房间快照、成员在线列表、最近聊天；
   - **不要主动向已有在线成员发 offer**（由旧成员发起，避免双方同时 offer）；
   - 清理不在线成员的旧 PeerConnection。
5. **offer 发起规则（必须与 Web 端一致）**：
   - 已有成员收到 `participant-joined(user)`：关闭旧的 `PeerConnection`（如存在），创建新的 `PeerConnection`，加入本地音视频轨道；若没有本地媒体轨道则添加 `recvonly` 的 audio/video transceiver，然后创建 offer 并发送 `signal`；
   - 新加入成员收到已有成员的 offer：创建 `PeerConnection`，`set_remote_description(offer)`，加入本地轨道/recvonly transceiver，创建 answer 并发送 `signal`；
   - `participant-left`：关闭对应 PeerConnection，清理其编解码器和 UI 画面。
6. **ICE candidate**：
   - 收到 `ice-candidate` 时若尚未设置远端 description，先按 `from` 排队；
   - `set_remote_description` 后依次 `add_ice_candidate`；
   - 本端 `on_ice_candidate` 产生 candidate 后立即发送 `{"type":"signal","to":remote,"data":{"kind":"ice-candidate","candidate":{...}}}`；忽略 candidate 为 `None` 的结束事件。
7. **glare 处理**：
   - 与 Web 端保持一致：`polite = self_user_id > peer_id`（字符串比较）；
   - 非 polite 一方在 `making_offer || signaling_state != Stable` 时忽略对方的 offer；
   - polite 一方在冲突时回滚/放弃本地 offer 并接受对端 offer（webrtc-rs 如支持 rollback 需显式执行 rollback；需做专门测试）。

### 5.3 本地媒体变化

- 用户后开启摄像头/麦克风时，新增/替换轨道会触发 renegotiation：
  - 由发起方发送新的 offer；
  - 对端 answer 后完成协商；如果双方同时触发，走同一套 polite 规则。
- 摄像头/麦克风开关通过 `media-state` 广播 `{ camera, microphone }`，让其他成员更新占位 UI。
- 无摄像头/麦克风也可加入：添加 `recvonly` transceiver，仍能接收远端媒体与聊天。

---

## 6. WebRTC 媒体栈选型

### 6.1 推荐：`webrtc`（webrtc-rs）+ 原生采集/编解码

- PeerConnection/ICE/DTLS/SRTP/TURN：`webrtc` crate；
- 采集：摄像头使用跨平台库（如 `nokhwa`）或平台 API（macOS AVFoundation / Windows MediaFoundation / Linux V4L2）；麦克风使用 `cpal`；
- 编码/解码：
  - 视频优先 **VP8 + Opus**（浏览器普遍支持；`vpx`/libvpx 编解码，后续可加 H.264 硬件编码）；
  - 音频 **Opus**（48kHz，20ms 帧）；
- 发送：将编码后的 VP8/Opus 样本交给 `TrackLocalStaticSample`（或 RTP 轨道实现）；
- 接收：`on_track` 获取远端轨道，读取 RTP 包后交给 VP8/Opus 解码器；
- 渲染：解码为 I420 后转 RGBA/BGRA，有界队列提交给 GPUI 的图片/纹理元素；音频帧送入 `cpal` 输出缓冲。

### 6.2 备选：GStreamer `webrtcbin`

如果不想自己接摄像头采集、VP8/Opus 编解码和音画同步，可以用 GStreamer：

- `webrtcbin` 负责 PeerConnection/ICE/TURN；
- 本地 pipeline 负责采集、编码、RTP；远端 RTP 进入 `decodebin` + `appsink`；
- `appsink` 拿到的帧转为 GPUI 纹理。

代价是需要打包 GStreamer 运行时和插件（macOS/Windows/Linux 分发更重），但对“尽快跑通多端视频通话”更省事。`str0m` 更底层（sans-IO），需要自行组合 ICE/TURN/编解码，不建议作为第一版方案。

### 6.3 采集与展示策略（与当前 Web 端对齐）

- 当前 Web 端采集宽高比：
  - 桌面：`4:3`（例如 720p 目标 `960×720`）
  - 移动端竖屏：`9:16`（`720×1280`）
  - 移动端横屏：`16:9`（`1280×720`）
- Rust 桌面应用建议默认 `4:3` 采集（如 `960×720`，24–30fps）；接收远端任意宽高比，**视频框统一 4:3，内容 contain 居中留黑边**。
- 视频预设：
  - 720p：短边 720（4:3 为 960×720），最大码率约 `1_500_000` bps；
  - 480p：短边 480（4:3 为 640×480），最大码率约 `800_000` bps。
- 需要实现与 Web 端一致的质量策略：
  - 每约 5 秒采集一次 stats；
  - 当前选中的 ICE candidate pair 的 local/remote `candidateType == "relay"` 时，向服务端发送 `{"type":"relay-state","relay":true}`（状态变化时才发）；
  - 收到 `quality-policy`：
    - `mode == "forced" && maxResolution == "480p"`：强制降低采集分辨率/发送码率到 480p；
    - `mode == "adaptive"`：根据可用发送带宽自适应降级/升级（Web 端参考阈值：低于约 900kbps 连续 2 次检查降 480p，高于约 1.2Mbps 连续 3 次检查升 720p）。
- 音频码率、回声消除/降噪：Rust 桌面端若使用系统采集，需评估是否启用平台 AEC/NS；至少保证 Opus 48kHz，必要时提示用户佩戴耳机。

---

## 7. 消息处理细节

### 7.1 必须处理的客户端 -> 服务端消息

| 消息 | 时机 | 说明 |
| --- | --- | --- |
| `signal` | 协商 | `offer` / `answer` / `ice-candidate` |
| `chat` | 发送文本 | 2000 字符限制；服务端每秒最多 5 条 |
| `media-state` | 摄像头/麦克风变化 | 初始媒体就绪后也应发送一次 |
| `relay-state` | TURN 状态变化 | 根据选中 candidate pair 统计 |
| `leave` | 用户主动离开 | 发送后关闭 WS 和本地轨道 |
| `ping` | 可选 | 服务端回复 `pong`（当前服务端无心跳超时清理） |
| `set-admin` / `close-room` | 管理员操作（可选） | 需要管理员权限 |

### 7.2 服务端 -> 客户端消息

- `room-state`：全量快照，重连后也会重新收到；用它重置成员在线状态和最近消息。
- `participant-joined`：旧成员立即发起 offer（见 5.2）。
- `participant-left`：关闭 PeerConnection，清理音视频解码资源；若带 `newAdminUserId` 可同时更新管理员缓存；通常随后还会收到 `admin-changed`。
- `admin-changed`：更新管理员和完整成员列表。
- `signal`：只接受同一房间、非自己发送的消息；按 `from` 路由到对应 Peer。
- `chat`：用 `message.id` 去重，保留本地最近 200 条（与 Web 端一致），新增到 UI。
- `media-state`：更新对应成员的摄像头/麦克风状态。
- `room-closed`：停止重连、关闭所有 PeerConnection、清理本地媒体，回到房间列表/关闭提示页。
- `quality-policy`：应用分辨率/码率策略。
- `error`：把 `code`/`message` 反馈到 UI，不退出连接（除非随后 WS 被关闭）。
- `pong`：记录心跳 RTT（可选）。

### 7.3 WebSocket 关闭码

| 关闭码 | 处理 |
| --- | --- |
| `1000` | 正常关闭，不重连 |
| `4001` | 房间被管理员关闭，不重连，停止媒体 |
| `4002` | 房间因无人自动关闭，不重连 |
| `4003` | 已离开/被移除，不重连，回到列表 |
| `4004` | 身份失效，不重连，要求重新登录 |
| `4005` | 被同用户新连接替换，不重连 |
| 其他/网络错误 | 指数退避重连：1s、2s、4s、8s、10s 封顶；服务端保留 participant 15 秒宽限 |

重连成功后：

1. 收到新的 `room-state`；
2. 其他成员会收到 `participant-joined` 并重新向本端发起 offer；
3. 本端按 5.2 的接收方逻辑重建/接受 PeerConnection；
4. 如果本地媒体仍在，可复用轨道，避免重复申请摄像头权限。

---

## 8. UI 集成（GPUI）

建议 UI 状态：

```text
RoomViewState {
  room: Option<RoomSummary>,
  participants: Vec<ParticipantPresence>,
  self_user_id: Option<String>,
  connection: Disconnected | Connecting | Connected | Reconnecting | Closed,
  peers: HashMap<UserId, PeerViewState>,   // connecting/connected/failed + fps/bitrate
  chat: Vec<ChatMessage>,
  local_camera_on: bool,
  local_mic_on: bool,
  media_error: Option<String>,
  quality: QualityPolicy,
}
```

界面建议：

- 视频网格：每个成员一个 4:3 视频框，远端画面 contain 居中；无画面时显示头像 email；
- 本地/远端音量条可复用 5 级圆角矩形样式；
- 成员列表显示在线状态、管理员标识，管理员可执行转移管理员/关闭房间；
- 聊天面板 + 错误提示 + 连接状态；
- 离开按钮必须发送 `leave` 后关闭 WS、停止所有本地轨道和 PeerConnection。

---

## 9. 服务端配套改动

Rust 客户端加入已有房间只需要现有 `join` / `turn-credentials` / WebSocket 接口。当前已同步提供以下配套：

1. **房间列表/创建 REST API（已新增）**
   - `GET /api/rooms`（Cookie/Bearer）→ `{ "rooms": RoomSummary[] }`
   - `POST /api/rooms`（Cookie/Bearer）→ 创建房间并初始化 DO，返回 `{ "room": RoomSummary }`
   - 请求体与协议见 `protocol/v1/room-protocol.schema.json` 的 `CreateRoomRequest` / `RoomListResponse` / `CreateRoomResponse`。
2. **质量策略与管理员转移（已修复）**
   - 成员离开/宽限超时后会重新评估并广播 `quality-policy`；
   - 管理员离开转移优先选择在线成员。
3. **协议版本字段（可选后续）**
   - 可在 `room-state` 中增加可选 `protocolVersion: 1`，方便后续兼容演进。
4. **心跳超时（尚未启用）**
   - 服务端目前只回显 `pong`，不会发送 `4008`；断线依赖 WebSocket close + 15 秒宽限。Rust 端可按需发送应用层 `ping`，但不要依赖服务端心跳踢线。

---

## 10. 实施阶段与验收

### Phase R1：协议与 HTTP/WS

- 新增 `gollum-room-protocol`（schema 生成 + fixtures 测试）；
- `gollum-auth` 复用 session cookie；
- 实现 join、turn-credentials、WS 握手、消息收发、基础房间状态；
- 验收：Rust 能加入无密码/有密码房间，收到 `room-state`，发送聊天并在浏览器显示。

### Phase R2：单 Peer 音视频互通

- 接入 `webrtc` crate，完成 offer/answer/ICE 排队/glare；
- 接入 Opus + VP8 编解码、摄像头/麦克风采集和 GPUI 视频渲染；
- 验收：
  - 浏览器先进入，Rust 后进入：浏览器发起 offer，Rust 显示浏览器画面，浏览器显示 Rust 画面；
  - Rust 先进入，浏览器后进入：Rust 收到 `participant-joined` 主动发起 offer；
  - 双端摄像头/麦克风开关与 `media-state` 同步。

### Phase R3：多成员、TURN、质量与重连

- PeerMap 支持最多 3 个并发 Peer；
- TURN candidate pair 检测、`relay-state`、强制/自适应 480p；
- WS 断线重连、关闭码处理、leave/room-closed 清理；
- 验收：4 人房间（Web + Rust 混合）、强制 TURN、断网重连、管理员关闭/转移、房间满/密码错误。

### Phase R4：体验与稳定性

- 有界帧队列、音画同步、音量条、无媒体加入、CPU/内存优化；
- macOS/Windows 权限与打包配置（`NSCameraUsageDescription` / `NSMicrophoneUsageDescription` 等）；
- 多客户端压力与长时间通话测试。

---

## 11. 主要风险

| 风险 | 应对 |
| --- | --- |
| 浏览器与 Rust 编解码不匹配 | 第一版锁定 VP8 + Opus；通过 SDP codec 偏好确保优先；H264/VP9 作为后续 |
| webrtc-rs 需要自行接编解码 | 先用小 demo 验证 libvpx/opus 与浏览器互通；必要时切换 GStreamer webrtcbin |
| GPUI 主线程卡顿 | 解码/采集/网络全部放 tokio/专用线程；帧队列有界并丢旧帧 |
| TURN UDP 受限 | `/api/turn-credentials` 同时提供 UDP/TCP；客户端正确配置 ICE servers 并允许回退 |
| Cookie 域名/开发环境不一致 | 统一给 HTTP/WS 客户端注入 cookie header；生产强制 HTTPS/WSS |
| 浏览器/桌面端协议漂移 | 以 `docs/room/protocol/v1/room-protocol.schema.json` 为唯一契约，fixtures 进 dashboard CI 与 gollum `cargo test` |
