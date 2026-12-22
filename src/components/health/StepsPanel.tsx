import { actions } from "astro:actions";
import { useCallback, useEffect, useState } from "react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MANUAL_STEPS_MAX } from "@/consts/health";
import type { HealthOverview } from "@/lib/health/sync";

export type HuaweiBusyAction = "connect" | "sync" | "disconnect" | null;

interface StepsPanelProps {
  overview: HealthOverview | null;
  loading: boolean;
  busy: HuaweiBusyAction;
  onConnect: () => void;
  onSync: () => void;
  onDisconnect: () => void;
  onRefresh: () => Promise<void>;
  onNotice: (message: string | null) => void;
  onError: (message: string | null) => void;
}

function formatGmt8(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function MetricCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-lg border bg-muted/30 p-4 sm:p-5">
      <div className="text-xs font-semibold text-muted-foreground">{label}</div>
      <div className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
        {value}
      </div>
      {hint ? (
        <div className="mt-2 text-xs text-muted-foreground">{hint}</div>
      ) : null}
    </div>
  );
}

export function StepsPanel({
  overview,
  loading,
  busy,
  onConnect,
  onSync,
  onDisconnect,
  onRefresh,
  onNotice,
  onError,
}: StepsPanelProps) {
  const [manualSteps, setManualSteps] = useState("");
  const [savingSteps, setSavingSteps] = useState(false);

  const manualStepsValue = overview?.metrics?.manualSteps ?? null;
  useEffect(() => {
    setManualSteps(manualStepsValue != null ? String(manualStepsValue) : "");
  }, [manualStepsValue]);

  const saveManualStepsValue = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      let steps: number | null = null;
      if (trimmed !== "") {
        const parsed = Number(trimmed);
        if (
          !Number.isInteger(parsed) ||
          parsed < 0 ||
          parsed > MANUAL_STEPS_MAX
        ) {
          onError(`手动步数需为 0–${MANUAL_STEPS_MAX} 的整数`);
          return;
        }
        steps = parsed;
      }

      setSavingSteps(true);
      onError(null);
      onNotice(null);
      try {
        const result = await actions.health.saveManualSteps({ steps });
        if (result.error) {
          onError(result.error.message);
          return;
        }
        onNotice(steps === null ? "已清除手动步数" : "手动步数已保存");
        await onRefresh();
      } catch (saveError) {
        onError(
          saveError instanceof Error
            ? saveError.message
            : "保存手动步数失败，请重试",
        );
      } finally {
        setSavingSteps(false);
      }
    },
    [onError, onNotice, onRefresh],
  );

  const connection = overview?.connection ?? null;
  const isConnected = connection?.status === "connected";
  const isInvalid = connection?.status === "invalid";
  const metrics = overview?.metrics ?? null;
  const effectiveSteps = metrics?.effectiveSteps ?? null;
  const stepsSourceLabel =
    metrics?.stepsSource === "huawei"
      ? "华为同步"
      : metrics?.stepsSource === "manual"
        ? "手动填写"
        : null;
  const heartRateValue =
    metrics && metrics.heartRateAvg != null
      ? `${metrics.heartRateAvg} bpm`
      : "—";
  const heartRateHint =
    metrics &&
    (metrics.heartRateMin != null || metrics.heartRateMax != null) &&
    metrics.heartRateAvg != null
      ? `最低 ${metrics.heartRateMin ?? "—"} / 最高 ${metrics.heartRateMax ?? "—"} bpm`
      : undefined;
  const lastSync = overview?.lastSync ?? null;
  const lastSyncOk = lastSync ? lastSync.status === "success" : null;
  const lastSyncTime = lastSync?.syncedAt ?? metrics?.syncedAt ?? null;

  return (
    <div className="rounded-xl border bg-background p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">步数</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            日期 {overview?.today ?? "—"}（GMT+8）
          </p>
        </div>
      </div>

      <div className="mt-5 grid gap-5 md:grid-cols-[minmax(0,1fr)_260px]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">华为运动健康</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {loading
                  ? "加载中..."
                  : !overview?.configured
                    ? "服务端尚未配置 HUAWEI_CLIENT_ID / HUAWEI_CLIENT_SECRET"
                    : isConnected
                      ? `已连接 · 连接时间 ${formatGmt8(connection?.connectedAt)}`
                      : isInvalid
                        ? "授权已失效，请重新授权"
                        : "未连接"}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isConnected ? (
                <>
                  <Button
                    size="sm"
                    onClick={onSync}
                    disabled={busy !== null || loading}
                  >
                    {busy === "sync" ? "同步中..." : "同步今日数据"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={onDisconnect}
                    disabled={busy !== null}
                  >
                    {busy === "disconnect" ? "断开中..." : "断开连接"}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    onClick={onConnect}
                    disabled={busy !== null || loading || !overview?.configured}
                  >
                    {busy === "connect"
                      ? "跳转中..."
                      : isInvalid
                        ? "重新授权"
                        : "连接华为运动健康"}
                  </Button>
                  {isInvalid ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={onDisconnect}
                      disabled={busy !== null}
                    >
                      {busy === "disconnect" ? "断开中..." : "移除连接"}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <MetricCard
              label="今日步数"
              value={
                effectiveSteps != null
                  ? effectiveSteps.toLocaleString("zh-CN")
                  : "—"
              }
              hint={stepsSourceLabel ?? "暂无数据"}
            />
            <MetricCard
              label="今日心率"
              value={heartRateValue}
              hint={heartRateHint ?? "日均 / 最低 / 最高"}
            />
          </div>

          <Accordion className="mt-3 rounded-lg border bg-muted/10 px-3 text-muted-foreground/80">
            <AccordionItem value="huawei-sync-record" className="border-b-0">
              <AccordionTrigger className="py-2.5 text-xs hover:no-underline">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>最近同步</span>
                  <span
                    className={
                      lastSyncOk === true
                        ? "text-emerald-600 dark:text-emerald-400"
                        : lastSyncOk === false
                          ? "text-destructive"
                          : "text-muted-foreground"
                    }
                  >
                    {lastSyncOk === true
                      ? "成功"
                      : lastSyncOk === false
                        ? "失败"
                        : "暂无记录"}
                  </span>
                  {lastSyncTime ? (
                    <span className="font-normal text-muted-foreground/70">
                      {formatGmt8(lastSyncTime)}
                    </span>
                  ) : null}
                </span>
              </AccordionTrigger>
              <AccordionContent className="pb-3 pt-0">
                <dl className="grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
                  <dt className="text-muted-foreground/70">触发方式</dt>
                  <dd>
                    {lastSync
                      ? lastSync.trigger === "schedule"
                        ? "定时同步"
                        : "手动同步"
                      : "—"}
                  </dd>
                  <dt className="text-muted-foreground/70">同步结果</dt>
                  <dd>
                    {lastSyncOk === true
                      ? "成功"
                      : lastSyncOk === false
                        ? "失败"
                        : "—"}
                  </dd>
                  <dt className="text-muted-foreground/70">同步时间</dt>
                  <dd>{formatGmt8(lastSync?.syncedAt)}</dd>
                  <dt className="text-muted-foreground/70">数据更新时间</dt>
                  <dd>{formatGmt8(metrics?.syncedAt)}</dd>
                  {lastSync?.message ? (
                    <>
                      <dt className="text-muted-foreground/70">详细信息</dt>
                      <dd className="wrap-break-word">{lastSync.message}</dd>
                    </>
                  ) : null}
                </dl>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>

        <div className="rounded-lg border bg-muted/30 p-4">
          <h3 className="text-sm font-semibold">手动步数</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            备用数据；华为无步数时显示
          </p>
          <label className="mt-3 block space-y-1 text-xs font-semibold text-muted-foreground">
            <span>今日手动步数</span>
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={MANUAL_STEPS_MAX}
              step="1"
              value={manualSteps}
              onChange={(event) => setManualSteps(event.target.value)}
              disabled={savingSteps}
              placeholder="例如 8000"
            />
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={() => saveManualStepsValue(manualSteps)}
              disabled={savingSteps || loading}
            >
              {savingSteps ? "保存中..." : "保存"}
            </Button>
            {manualStepsValue != null ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setManualSteps("");
                  saveManualStepsValue("");
                }}
                disabled={savingSteps}
              >
                清除
              </Button>
            ) : null}
          </div>
          {manualStepsValue != null ? (
            <p className="mt-2 text-xs text-muted-foreground">
              当前：{manualStepsValue.toLocaleString("zh-CN")}
              {metrics?.stepsSource === "huawei"
                ? "（华为步数优先）"
                : ""}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
