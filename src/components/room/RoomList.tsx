import { actions } from "astro:actions";
import {
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Unlock,
  Users,
} from "lucide-react";
import { useCallback, useState, type FormEvent } from "react";

import type { NavLinkGroup } from "@/components/AppSidebar";
import { DashboardShell } from "@/components/DashboardShell";
import { GridBackground } from "@/components/bucket/GridBackground";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ROOM_LIMITS, type RoomSummary } from "@/lib/room/types";

const PARTICIPANT_OPTIONS = ["2", "3", "4"] as const;

interface RoomListProps {
  links: NavLinkGroup[];
  user: { email: string };
  returnTo: string;
  versionId?: string;
  initialRooms: RoomSummary[];
}

function formatGmt8(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function RoomList({
  links,
  user,
  returnTo,
  versionId,
  initialRooms,
}: RoomListProps) {
  const [rooms, setRooms] = useState<RoomSummary[]>(initialRooms);
  const [name, setName] = useState("");
  const [maxParticipants, setMaxParticipants] = useState<string>("4");
  const [password, setPassword] = useState("");
  const [creating, setCreating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleMaxParticipantsChange = useCallback((value: unknown) => {
    if (
      typeof value === "string" &&
      (PARTICIPANT_OPTIONS as readonly string[]).includes(value)
    ) {
      setMaxParticipants(value);
    }
  }, []);

  const handleCreate = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setError(null);

      const trimmedName = name.trim();
      if (
        trimmedName.length < ROOM_LIMITS.nameMin ||
        trimmedName.length > ROOM_LIMITS.nameMax
      ) {
        setError(
          `房间名需为 ${ROOM_LIMITS.nameMin}–${ROOM_LIMITS.nameMax} 个字符`,
        );
        return;
      }
      if (password !== "") {
        if (
          password.length < ROOM_LIMITS.passwordMin ||
          password.length > ROOM_LIMITS.passwordMax
        ) {
          setError(
            `房间密码长度需为 ${ROOM_LIMITS.passwordMin}–${ROOM_LIMITS.passwordMax} 个字符`,
          );
          return;
        }
      }

      setCreating(true);
      try {
        const result = await actions.room.create({
          name: trimmedName,
          maxParticipants: Number(maxParticipants),
          password: password === "" ? null : password,
        });
        if (result.error) {
          setError(result.error.message);
          return;
        }

        const target = new URL(
          `/room/${encodeURIComponent(result.data.room.id)}`,
          window.location.origin,
        );
        if (password !== "") {
          target.searchParams.set("password", password);
        }
        window.location.assign(`${target.pathname}${target.search}`);
      } catch (createError) {
        setError(
          createError instanceof Error
            ? createError.message
            : "创建房间失败，请重试",
        );
      } finally {
        setCreating(false);
      }
    },
    [maxParticipants, name, password],
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const result = await actions.room.list({});
      if (result.error) {
        setError(result.error.message);
        return;
      }
      setRooms(result.data.rooms);
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : "刷新房间列表失败",
      );
    } finally {
      setRefreshing(false);
    }
  }, []);

  return (
    <DashboardShell
      links={links}
      user={user}
      returnTo={returnTo}
      versionId={versionId}
      background={<GridBackground />}
    >
      <section className="mt-8 max-w-5xl space-y-5 md:mt-0">
        <header>
          <h1 className="text-2xl font-semibold">Room</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            创建或加入一个最多 4 人的临时通话房间
          </p>
        </header>

        {error ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        ) : null}

        <form
          onSubmit={handleCreate}
          className="rounded-xl border bg-background p-5 shadow-sm"
        >
          <div className="flex items-center gap-2">
            <Plus className="size-4 text-muted-foreground" />
            <h2 className="text-lg font-semibold">创建房间</h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            创建后你自动成为管理员，并占用 1 个名额。
          </p>

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1.5 lg:col-span-2">
              <span className="text-xs font-semibold text-muted-foreground">
                房间名
              </span>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={ROOM_LIMITS.nameMax}
                placeholder="例如：晚饭后随便聊聊"
                disabled={creating}
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-muted-foreground">
                容纳人数
              </span>
              <Select
                items={PARTICIPANT_OPTIONS.map((value) => ({
                  value,
                  label: `${value} 人`,
                }))}
                value={maxParticipants}
                onValueChange={handleMaxParticipantsChange}
              >
                <SelectTrigger disabled={creating}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PARTICIPANT_OPTIONS.map((value) => (
                    <SelectItem key={value} value={value}>
                      <SelectItemText>{value} 人</SelectItemText>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-muted-foreground">
                密码（可选）
              </span>
              <Input
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                maxLength={ROOM_LIMITS.passwordMax}
                placeholder="留空表示无密码"
                disabled={creating}
              />
            </label>
          </div>

          <div className="mt-4 flex items-center justify-end">
            <Button type="submit" disabled={creating}>
              {creating ? (
                <>
                  <Loader2 className="animate-spin" />
                  创建中...
                </>
              ) : (
                "创建房间"
              )}
            </Button>
          </div>
        </form>

        <div className="rounded-xl border bg-background p-5 shadow-sm">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold">活跃房间</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                共 {rooms.length} 个房间
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
            >
              <RefreshCw className={refreshing ? "animate-spin" : undefined} />
              刷新
            </Button>
          </div>

          {rooms.length === 0 ? (
            <p className="mt-6 text-sm text-muted-foreground">
              暂时没有活跃房间，创建一个吧。
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {rooms.map((room) => {
                const full = room.participantCount >= room.maxParticipants;
                return (
                  <li
                    key={room.id}
                    className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-base font-semibold">
                          {room.name}
                        </h3>
                        <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                          <Users className="size-3" />
                          {room.participantCount}/{room.maxParticipants}
                          {full ? "（已满）" : ""}
                        </span>
                        {room.hasPassword ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800">
                            <Lock className="size-3" />
                            有密码
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                            <Unlock className="size-3" />
                            无密码
                          </span>
                        )}
                      </div>
                      <p className="mt-1 truncate text-xs text-muted-foreground">
                        创建者：{room.creatorEmail ?? "未知"} · 创建于{" "}
                        {formatGmt8(room.createdAt)}
                      </p>
                    </div>

                    <a
                      href={`/room/${encodeURIComponent(room.id)}`}
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                    >
                      进入房间
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </DashboardShell>
  );
}
