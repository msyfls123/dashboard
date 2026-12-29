import { actions } from "astro:actions";
import {
  useCallback,
  useEffect,
  useState,
  type ComponentType,
} from "react";

import { DashboardShell } from "@/components/DashboardShell";
import type { NavLinkGroup } from "@/components/AppSidebar";
import { ExercisePanel } from "@/components/health/ExercisePanel";
import { ProfilePanel } from "@/components/health/ProfilePanel";
import {
  StepsPanel,
  type HuaweiBusyAction,
} from "@/components/health/StepsPanel";
import type { HealthOverview } from "@/lib/health/sync";

function CalorieChartFallback() {
  return (
    <div className="rounded-xl border bg-background p-5 shadow-sm">
      <h2 className="text-lg font-semibold">热量折线图</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        期望耗能线、步行耗能线与当日总耗能线；支持查看最近 7 天。
      </p>
      <p className="mt-5 text-sm text-muted-foreground">图表加载中...</p>
    </div>
  );
}

interface HealthPageProps {
  links: NavLinkGroup[];
  user: { email: string };
  returnTo: string;
  versionId?: string;
  huaweiStatus?: string | null;
  huaweiMessage?: string | null;
}


export function HealthPage({
  links,
  user,
  returnTo,
  versionId,
  huaweiStatus,
  huaweiMessage,
}: HealthPageProps) {
  const [overview, setOverview] = useState<HealthOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [CalorieChartPanel, setCalorieChartPanel] = useState<ComponentType<{
    overview: HealthOverview | null;
    loading: boolean;
  }> | null>(null);
  const [busy, setBusy] = useState<HuaweiBusyAction>(null);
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
    let cancelled = false;
    void import("@/components/health/CalorieChartPanel").then((module) => {
      if (!cancelled) {
        setCalorieChartPanel(() => module.CalorieChartPanel);
      }
    });
    return () => {
      cancelled = true;
    };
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

  return (
    <DashboardShell
      links={links}
      user={user}
      returnTo={returnTo}
      versionId={versionId}
    >
      <section className="mt-8 max-w-5xl space-y-5 md:mt-0">
        <header>
          <h1 className="text-2xl font-semibold">Health</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            个人健康数据面板（GMT+8）
          </p>
        </header>

        {notice ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        ) : null}

        <ProfilePanel
          profile={overview?.profile ?? null}
          loading={loading}
          onSaved={loadOverview}
          onNotice={setNotice}
          onError={setError}
        />

        <StepsPanel
          overview={overview}
          loading={loading}
          busy={busy}
          onConnect={handleConnect}
          onSync={handleSync}
          onDisconnect={handleDisconnect}
          onRefresh={loadOverview}
          onNotice={setNotice}
          onError={setError}
        />

        <ExercisePanel
          overview={overview}
          loading={loading}
          onRefresh={loadOverview}
          onNotice={setNotice}
          onError={setError}
        />

        {CalorieChartPanel ? (
          <CalorieChartPanel overview={overview} loading={loading} />
        ) : (
          <CalorieChartFallback />
        )}
      </section>
    </DashboardShell>
  );
}
