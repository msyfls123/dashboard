# Health 页面需求文档（草案，待审阅）

- 页面路由：`/health`
- 文档状态：已实现主要功能，热量计算与折线图已补充
- 目标：登录用户可以在一个页面内完成华为运动健康数据同步、身高体重维护、运动记录，并查看每日运动量目标、运动耗能估算与当日累计运动量折线图。

---

## 1. 项目现状（供方案对齐）

| 项目 | 当前实现 |
| --- | --- |
| 框架 | Astro 7 + React 19 + Tailwind CSS 4，部署在 Cloudflare Workers |
| 鉴权 | `@ebichu-cc/auth`，共享 `ebichu.cc` 会话 Cookie；`src/middleware.ts` 校验后将用户写入 `Astro.locals.user` |
| 数据库 | `wrangler.jsonc` 中 `HEALTH_DB` 绑定到 `misc` 数据库（id: `996b0ca1-b428-49b5-b675-a9d17d86376b`），迁移目录 `migrations/health`，迁移表 `health_migrations`（目前为空） |
| KV | `CHARGING_SPOT_KV`（当前用于充电记录） |
| 服务端调用约定 | `src/actions/*.ts` 使用 `defineAction` + `astro/zod`，统一在 `src/actions/index.ts` 注册 |
| 页面结构 | `src/pages/**` + `Layout.astro` + React 组件；已有页面如 `/parking/charging`、`/bucket` |
| 定时任务 | 目前未配置 `triggers.crons`，也没有自定义 `scheduled` 入口 |

> 说明：`HEALTH_DB` 已存在，因此步数、心率、运动记录、身高体重档案都可以写入 `misc` 数据库；华为 OAuth 凭据作为 Worker Secret 管理。

---

## 2. 页面访问控制

1. `/health` 需要登录后才能访问。
2. 未登录访问 `/health` 时：
   - 建议方案（待确认）：服务端重定向到登录页，并携带 `return_to=/health`（登录地址沿用 `UserMenu.tsx` 的约定：生产为 `https://login.ebichu.cc/login`，开发为 `http://localhost:4321/login`）。
   - 备选：页面内展示登录提示和登录按钮。
3. 页面内所有数据读写 Action 都必须在服务端再次校验 `context.locals.user`，未登录返回 `UNAUTHORIZED`，不能只依赖页面拦截。
4. 所有用户数据按 `user_id` 隔离（来自共享会话中的用户标识）。
5. 在首页导航 `links` 中增加 `Health -> /health` 入口。

---

## 3. 功能一：华为运动健康接入与同步

### 3.1 授权流程

- 采用华为 Health Kit 的 OAuth 2.0 授权码流程，用户主动点击“授权/连接华为运动健康”后跳转华为授权页。
- 回调地址建议使用本 Worker 下的路由：`/health/oauth/callback`（开发/生产域名按部署环境配置）。
- 授权流程需带 `state` 参数用于 CSRF 防护，回调后校验 `state`。
- 需要申请/配置的内容（前置条件）：
  - 在华为开发者联盟创建应用并开通 Health Kit 能力；
  - 申请读取步数（steps）、心率（heart rate）的数据权限/scope；
  - 配置 OAuth 回调地址、Client ID、Client Secret；
  - Worker Secrets：`HUAWEI_CLIENT_ID`、`HUAWEI_CLIENT_SECRET`（名称可调整）。
- 保存授权信息：`access_token`、`refresh_token`、`expires_at`、`scope`、`connected_at` 等，写入 `misc` 数据库；token 仅服务端使用，不返回给浏览器。
- token 过期时通过 `refresh_token` 自动刷新；刷新失败或用户撤销授权时，标记连接失效并提示用户重新授权。

> 实现前需要对照华为 Health Kit 官方文档确认具体接口地址、scope 名称、可获取的数据粒度（样本/日汇总）与查询参数。心率为可选能力：如果应用权限、用户授权或设备不支持，页面显示“暂无心率数据/当前不支持”，不影响步数同步。

### 3.2 同步内容

- 步数：至少获取授权用户每日总步数，写入按日汇总表。
- 心率：如 API 权限与设备支持，获取当日心率样本并汇总（建议保存日均、最低、最高，或保存原始样本后再聚合，具体粒度待确认）。
- 同步日期范围：
  - 每日定时任务：同步当天（GMT+8）。
  - 手动同步：至少同步当天；是否支持回填最近 N 天历史数据待确认（建议首次授权后可回填最近 7 或 30 天）。
- 同步结果需幂等：同一天重复同步时更新/覆盖当日记录，不产生重复数据。

### 3.3 触发方式

1. **手动同步**：页面提供“同步”按钮，调用服务端 Action 主动拉取并写入数据库；同步期间按钮展示 loading/禁用状态；完成后刷新页面数据并展示最近同步时间。
2. **自动同步**：通过 Cloudflare Worker Cron Trigger 每天 **22:00（GMT+8）** 执行一次。
   - Cloudflare Cron 使用 UTC 时间，GMT+8 的 22:00 对应 UTC 14:00，Cron 表达式：`0 14 * * *`。
   - 遍历所有已授权用户，依次刷新 token（若有需要）并同步当日数据，单个用户失败不影响其他用户，记录错误日志。
   - 需配置 `wrangler.jsonc` 的 `triggers.crons`，并增加自定义 Worker 入口包装 Astro 的 fetch handler 与 `scheduled` handler（具体入口文件方式实现时验证 `@astrojs/cloudflare` 的支持方式）。
   - 建议记录同步日志（触发方式、成功/失败、错误信息、同步时间），方便排查问题。

### 3.4 数据表（草案）

都位于 `misc` 数据库，通过 `HEALTH_DB` 访问，迁移文件放在 `migrations/health/`。

```sql
-- 华为授权连接信息
CREATE TABLE health_connections (
  user_id      TEXT PRIMARY KEY,
  provider     TEXT NOT NULL DEFAULT 'huawei',
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  expires_at   INTEGER NOT NULL,        -- Unix 秒或毫秒，实现时统一
  scope        TEXT,
  connected_at TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- 每日步数 / 心率汇总
CREATE TABLE health_daily_metrics (
  user_id        TEXT NOT NULL,
  date           TEXT NOT NULL,          -- GMT+8 的 YYYY-MM-DD
  steps          INTEGER,                -- 华为同步步数
  manual_steps   INTEGER,                -- 用户手动填写的备用步数
  heart_rate_avg REAL,
  heart_rate_min INTEGER,
  heart_rate_max INTEGER,
  synced_at      TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);

-- 同步日志（可选，建议保留）
CREATE TABLE health_sync_logs (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  trigger    TEXT NOT NULL,              -- 'manual' | 'schedule'
  status     TEXT NOT NULL,              -- 'success' | 'failed'
  message    TEXT,
  synced_at  TEXT NOT NULL
);
```

> 时区约定：数据库存 UTC 时间戳或带时区的 ISO 字符串，按日汇总的 `date` 使用 GMT+8 自然日。

---

## 4. 功能二：基础信息档案（身高、体重、出生年份、性别）

- 用户可以在 `/health` 页面填写/修改身高（cm）、体重（kg）、出生年份和性别；年龄由出生年份自动计算，无需每年调整。
- 基础信息应保持稳定，即一次填写后持久保存，后续访问自动读取，不随运动记录变化。
- 展示状态：标签加粗放在上方，数值使用更大的字号，整块面板紧凑排列；面板右上角提供 Edit 按钮，点击后整块切换为编辑状态，所有字段一起提交。
- 存放位置比较：
  - **方案 A（推荐）：`misc` 数据库表 `health_profiles`**。健康数据都在同一数据库，便于后续按用户查询和关联计算；D1 强一致，适合持久档案。
  - 方案 B：KV，key 形如 `health:profile:{userId}`。实现简单但 KV 最终一致，且与健康数据分散在不同存储。
- 推荐表结构：

```sql
CREATE TABLE health_profiles (
  user_id    TEXT PRIMARY KEY,
  height_cm  REAL NOT NULL,
  weight_kg  REAL NOT NULL,
  gender     TEXT,                       -- male | female
  birth_year INTEGER,
  updated_at TEXT NOT NULL
);
```

- 页面需对输入做校验（身高、体重、出生年份处于合理范围，性别为男/女），并展示最近更新时间。
- 出生年份（用于计算年龄）和性别同时用于后续 BMI / 基础代谢 / 每日目标计算（见第 6 节）。

---

## 5. 功能三：运动记录

### 5.1 支持的运动类型

| 运动 | 标识（建议） | 输入方式 | 单位 | 备注 |
| --- | --- | --- | --- | --- |
| 跑步 | `running` | 时长（时/分/秒） | 秒（输入按 xx 时 xx 分 xx 秒） | |
| 深蹲 | `squat` | 次数 | 次 | |
| 杠铃弯举 | `barbell_curl` | 次数 | 次 | 重量固定为 15kg，用于耗能估算 |
| 俯卧撑 | `pushup` | 次数 | 次 | |
| 卷腹 | `crunch` | 次数 | 次 | 原 `situp`，通过迁移 `0004_situp_to_crunch.sql` 重命名 |
| 平板支撑 | `plank` | 时长（时/分/秒） | 秒（输入按 xx 时 xx 分 xx 秒） | |
| 高抬腿 | `high_knees` | 次数 | 次 | |

### 5.2 记录规则

- 用户选择某项运动后输入时长或次数，点击添加生成一条记录。
- 同一项运动可以多次输入（例如跑步两次：一次 50 分钟、一次 30 分钟）。
- 每条记录独立保存，并带有记录时间（`recorded_at`）。
- 当前支持修改每次记录的时长或次数以及删除记录；修改记录时间后续可按需要补充。
- 记录时间默认取提交时的当前时间；是否允许用户手动选择/调整记录时间待确认（因为折线图以记录时间为横轴位置）。
- 时长类运动（跑步、平板支撑）输入按 xx 时 xx 分 xx 秒，存储精确到秒；次数类运动必须为正整数。
- 输入校验：时长和次数必须为正数，次数为整数，设置合理上限防止误输入。

### 5.3 数据表（草案）

```sql
CREATE TABLE health_exercise_records (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  type        TEXT NOT NULL,             -- running | squat | barbell_curl | pushup | crunch | plank | high_knees
  metric_type TEXT NOT NULL,             -- duration | reps
  amount      REAL NOT NULL,             -- 时长类为秒数，次数类为次数
  recorded_at TEXT NOT NULL,             -- 记录时间
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE INDEX idx_health_exercise_user_time
  ON health_exercise_records (user_id, recorded_at);
```

> 运动类型与单位建议定义在前端/服务端共享的 `consts` 文件中，前端选择类型后只展示对应输入项。

---

## 6. 功能四：每日所需运动量与耗能展示

### 6.1 每日所需运动量估算

- 根据用户身高、体重估算每日所需运动量，并在页面展示计算依据和参考网址。
- 建议展示内容：
  - BMI = 体重(kg) / 身高(m)²（由身高体重直接得出）。
  - 基础代谢 BMR / 每日总消耗 TDEE（基础信息已补充出生年份和性别，年龄由出生年份自动计算，后续可按 Mifflin-St Jeor 等公式计算，具体公式与系数待实现时确认）。
  - 每日运动量目标（kcal/天）。
- 建议的默认目标算法（待确认，常量统一放在 `consts` 中便于调整）：
  - 参考 WHO 每周 150–300 分钟中等强度身体活动建议，取每周 300 分钟中等强度活动，按中等强度约 `4.0 METs` 估算：
    - `每日目标(kcal) = 4.0 × 体重(kg) × (300 / 60) / 7 ≈ 2.86 × 体重(kg)`
    - 例如 70kg 用户约为 200 kcal/天。
  - 页面需同时显示公式说明、默认活动和时长假设、参考网址：
    - WHO 身体活动和久坐行为指南：https://www.who.int/publications/i/item/9789240015128
    - 体力活动能量消耗 Compendium：https://pacompendium.com/
  - 若后续引入 BMR/TDEE：可参考 Mifflin-St Jeor 公式（https://pubmed.ncbi.nlm.nih.gov/2305711/），需要用户性别和年龄（由出生年份计算），且要确定久坐/活动系数与目标设定方式。

### 6.2 每种运动的耗能估算

统一使用 MET 公式：`耗能(kcal) = MET × 体重(kg) × 时长(h)`。

- 时长类运动（跑步、平板支撑）：直接使用用户输入的时长。
- 次数类运动（深蹲、杠铃弯举、俯卧撑、卷腹）：按假设动作频率将次数换算为等效时长，再套用 MET 公式；杠铃弯举额外计入 15kg 负重。

建议初始参数（均为可调整的估算假设，需在界面小字中说明）：

| 运动 | MET（建议） | 次数→时长假设 | 耗能计算方式 |
| --- | --- | --- | --- |
| 跑步 | 8.0（约 8km/h 慢跑） | — | `8.0 × 体重 × 秒 / 3600` |
| 平板支撑 | 3.0 | — | `3.0 × 体重 × 秒 / 3600` |
| 深蹲 | 5.0 | 20 次/分钟 | `5.0 × 体重 × (次数 / 20) / 60` |
| 杠铃弯举（15kg） | 3.5 | 15 次/分钟 | `3.5 × 体重 × (次数 / 15) / 60 + 次数 × 0.05`（每次约 0.05 kcal 负重附加） |
| 俯卧撑 | 4.0 | 20 次/分钟 | `4.0 × 体重 × (次数 / 20) / 60` |
| 卷腹 | 4.0 | 20 次/分钟 | `4.0 × 体重 × (次数 / 20) / 60` |
| 高抬腿 | 5.0 | 40 次/分钟 | `5.0 × 体重 × (次数 / 40) / 60` |

> 以上 MET 与频率为估算值，参考 Compendium of Physical Activities 与常见自重训练估算。实现中参数统一存放在 `src/consts/health.ts` 的 `HEALTH_EXERCISE_TYPES` / `HEALTH_ENERGY_CONSTANTS`，可在页面说明中展示计算方式。
>
> 步数耗能：按步行约 `3.0 MET`、步频约 `100 步/分钟` 估算：
> `步数耗能(kcal) = 3.0 × 体重(kg) × (步数 / 100) / 60 = 0.0005 × 体重(kg) × 步数`。
> 例如 70kg 用户走 10000 步约消耗 350 kcal。

### 6.3 Grid 展示

- 页面以 grid 卡片形式展示数据，每个卡片包含主数值 + 小字计算方式。
- 建议卡片内容（具体布局实现时可调整）：
  - 每日所需运动量（目标 kcal）及计算依据
  - BMI（附公式）
  - 当日步数 + 步数估算耗能
  - 当日心率（如有：日均/最低/最高）
  - 每种运动的当日汇总耗能（6 种运动）
  - 当日总运动耗能（步数 + 所有运动记录）
- 每个卡片下方以小字标明计算方式（如 `MET × 体重 × 时长`，并展示当前使用的体重、MET、次数/时长等参数）。
- 页面提供可展开/查看的“计算依据与参考网址”，至少包含第 6.1 节中的参考链接。

---

## 7. 功能五：当日累计运动量折线图

### 7.1 图表要求

- 位于 grid 下方，使用 `d3` 绘制。
- 展示三条线：
  1. 期望运动耗能线：根据基础信息中的体重计算每日目标，水平虚线；
  2. 步行耗能线：从 0 点按斜率线性增长至当前时间（或历史日 24:00）的虚线；
  3. 总耗能线：步行耗能 + 所有运动耗能的累计折线，实线，运动记录时刻形成累计跃升。
- X 轴固定展示完整 24 小时（00:00–24:00），当天数据线只绘制到当前时间。
- 交互：
  - 鼠标悬浮或移动端点击图表时，当前横坐标显示竖向参考线及 tooltip，展示期望热量、步行热量、当前热量三个值；
  - 竖向参考线按 5 分钟颗粒度步进，靠近运动记录顶点时自动吸附到该运动时刻；
  - 靠近运动记录顶点时，tooltip 额外展示该顶点的运动项目、时长/次数与耗能；
  - 支持滚轮 / 双指缩放，横向滚动或 Shift+滚轮平移可见时间段，并提供重置缩放按钮。
- 最近 7 天查看：使用 shadcn `Calendar` 组件切换日期；既无步数也无运动记录的日期不可点击。历史日期详情按需调用 `health.getDay`，缓存方案见 `docs/health-cache.md`。
- 历史日期按 24:00 结束展示完整一天；当天按当前时间结束。
- Y 轴：总运动量（累计 kcal）。
- X 轴：时间（当日 GMT+8 时间轴）。
- 曲线/折线由 `0 点`、每条运动记录时刻（共 n 次，若有多次记录则 n 个时刻）以及 `当前时间` 共 **n + 2 个点**构成（同一时刻的记录建议合并/累加处理）。
- 步数能量按时间均匀分摊：
  - 设当天总步数耗能为 `S` kcal，当前时间为 `T_now`，从 0 点到当前时间经过的小时数为 `H = (T_now - 0点) / 1小时`。
  - 步数在任意时刻 `t` 的累计耗能：`S × (t - 0点) / (T_now - 0点)`。
  - 斜率即 `S / H` kcal/h。示例：当前 10:00，走了 10000 步，假设步行总消耗热量为 1000 kcal，则斜率为 `1000 / 10 = 100 kcal/h`。
- 其他运动（跑步、深蹲等）：
  - 以记录时间 `recorded_at` 为准，在对应时刻直接加总该次运动耗能（在折线上表现为该时刻的累计值跃升）。
  - 在记录时刻 `t_i` 的点值 = 步数截至 `t_i` 的累计耗能 + 所有记录时间 `<= t_i` 的运动耗能之和。
- 最终点（当前时间）值 = 当时全部步数耗能 + 当日所有运动耗能总和。

### 7.2 数据点定义（示例）

设记录时刻按时间排序为 `t1, t2, ..., tn`，当前时刻为 `now`：

| 点 | 时间 | 累计运动量 Y |
| --- | --- | --- |
| P0 | 当日 00:00 | 0 |
| Pi (i=1..n) | 第 i 条运动记录时刻 | `stepEnergy(ti) + Σ 运动耗能(记录时间 ≤ ti)` |
| P(n+1) | 当前时间 now | `stepEnergy(now) + Σ 全部运动耗能` |

> 若同一时刻存在多条记录，建议合并为同一 X 坐标并累加；若运动记录时间晚于当前时间，是否允许保存/如何展示待确认。

### 7.3 边界情况

- 当日无步数或未授权华为健康：步数部分按 0 处理，仅展示运动记录造成的阶梯折线。
- 当日无步数且无运动记录：展示一条从 0 开始的水平线或空状态提示。
- 当前时间接近 00:00 时避免除以 0（步数斜率为 0 或按最短时间保护）。
- 用户修改运动记录次数/时长后，折线图与 grid 数据需同步重新计算。
- 跨日：页面默认展示 GMT+8 当天的数据；历史日期查看/切换是否在本次范围内待确认（本次暂按当天实现）。

---

## 8. 页面布局草案

```text
/health
├── 头部：Health 标题 / 当前用户状态
├── 1. 基础信息 panel
│   ├── 展示：身高 / 体重 / 年龄（由出生年份计算）/ 性别
│   │   ├── 标签加粗放在上方
│   │   └── 数值使用较大字号，整体紧凑排列
│   └── 右上角 Edit 按钮：点击后整块进入编辑状态，所有字段一起提交
├── 2. 步数 panel
│   ├── 左侧（大部分宽度）：华为运动健康同步数据
│   │   ├── 授权状态与连接/重新授权/同步/断开操作
│   │   ├── 今日步数（华为优先）、今日心率、最近同步时间
│   │   └── 最近同步记录与错误提示
│   └── 右侧（小块）：手动输入步数
│       ├── 今日手动步数输入与保存
│       └── 清除手动步数；仅在华为无步数时作为备用显示
├── 3. 运动填写器（已实现）
│   ├── 运动类型选择（7 项，带运动图标；图标在移动端放大以便选择）
│   ├── 时长(分钟)或次数输入框 + 添加按钮
│   └── 当日记录列表（每条可修改、删除）
├── 4. 热量折线图（已实现）
    ├── 期望耗能虚线 / 步行耗能虚线 / 总耗能实线
    ├── 竖向参考线 + tooltip（期望 / 步行 / 当前热量）
    ├── 运动顶点悬浮/点击展示运动详情
    └── shadcn Calendar 选择最近 7 天（无数据日期禁用）
```

> 后续在热量折线图实现后，再补充每日目标 / BMI / 各运动耗能 / 总运动量等 Grid 数据卡片与计算依据说明。

---

## 9. 服务端 Actions 草案

统一放在 `src/actions/health.ts` 并注册到 `src/actions/index.ts`，所有 Action 校验登录态：

| Action | 用途 |
| --- | --- |
| `health.getOverview` | 获取当前用户档案、授权状态、当日步数/心率、今日运动记录、同步状态，以及最近 7 天的轻量日期摘要 |
| `health.getDay` | 获取最近 7 天内指定日期的步数与运动记录；历史日期优先走 `HEALTH_CACHE` KV 缓存 |
| `health.saveProfile` | 保存/更新身高、体重、出生年份、性别 |
| `health.saveManualSteps` | 保存/清除当日手动备用步数 |
| `health.startHuaweiAuth` | 生成授权地址 / 处理授权回调所需的 state（回调本身可为独立路由） |
| `health.syncHuawei` | 手动同步当日步数与心率（如支持） |
| `health.disconnectHuawei` | 解除授权（待确认是否需要） |
| `health.addExercise` | 新增运动记录 |
| `health.updateExercise` | 修改运动记录的时长/次数（及可选时间） |
| `health.deleteExercise` | 删除运动记录 |

---

## 10. 初步实现规划（尚未执行，供审阅）

预计涉及文件（最终以实现时项目约定为准）：

- `migrations/health/0001_init.sql`：创建 `health_connections`、`health_profiles`、`health_daily_metrics`、`health_exercise_records`、`health_sync_logs` 等表。
- `src/consts/health.ts`：运动类型、MET、频率、默认目标参数、时区等常量与耗能计算函数。
- `src/lib/health/huawei.ts`：华为 OAuth 与 Health Kit API 封装。
- `src/lib/health/sync.ts`：token 刷新、按用户同步、写入 D1、同步日志。
- `src/actions/health.ts`：页面使用的 Actions。
- `src/pages/health/index.astro`：页面入口（服务端鉴权、读取 `Astro.locals.user`）。
- `src/pages/health/oauth/callback.ts`（或 Astro 路由）：华为授权回调。
- `src/components/health/*.tsx`：前端交互组件（授权/同步、档案、运动记录、Grid、折线图）。
- `src/worker.ts` + `wrangler.jsonc`：自定义 Worker 入口、`scheduled` 定时同步、Cron `0 14 * * *`。
- `src/pages/index.astro`：导航新增 Health 入口。
- `src/env.d.ts` / `worker-configuration.d.ts`：补充环境变量类型（`HUAWEI_CLIENT_ID`、`HUAWEI_CLIENT_SECRET` 等）。

---

## 11. 配置与前置条件

1. 华为开发者联盟：应用开通 Health Kit，申请步数（及可选心率）权限 scope。
2. 配置回调地址并获取 Client ID / Client Secret（Worker Secrets）。
3. 执行 `misc` 数据库迁移（`migrations/health`）。
4. 部署后确认 Cron Trigger 生效（UTC 14:00 = GMT+8 22:00）。
5. 确认项目当前没有图表库；折线图可优先用轻量 SVG 自绘，若需要引入图表依赖需确认。

---

## 12. 验收标准（草案）

1. 未登录访问 `/health` 不能看到健康数据（重定向登录或提示登录），所有 Action 未登录时拒绝访问。
2. 登录用户可以发起华为授权并完成回调，token 持久化在 `misc` 数据库，刷新页面后授权状态保持。
3. 手动同步后，当前用户当日步数（以及支持时的心率）写入 `health_daily_metrics`，重复同步不产生重复记录。
4. 每天 22:00（GMT+8）Cron 自动执行同步，所有授权用户数据更新，错误有日志记录。
5. 身高体重保存后可稳定读取，修改后影响耗能/目标计算。
6. 6 种运动均可添加多条记录，支持修改（和删除），刷新后数据保留且按用户隔离。
7. Grid 展示目标与各项耗能，每项都有计算方式小字，页面包含计算依据和参考网址。
8. 折线图按 `0 点 -> 各运动记录时刻 -> 当前时间` 绘制，步数耗能线性分摊，运动记录在对应时刻形成累计跃升，数据与 grid 计算一致。
9. 时间统一按 GMT+8 处理。

---

## 13. 待审阅确认的问题

1. **未登录访问 `/health`**：是重定向到登录页（带 `return_to`），还是页面内展示登录按钮？
2. **身高体重存储**：确认使用 `misc` 数据库表 `health_profiles`（推荐），还是希望放 KV？
3. **基础代谢/每日目标公式**：是否需要补充性别、年龄字段以计算 BMR/TDEE？还是采用文档中的 WHO 每周 300 分钟中等强度活动的默认目标公式（约 `2.86 × 体重 kg` kcal/天）？
4. **各类运动的 MET、次数频率、杠铃弯举 15kg 附加耗能参数**是否接受文档初始值？是否需要调整？
5. **步数耗能**：如何把步数换算成 kcal（按体重 + 步行 MET + 估算时长，还是固定每步系数）？文档暂未定死，需确认。
6. **同步范围**：自动/手动同步只同步当天，是否需要授权后回填历史数据（如最近 7/30 天）？
7. **心率**：确认希望展示哪些指标（日均、最低/最高、仅当日还是历史），以及华为 API 权限是否已可申请到。
8. **运动记录时间**：记录时间默认当前时间即可，还是允许用户手动选择/补录历史时刻？是否支持删除记录？
9. **折线图 X 轴**：终点是“当前时间”（按需求描述），还是希望固定展示 00:00–24:00 全天坐标轴？当天之前的历史日期是否需要查看切换？
10. **华为授权回调域名/生产 URL** 以及是否需要“断开授权”功能。
11. **图表实现方式**：接受轻量 SVG 自绘，还是希望引入图表库？
