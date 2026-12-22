import { actions } from "astro:actions";
import { Flame, Loader2, Pencil, Trash2 } from "lucide-react";
import { useCallback, useState } from "react";

import { ExerciseIcon } from "@/components/health/ExerciseIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  HEALTH_EXERCISE_LIMITS,
  HEALTH_EXERCISE_TYPES,
  HEALTH_EXERCISE_TYPE_KEYS,
  validateExerciseAmount,
  type HealthExerciseType,
} from "@/consts/health";
import {
  formatKcal,
  getExerciseEnergyCalculation,
} from "@/lib/health/calories";
import type { HealthExerciseRecord, HealthOverview } from "@/lib/health/sync";

interface ExercisePanelProps {
  overview: HealthOverview | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onNotice: (message: string | null) => void;
  onError: (message: string | null) => void;
}

function formatTimeGmt8(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatAmount(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : String(Math.round(value * 100) / 100);
}

function parseDurationFields(
  hours: string,
  minutes: string,
  seconds: string,
): { seconds: number | null; error: string | null } {
  const parsePart = (value: string) =>
    value.trim() === "" ? 0 : Number(value);
  const h = parsePart(hours);
  const m = parsePart(minutes);
  const s = parsePart(seconds);

  if (
    !Number.isInteger(h) ||
    h < 0 ||
    !Number.isInteger(m) ||
    m < 0 ||
    m > 59 ||
    !Number.isInteger(s) ||
    s < 0 ||
    s > 59
  ) {
    return {
      seconds: null,
      error: "请输入有效的时 / 分 / 秒（非负整数，分和秒不超过 59）",
    };
  }

  const total = h * 3600 + m * 60 + s;
  if (total <= 0) {
    return { seconds: null, error: "请输入大于 0 的时长" };
  }
  if (total > HEALTH_EXERCISE_LIMITS.durationMaxSeconds) {
    return { seconds: null, error: "时长不能超过 24 小时" };
  }
  return { seconds: total, error: null };
}

function splitDurationSeconds(value: number) {
  const total = Math.max(0, Math.round(value));
  return {
    hours: String(Math.floor(total / 3600)),
    minutes: String(Math.floor((total % 3600) / 60)),
    seconds: String(total % 60),
  };
}

function formatDurationSeconds(value: number): string {
  const total = Math.max(0, Math.round(value));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} 时`);
  if (hours > 0 || minutes > 0) parts.push(`${minutes} 分`);
  parts.push(`${seconds} 秒`);
  return parts.join(" ");
}

export function ExercisePanel({
  overview,
  loading,
  onRefresh,
  onNotice,
  onError,
}: ExercisePanelProps) {
  const [type, setType] = useState<HealthExerciseType>("running");
  const [repsAmount, setRepsAmount] = useState("");
  const [durationHours, setDurationHours] = useState("");
  const [durationMinutes, setDurationMinutes] = useState("");
  const [durationSeconds, setDurationSeconds] = useState("");
  const [adding, setAdding] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRepsAmount, setEditRepsAmount] = useState("");
  const [editDurationHours, setEditDurationHours] = useState("");
  const [editDurationMinutes, setEditDurationMinutes] = useState("");
  const [editDurationSeconds, setEditDurationSeconds] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);

  const config = HEALTH_EXERCISE_TYPES[type];
  const records = overview?.exercises ?? [];
  const weightKg = overview?.profile?.weightKg ?? null;

  const handleTypeChange = useCallback((value: unknown) => {
    if (
      typeof value === "string" &&
      (HEALTH_EXERCISE_TYPE_KEYS as readonly string[]).includes(value)
    ) {
      setType(value as HealthExerciseType);
    }
  }, []);

  const handleAdd = useCallback(async () => {
    let parsedAmount: number;
    if (config.metricType === "duration") {
      const parsed = parseDurationFields(
        durationHours,
        durationMinutes,
        durationSeconds,
      );
      if (parsed.error || parsed.seconds === null) {
        onError(parsed.error ?? "请输入有效的时长");
        return;
      }
      parsedAmount = parsed.seconds;
    } else {
      parsedAmount = Number(repsAmount);
    }

    const validationError = validateExerciseAmount(type, parsedAmount);
    if (validationError) {
      onError(validationError);
      return;
    }

    setAdding(true);
    onError(null);
    onNotice(null);
    try {
      const result = await actions.health.addExercise({
        type,
        amount: parsedAmount,
      });
      if (result.error) {
        onError(result.error.message);
        return;
      }
      if (config.metricType === "duration") {
        setDurationHours("");
        setDurationMinutes("");
        setDurationSeconds("");
      } else {
        setRepsAmount("");
      }
      onNotice(`已添加${config.label}记录`);
      await onRefresh();
    } catch (addError) {
      onError(
        addError instanceof Error ? addError.message : "添加运动记录失败，请重试",
      );
    } finally {
      setAdding(false);
    }
  }, [
    config,
    durationHours,
    durationMinutes,
    durationSeconds,
    onError,
    onNotice,
    onRefresh,
    repsAmount,
    type,
  ]);

  const startEdit = useCallback((record: HealthExerciseRecord) => {
    setEditingId(record.id);
    const recordConfig = HEALTH_EXERCISE_TYPES[record.type];
    if (recordConfig.metricType === "duration") {
      const parts = splitDurationSeconds(record.amount);
      setEditDurationHours(parts.hours);
      setEditDurationMinutes(parts.minutes);
      setEditDurationSeconds(parts.seconds);
    } else {
      setEditRepsAmount(String(record.amount));
    }
  }, []);

  const handleSaveEdit = useCallback(
    async (record: HealthExerciseRecord) => {
      const recordConfig = HEALTH_EXERCISE_TYPES[record.type];
      let parsedAmount: number;
      if (recordConfig.metricType === "duration") {
        const parsed = parseDurationFields(
          editDurationHours,
          editDurationMinutes,
          editDurationSeconds,
        );
        if (parsed.error || parsed.seconds === null) {
          onError(parsed.error ?? "请输入有效的时长");
          return;
        }
        parsedAmount = parsed.seconds;
      } else {
        parsedAmount = Number(editRepsAmount);
      }

      const validationError = validateExerciseAmount(
        record.type,
        parsedAmount,
      );
      if (validationError) {
        onError(validationError);
        return;
      }

      setPendingId(record.id);
      onError(null);
      onNotice(null);
      try {
        const result = await actions.health.updateExercise({
          id: record.id,
          amount: parsedAmount,
        });
        if (result.error) {
          onError(result.error.message);
          return;
        }
        setEditingId(null);
        onNotice("运动记录已更新");
        await onRefresh();
      } catch (updateError) {
        onError(
          updateError instanceof Error
            ? updateError.message
            : "更新运动记录失败，请重试",
        );
      } finally {
        setPendingId(null);
      }
    },
    [
      editDurationHours,
      editDurationMinutes,
      editDurationSeconds,
      editRepsAmount,
      onError,
      onNotice,
      onRefresh,
    ],
  );

  const handleDelete = useCallback(
    async (record: HealthExerciseRecord) => {
      if (!window.confirm("确定要删除这条运动记录吗？")) return;
      setPendingId(record.id);
      onError(null);
      onNotice(null);
      try {
        const result = await actions.health.deleteExercise({ id: record.id });
        if (result.error) {
          onError(result.error.message);
          return;
        }
        if (editingId === record.id) setEditingId(null);
        onNotice("运动记录已删除");
        await onRefresh();
      } catch (deleteError) {
        onError(
          deleteError instanceof Error
            ? deleteError.message
            : "删除运动记录失败，请重试",
        );
      } finally {
        setPendingId(null);
      }
    },
    [editingId, onError, onNotice, onRefresh],
  );

  return (
    <div className="rounded-xl border bg-background p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">运动填写器</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            记录今日运动；同一种运动可添加多条，支持修改与删除。
          </p>
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-[220px_minmax(0,1fr)] sm:items-stretch">
        <div className="flex flex-col gap-1.5">
          <span className="block text-xs font-semibold text-muted-foreground">
            运动类型
          </span>
          <Select
            items={HEALTH_EXERCISE_TYPE_KEYS.map((key) => ({
              value: key,
              label: HEALTH_EXERCISE_TYPES[key].label,
            }))}
            value={type}
            onValueChange={handleTypeChange}
          >
            <SelectTrigger
              className="h-16 min-h-16 w-full flex-1 rounded-lg border-blue-600 bg-blue-600 px-3 text-base text-white shadow-sm hover:bg-blue-700 focus-visible:border-blue-500 focus-visible:ring-blue-500/40 dark:border-blue-500 dark:bg-blue-500 dark:hover:bg-blue-600 **:data-[slot=select-icon]:text-white"
              disabled={adding}
            >
              <SelectValue>
                {(value) => {
                  const selectedKey =
                    typeof value === "string" &&
                    (HEALTH_EXERCISE_TYPE_KEYS as readonly string[]).includes(
                      value,
                    )
                      ? (value as HealthExerciseType)
                      : type;
                  return (
                    <span className="flex items-center gap-3">
                      <ExerciseIcon
                        type={selectedKey}
                        light
                        className="size-10 shrink-0"
                      />
                      <span className="text-base font-medium">
                        {HEALTH_EXERCISE_TYPES[selectedKey].label}
                      </span>
                    </span>
                  );
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="w-[min(18rem,calc(100vw-2rem))] border border-blue-600 bg-blue-600 p-2 text-white ring-0">
              {HEALTH_EXERCISE_TYPE_KEYS.map((key) => (
                <SelectItem
                  key={key}
                  value={key}
                  className="min-h-12 gap-3 px-3 py-2 text-base text-white data-highlighted:bg-blue-700 data-highlighted:text-white"
                >
                  <ExerciseIcon
                    type={key}
                    light
                    className="size-9 shrink-0"
                  />
                  <SelectItemText>
                    {HEALTH_EXERCISE_TYPES[key].label}
                  </SelectItemText>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex w-fit flex-col gap-2 self-start">
          {config.metricType === "duration" ? (
            <div className="space-y-1">
              <span className="block text-xs font-semibold text-muted-foreground">
                时长
              </span>
              <div className="flex h-10 items-center gap-2">
                <Input
                  className="h-10 w-16"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={24}
                  step="1"
                  value={durationHours}
                  onChange={(event) => setDurationHours(event.target.value)}
                  disabled={adding}
                  placeholder="0"
                  aria-label="小时"
                />
                <span className="text-xs text-muted-foreground">时</span>
                <Input
                  className="h-10 w-16"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={59}
                  step="1"
                  value={durationMinutes}
                  onChange={(event) => setDurationMinutes(event.target.value)}
                  disabled={adding}
                  placeholder="0"
                  aria-label="分钟"
                />
                <span className="text-xs text-muted-foreground">分</span>
                <Input
                  className="h-10 w-16"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={59}
                  step="1"
                  value={durationSeconds}
                  onChange={(event) => setDurationSeconds(event.target.value)}
                  disabled={adding}
                  placeholder="0"
                  aria-label="秒"
                />
                <span className="text-xs text-muted-foreground">秒</span>
              </div>
            </div>
          ) : (
            <label className="w-28 space-y-1 text-xs font-semibold text-muted-foreground">
              <span className="block">次数</span>
              <Input
                className="h-10 w-full"
                type="number"
                inputMode="numeric"
                min={1}
                max={HEALTH_EXERCISE_LIMITS.repsMax}
                step="1"
                value={repsAmount}
                onChange={(event) => setRepsAmount(event.target.value)}
                disabled={adding}
                placeholder="例如 20"
              />
            </label>
          )}

          <Button
            className="h-11 w-full"
            onClick={handleAdd}
            disabled={adding || loading}
          >
            {adding ? "添加中..." : "添加记录"}
          </Button>
        </div>
      </div>

      <div className="mt-5">
        <h3 className="text-sm font-semibold">今日记录</h3>
        {loading ? (
          <p className="mt-2 text-sm text-muted-foreground">加载中...</p>
        ) : records.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">今日暂无运动记录</p>
        ) : (
          <ul className="mt-2 divide-y rounded-lg border">
            {records.map((record) => {
              const recordConfig = HEALTH_EXERCISE_TYPES[record.type];
              const isEditing = editingId === record.id;
              const isPending = pendingId === record.id;
              const energy = weightKg
                ? getExerciseEnergyCalculation(
                    record.type,
                    record.amount,
                    weightKg,
                  )
                : null;
              return (
                <li
                  key={record.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <span className="w-12 text-xs text-muted-foreground tabular-nums">
                      {formatTimeGmt8(record.recordedAt)}
                    </span>
                    <ExerciseIcon
                      type={record.type}
                      className="size-6 shrink-0 text-muted-foreground"
                    />
                    <span className="text-sm font-medium">
                      {recordConfig.label}
                    </span>
                    {isEditing ? (
                      recordConfig.metricType === "duration" ? (
                        <div className="flex items-center gap-1.5">
                          <Input
                            className="h-8 w-14"
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={24}
                            step="1"
                            value={editDurationHours}
                            onChange={(event) =>
                              setEditDurationHours(event.target.value)
                            }
                            disabled={isPending}
                            aria-label="小时"
                          />
                          <span className="text-xs text-muted-foreground">
                            时
                          </span>
                          <Input
                            className="h-8 w-14"
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={59}
                            step="1"
                            value={editDurationMinutes}
                            onChange={(event) =>
                              setEditDurationMinutes(event.target.value)
                            }
                            disabled={isPending}
                            aria-label="分钟"
                          />
                          <span className="text-xs text-muted-foreground">
                            分
                          </span>
                          <Input
                            className="h-8 w-14"
                            type="number"
                            inputMode="numeric"
                            min={0}
                            max={59}
                            step="1"
                            value={editDurationSeconds}
                            onChange={(event) =>
                              setEditDurationSeconds(event.target.value)
                            }
                            disabled={isPending}
                            aria-label="秒"
                          />
                          <span className="text-xs text-muted-foreground">
                            秒
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <Input
                            className="h-8 w-24"
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={HEALTH_EXERCISE_LIMITS.repsMax}
                            step="1"
                            value={editRepsAmount}
                            onChange={(event) =>
                              setEditRepsAmount(event.target.value)
                            }
                            disabled={isPending}
                          />
                          <span className="text-xs text-muted-foreground">
                            {recordConfig.unit}
                          </span>
                        </div>
                      )
                    ) : recordConfig.metricType === "duration" ? (
                      <span className="text-sm tabular-nums">
                        {formatDurationSeconds(record.amount)}
                      </span>
                    ) : (
                      <span className="text-sm tabular-nums">
                        {formatAmount(record.amount)} {recordConfig.unit}
                      </span>
                    )}
                    {energy ? (
                      <Popover>
                        <PopoverTrigger
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-xs font-medium tabular-nums transition-colors hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                          title="查看热量计算逻辑"
                          aria-label={`${recordConfig.label}热量：${formatKcal(energy.resultKcal)}，查看计算逻辑`}
                        >
                          <Flame className="size-3.5 text-orange-500" />
                          {formatKcal(energy.resultKcal)}
                        </PopoverTrigger>
                        <PopoverContent
                          align="end"
                          className="w-80 max-w-[calc(100vw-2rem)]"
                        >
                          <PopoverHeader>
                            <PopoverTitle>
                              {recordConfig.label}热量估算
                            </PopoverTitle>
                            <PopoverDescription>
                              按 MET（代谢当量）公式估算，实际消耗因人而异。
                            </PopoverDescription>
                          </PopoverHeader>
                          <div className="space-y-2 text-xs">
                            <div className="space-y-1 rounded-md bg-muted/50 p-2.5">
                              <div>
                                <span className="text-muted-foreground">
                                  公式：
                                </span>
                                {energy.formula}
                              </div>
                              <div>
                                <span className="text-muted-foreground">
                                  代入：
                                </span>
                                {energy.calculation}
                              </div>
                            </div>
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                              <dt className="text-muted-foreground">MET</dt>
                              <dd>{energy.met}</dd>
                              <dt className="text-muted-foreground">体重</dt>
                              <dd>{formatAmount(weightKg ?? 0)} kg</dd>
                              <dt className="text-muted-foreground">本次</dt>
                              <dd>
                                {recordConfig.metricType === "duration"
                                  ? formatDurationSeconds(record.amount)
                                  : `${formatAmount(record.amount)} ${recordConfig.unit}`}
                              </dd>
                              <dt className="text-muted-foreground">估算耗能</dt>
                              <dd className="font-semibold">
                                {formatKcal(energy.resultKcal)}
                              </dd>
                            </dl>
                          </div>
                        </PopoverContent>
                      </Popover>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-2">
                    {isEditing ? (
                      <>
                        <Button
                          size="sm"
                          onClick={() => handleSaveEdit(record)}
                          disabled={isPending}
                        >
                          {isPending ? "保存中..." : "保存"}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditingId(null)}
                          disabled={isPending}
                        >
                          取消
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="icon-sm"
                          variant="outline"
                          onClick={() => startEdit(record)}
                          disabled={pendingId !== null || adding}
                          aria-label="修改记录"
                          title="修改"
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="outline"
                          onClick={() => handleDelete(record)}
                          disabled={pendingId !== null || adding}
                          aria-label="删除记录"
                          title="删除"
                        >
                          {isPending ? (
                            <Loader2 className="size-4 animate-spin" />
                          ) : (
                            <Trash2 className="size-4" />
                          )}
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
