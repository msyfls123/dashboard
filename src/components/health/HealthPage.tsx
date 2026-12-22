import { actions } from "astro:actions";
import { useCallback, useEffect, useState } from "react";

import { DashboardShell } from "@/components/DashboardShell";
import type { NavLink } from "@/components/AppSidebar";
import { Button } from "@/components/ui/button";
import type { HealthOverview } from "@/lib/health/sync";

interface HealthPageProps {
  links: NavLink[];
  user: { email: string };
  returnTo: string;
  huaweiStatus?: string | null;
  huaweiMessage?: string | null;
}

type BusyAction = "connect" | "sync" | "disconnect" | null;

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
    <div className="rounded-lg border bg-muted/30 p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
      {hint ? (
        <div className="mt-1 text-xs text-muted-foreground">{hint}</div>
      ) : null}
    </div>
  );
}

export function HealthPage({
  links,
  user,
  returnTo,
  huaweiStatus,
  huaweiMessage,
}: HealthPageProps) {
  const [overview, setOverview] = useState<HealthOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [notice, setNotice] = useState<string | null>(
    huaweiStatus === "connected" ? "华为运动健康已连接" : null,
  );
  const [error, setError] = useState<string | null>(
    huaweiStatus === "cancelled"
      ? (huaweiMessage ?? "已取消华为运动健康授权")
      : huaweiStatus === "error"
        ? (huaweiMessage ?? "授权失败，请重试")
        : null,
  );

  const loadOverview = useCallback(async () => {
    const result = await actions.health.getOverview({});
    if (result.error) {
      setError(result.error.message);
      return;
    }
    setOverview(result.data);
  }, []);

  useEffect(() => {
    loadOverview()
      .catch((loadError) => {
        setError(
          loadError instanceof Error ? loadError.message : "加载健康数据失败",
        );
      })
      .finally(() => setLoading(false));
  }, [loadOverview]);

  const handleConnect = useCallback(async () => {
    setBusy("connect");
    setError(null);
    setNotice(null);
    try {
      const result = await actions.health.startHuaweiAuth({});
      if (result.error) {
        setError(result.error.message);
        setBusy(null);
        return;
      }
      window.location.assign(result.data.url);
    } catch (connectError) {
      setError(
        connectError instanceof Error
          ? connectError.message
          : "发起授权失败，请重试",
      );
      setBusy(null);
    }
  }, []);

  const handleSync = useCallback(async () => {
    setBusy("sync");
    setError(null);
    setNotice(null);
    try {
      const result = await actions.health.syncHuawei({});
      if (result.error) {
        setError(result.error.message);
        return;
      }
      const data = result.data;
      if (data.ok) {
        setNotice(`同步成功：${data.message}`);
      } else {
        setError(`同步失败：${data.message}`);
      }
      await loadOverview();
    } catch (syncError) {
      setError(
        syncError instanceof Error ? syncError.message : "同步失败，请重试",
      );
    } finally {
      setBusy(null);
    }
  }, [loadOverview]);

  const handleDisconnect = useCallback(async () => {
    if (!window.confirm("确定要断开华为运动健康连接吗？")) return;
    setBusy("disconnect");
    setError(null);
    setNotice(null);
    try {
      const result = await actions.health.disconnectHuawei({});
      if (result.error) {
        setError(result.error.message);
        return;
      }
      setNotice("已断开华为运动健康连接");
      await loadOverview();
    } catch (disconnectError) {
      setError(
        disconnectError instanceof Error
          ? disconnectError.message
          : "断开连接失败，请重试",
      );
    } finally {
      setBusy(null);
    }
  }, [loadOverview]);

  const connection = overview?.connection ?? null;
  const isConnected = connection?.status === "connected";
  const isInvalid = connection?.status === "invalid";
  const metrics = overview?.metrics ?? null;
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

  return (
    <DashboardShell links={links} user={user} returnTo={returnTo}>
      <section className="mt-8 max-w-4xl md:mt-0">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold">Health</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            华为运动健康接入与每日数据同步（GMT+8）
          </p>
        </header>

        {notice ? (
          <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        ) : null}

        <div className="rounded-xl border bg-background p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold">华为运动健康</h2>
              <p className="mt-1 text-sm text-muted-foreground">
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
                    onClick={handleSync}
                    disabled={busy !== null || loading}
                  >
                    {busy === "sync" ? "同步中..." : "同步今日数据"}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={handleDisconnect}
                    disabled={busy !== null}
                  >
                    {busy === "disconnect" ? "断开中..." : "断开连接"}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    onClick={handleConnect}
                    disabled={
                      busy !== null || loading || !overview?.configured
                    }
                  >
                    {busy === "connect"
                      ? "跳转中..."
                      : isInvalid
                        ? "重新授权"
                        : "连接华为运动健康"}
                  </Button>
                  {isInvalid ? (
                    <Button
                      variant="outline"
                      onClick={handleDisconnect}
                      disabled={busy !== null}
                    >
                      {busy === "disconnect" ? "断开中..." : "移除连接"}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            <MetricCard
              label="今日步数"
              value={
                metrics && metrics.steps != null
                  ? metrics.steps.toLocaleString("zh-CN")
                  : "—"
              }
              hint={`日期 ${overview?.today ?? "—"}`}
            />
            <MetricCard
              label="今日心率"
              value={heartRateValue}
              hint={heartRateHint ?? "日均 / 最低 / 最高"}
            />
            <MetricCard
              label="最近同步"
              value={formatGmt8(metrics?.syncedAt)}
              hint={
                overview?.lastSync
                  ? `${overview.lastSync.status === "success" ? "成功" : "失败"} · ${formatGmt8(overview.lastSync.syncedAt)}`
                  : undefined
              }
            />
          </div>

          {overview?.lastSync ? (
            <p className="mt-4 text-xs text-muted-foreground">
              最近同步记录：{overview.lastSync.trigger === "schedule" ? "定时同步" : "手动同步"}
              {" · "}
              {overview.lastSync.status === "success" ? "成功" : "失败"}
              {overview.lastSync.message ? ` · ${overview.lastSync.message}` : ""}
            </p>
          ) : null}
        </div>
      </section>
    </DashboardShell>
  );
}
