# Health 缓存方案（Phase 1 + Phase 2）

- 文档状态：已实现
- 相关绑定：`wrangler.jsonc` 中的 `HEALTH_CACHE`（Workers KV）
- 相关代码：
  - `src/lib/health/cache.ts`
  - `src/lib/health/sync.ts`
  - `src/actions/health.ts`
  - `src/components/health/CalorieChartPanel.tsx`

---

## 1. 背景与目标

Health 页面原本每次调用 `health.getOverview` 都会查询最近 7 天的：

- `health_daily_metrics`
- `health_exercise_records`

且页面内保存基础信息、保存手动步数、新增/修改/删除运动、同步华为数据后都会再次调用 `getOverview`，导致：

- 每次刷新都重复查询 7 天数据
- 历史日期数据几乎不变，却每次重新读 D1
- 页面首次加载会传输 7 天完整运动记录，数据量随记录增长
- 历史日期切换需要从概览里取数据，无法按天按需加载

目标：

1. 历史日期的原始数据只查询 D1 一次，之后优先从 `HEALTH_CACHE` 读取（Phase 1）
2. 将 `getOverview` 拆分为“今日概览 + 最近 7 天轻量摘要 + 指定日期详情”，历史日期按需加载（Phase 2）
3. 控制 KV 读写次数，适配 Workers Free Plan 额度（KV read 100,000 / day，write 1,000 / day，delete 1,000 / day）

---

## 2. Cloudflare 计费结论

官方定价（Workers Paid / Free）：

| 指标 | D1 Paid | KV Paid |
| --- | --- | --- |
| 读 | 25B rows/月，超出 `$0.001 / 100万 rows` | 10M keys/月，超出 `$0.50 / 100万 keys` |
| 写 | 50M rows/月，超出 `$1.00 / 100万 rows` | 1M keys/月，超出 `$5.00 / 100万 keys` |
| 存储 | 5GB 免费，之后 `$0.75 / GB·月` | 1GB 免费，之后 `$0.50 / GB·月` |
| Free 额度 | 5M rows 读/天、100k rows 写/天、5GB | 100k keys 读/天、1k keys 写/天、1GB |

结论：

- D1 单行读取非常便宜，当前项目的数据量下 D1 Free 的 5M rows/day 不是瓶颈
- KV 按 key 计费，单 key 读取比 D1 单行读取贵；只在能减少重复查询、降低延迟、减少传输量时使用
- 不缓存今天的数据，避免频繁写 KV 和最终一致性问题
- 不缓存 `health_profiles`：按主键只读 1 行，D1 成本可忽略；基础信息修改后需要立即生效，KV 最终一致性会造成旧数据体验问题；如缓存计算结果，修改体重还会导致所有历史日期缓存失效

---

## 3. 数据模型与 KV Key

### 3.1 历史日期缓存 Key

```text
health:day:v1:{encodeURIComponent(userId)}:{YYYY-MM-DD}
```

- 日期为 GMT+8 自然日
- Key 带版本号 `v1`，缓存结构变更时升级版本即可让旧缓存自然失效
- TTL：30 天

### 3.2 缓存内容

只缓存原始日数据，不缓存热量计算结果（热量由前端结合当前体重实时计算）：

```ts
interface CachedHealthDay {
  version: 1;
  date: string;
  metrics: {
    steps: number | null;           // 华为步数
    manualSteps: number | null;     // 手动步数
    heartRateAvg: number | null;
    heartRateMin: number | null;
    heartRateMax: number | null;
    syncedAt: string;
  } | null;
  exercises: Array<{
    id: string;
    type: string;
    metricType: "duration" | "reps";
    amount: number;
    recordedAt: string;
    createdAt: string;
    updatedAt: string;
  }>;
  cachedAt: string;
}
```

设计原因：

- 权重、目标热量等由 `health_profiles` 决定，不写入日缓存；修改体重无需失效历史缓存
- 保留原始 `steps` / `manualSteps`，有效步数的优先级逻辑在读取时重新计算
- 反序列化时做结构校验，校验失败自动回退 D1 并覆盖缓存

---

## 4. Phase 2：读写路径拆分

### 4.1 Actions

| Action | 用途 | 数据来源 |
| --- | --- | --- |
| `health.getOverview` | 页面初始化、写入后刷新 | 今日 profile / connection / metrics / exercises / lastSync + 最近 7 天轻量摘要 |
| `health.getDay({ date })` | 折线图选择历史日期时按需加载 | 历史日期走 KV read-through；今天走 D1；仅允许最近 7 天内日期 |
| 其他写入 Actions | profile、手动步数、运动增删改、华为同步 | D1 写入 + 必要的缓存失效 |

### 4.2 `getOverview` 返回结构

```ts
interface HealthOverview {
  // 今日数据
  provider: "huawei";
  configured: boolean;
  today: string;
  connection: ...;
  profile: HealthProfile | null;
  metrics: ...;       // 今日
  lastSync: ...;
  exercises: HealthExerciseRecord[]; // 今日完整运动记录

  // 最近 7 天轻量摘要（不含完整运动记录）
  recentDays: Array<{
    date: string;
    effectiveSteps: number | null;
    stepsSource: "huawei" | "manual" | null;
    hasData: boolean;
  }>;
}
```

`recentDays` 用于：

- 日历可用日期判断（`hasData`）
- 默认选中有数据的最近日期
- 不再传输 7 天完整运动记录

### 4.3 `getDay` 返回结构

```ts
interface HealthDayData {
  date: string;
  effectiveSteps: number | null;
  stepsSource: "huawei" | "manual" | null;
  exercises: HealthExerciseRecord[];
  hasData: boolean;
}
```

### 4.4 读取流程

#### 今日概览（`getHealthOverview`）

```
Promise.all(
  connection,
  profile,
  最近 7 天 daily_metrics（用于今日 metrics + 摘要）,
  最近同步日志,
  过去 6 天运动数量（只查 recorded_at，用于 hasData）,
  今日完整运动记录
)
```

不读取 KV，保证今天的数据始终最新。

#### 历史日期详情（`getHealthDay`）

```
if date < today:
  KV get health:day:v1:{userId}:{date}
  if hit: 校验后直接返回
  if miss: 并行查 D1 metrics + exercises
           写入 KV（TTL 30 天，空日期也写）
           返回数据
else (今天):
  直接查 D1，不写 KV
```

#### 前端加载路径

- `HealthPage` 加载 `getOverview`，用于基础信息、步数、运动记录与日历摘要
- `CalorieChartPanel`：
  - 选中今天：直接使用 `overview` 中的今日数据，不额外请求
  - 选中历史日期：调用 `health.getDay({ date })` 并缓存到组件内存 map；同一会话内重复切换不重复请求
  - 日历禁用 `hasData === false` 的日期

---

## 5. 缓存失效策略

原则：**只缓存历史日期，今天始终走 D1**。

| 写入操作 | 是否失效缓存 |
| --- | --- |
| `saveHealthProfile` | 否；日缓存不包含体重和热量结果 |
| `saveManualSteps` | 仅当日期为历史日期时删除对应 key（当前默认今天，不产生 KV delete） |
| `addExerciseRecord` | 若 `recordedAt` 对应历史日期，删除对应 key |
| `updateExerciseRecord` | 若记录属于历史日期，删除对应 key |
| `deleteExerciseRecord` | 若记录属于历史日期，删除对应 key |
| 华为同步 | 当前只更新今天；不产生历史缓存失效 |

说明：

- 对今天不调用 KV delete，避免浪费 Free Plan 每天 1,000 次的 delete 额度
- KV 是最终一致性，若未来支持修改历史记录，删除后短时间内仍可能读到旧缓存；届时应考虑：
  - 对可编辑日期使用短 TTL
  - 或写入后直接绕过缓存返回 D1 数据
  - 或在缓存中记录 `updatedAt` 进行版本校验

---

## 6. 错误处理

- KV 读取失败：记录警告日志并回退 D1
- KV 写入失败：记录警告日志，不影响页面返回
- KV 删除失败：记录警告日志，内容仍会在 TTL 到期后自然清理
- 缓存 JSON 格式错误 / 版本不匹配 / 字段缺失：视为 cache miss，回退 D1 并重新写入

---

## 7. Free Plan 额度评估

拆分后的典型行为：

- 首次打开页面：今日概览走 D1，历史日期不读取 KV（0 KV read）
- 切换到一个历史日期：1 次 KV read（首次未命中时 1 次 KV write）
- 同一会话内重复切换同一历史日期：组件内存缓存，0 次额外 KV read
- 今日数据增删改后刷新：只请求今日概览，不触碰历史日期缓存

因此：

- 100,000 reads/day 对应最多约 10 万次历史日期详情查看
- 1,000 writes/day 对应最多 1,000 个历史日期首次写入缓存
- D1 Free 5M rows/day 仍有较大余量

---

## 8. 后续可选优化

- 若日历摘要查询成为热点，可增加 `health:calendar:v1:{userId}:{today}` 轻量摘要缓存；当前优先走 D1，避免今日写入频繁失效
- 若需要查看超过 7 天的历史，可放宽 `getDay` 的日期校验并缓存任意历史日期
- 若未来支持历史日期编辑，需要根据第 5 节的最终一致性策略加强失效
- 可对 `health_sync_logs` 增加定期清理策略，控制长期日志增长
