import { actions } from "astro:actions";
import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  Download,
  MoveRight,
  Pencil,
  RefreshCcw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DirectoryPicker } from "@/components/bucket/DirectoryPicker";
import { RenameDialog } from "@/components/bucket/RenameDialog";
import { useBucketUploads } from "@/components/bucket/uploads-context";

import {
  useBucketDirectories,
  useDirectorySelection,
} from "@/components/bucket/directories-context";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { LIST_LIMIT } from "@/consts";
import { directoryToPrefix, keyToDirectory, normalizeDirectory } from "@/lib/bucket";
import { cn } from "@/utils/shadcn";
import { displaySize } from "@/utils/file";

function BreakableKey({ value }: { value: string }) {
  const segments = value.split("/");
  return (
    <span className="min-w-0 flex-1 wrap-break-word break-all md:[word-break:normal]">
      {segments.map((segment, index) => (
        <span key={index}>
          {segment}
          {index < segments.length - 1 ? (
            <>
              /<wbr />
            </>
          ) : null}
        </span>
      ))}
    </span>
  );
}

type SortKey = "key" | "size" | "uploaded";
type SortState = { key: SortKey; direction: "asc" | "desc" };

function SortButton({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  sort: SortState;
  onSort: (key: SortKey) => void;
}) {
  const active = sort.key === sortKey;
  const Icon = !active
    ? ChevronsUpDown
    : sort.direction === "asc"
      ? ArrowUp
      : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 rounded-sm font-medium transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
        !active && "text-muted-foreground",
      )}
    >
      {label}
      <Icon className={cn("size-4", !active && "opacity-50")} />
    </button>
  );
}

function UploadedTime({ uploaded }: { uploaded?: Date }) {
  if (!uploaded) return <span>-</span>;
  const text = uploaded.toLocaleString();
  const spaceIndex = text.indexOf(" ");
  if (spaceIndex === -1) return <span>{text}</span>;
  return (
    <span className="flex flex-col whitespace-nowrap">
      <span>{text.slice(0, spaceIndex)}</span>
      <span>{text.slice(spaceIndex + 1)}</span>
    </span>
  );
}

export const BucketList = () => {
  const { directories, notifyPrefixUsed } = useBucketDirectories();
  const { recentUploads, renameRecentUpload, clearRecentUploads } =
    useBucketUploads();
  const [prefix, setPrefix, directoriesReady] = useDirectorySelection({
    queryParam: "prefix",
  });
  const [cursor, setCursor] = useState<string | undefined>();
  const [list, setList] = useState<Partial<R2Object>[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [moveTarget, setMoveTarget] = useDirectorySelection();
  const [moving, setMoving] = useState(false);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<SortState>({ key: "key", direction: "asc" });
  const requestRef = useRef(0);
  const handledUploadKeysRef = useRef<Set<string>>(new Set());

  const pinnedUploads = useMemo(
    () =>
      recentUploads
        .filter((item) => keyToDirectory(item.key) === prefix)
        .map((item) => ({
          key: item.key,
          size: item.size,
          uploaded: item.uploaded,
        })),
    [prefix, recentUploads],
  );

  const pinnedKeys = useMemo(
    () => new Set(pinnedUploads.map((item) => item.key)),
    [pinnedUploads],
  );

  const unpinnedList = useMemo(
    () =>
      list.filter(
        (item) => !item.key || !pinnedKeys.has(item.key),
      ),
    [list, pinnedKeys],
  );

  const filteredList = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const items = [...pinnedUploads, ...unpinnedList].filter(
      (item) => !query || item.key?.toLowerCase().includes(query),
    );
    const pinOrder = new Map(
      pinnedUploads.map((item, index) => [item.key, index]),
    );
    const direction = sort.direction === "asc" ? 1 : -1;
    return [...items].sort((a, b) => {
      const aPin = pinOrder.get(a.key ?? "");
      const bPin = pinOrder.get(b.key ?? "");
      if (aPin !== undefined || bPin !== undefined) {
        if (aPin !== undefined && bPin !== undefined) return aPin - bPin;
        return aPin !== undefined ? -1 : 1;
      }
      let diff = 0;
      if (sort.key === "key") {
        diff = (a.key ?? "").localeCompare(b.key ?? "");
      } else if (sort.key === "size") {
        diff = (a.size ?? -1) - (b.size ?? -1);
      } else {
        diff =
          (a.uploaded ? new Date(a.uploaded).getTime() : 0) -
          (b.uploaded ? new Date(b.uploaded).getTime() : 0);
      }
      if (diff === 0 && sort.key !== "key") {
        diff = (a.key ?? "").localeCompare(b.key ?? "");
      }
      return diff * direction;
    });
  }, [filter, pinnedUploads, sort, unpinnedList]);

  const handleSort = useCallback((key: SortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, direction: prev.direction === "asc" ? "desc" : "asc" }
        : { key, direction: "asc" },
    );
  }, []);

  useEffect(() => {
    if (!directoriesReady) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("prefix") === prefix) return;
    params.set("prefix", prefix);
    const query = params.toString().replace(/%2F/gi, "/");
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}?${query}${window.location.hash}`,
    );
  }, [directoriesReady, prefix]);

  useEffect(() => {
    if (!directoriesReady) return;
    let cancelled = false;
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);

    actions.bucket
      .list({
        prefix: directoryToPrefix(prefix),
        limit: LIST_LIMIT,
      })
      .then(({ data, error: actionError }) => {
        if (cancelled || requestId !== requestRef.current) return;
        if (actionError) {
          setError(actionError.message);
          setList([]);
          setCursor(undefined);
        } else if (data) {
          setList(data.objects);
          setCursor(data.cursor);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled || requestId !== requestRef.current) return;
        setError(err instanceof Error ? err.message : "加载失败");
        setList([]);
        setCursor(undefined);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [directoriesReady, prefix, reloadKey]);

  useEffect(() => {
    const current = new Set(recentUploads.map((item) => item.key));
    for (const key of handledUploadKeysRef.current) {
      if (!current.has(key)) handledUploadKeysRef.current.delete(key);
    }
    const newKeys = recentUploads
      .filter(
        (item) =>
          !handledUploadKeysRef.current.has(item.key) &&
          keyToDirectory(item.key) === prefix,
      )
      .map((item) => item.key);
    if (newKeys.length === 0) return;
    for (const key of newKeys) handledUploadKeysRef.current.add(key);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const key of newKeys) next.add(key);
      return next;
    });
  }, [prefix, recentUploads]);

  useEffect(() => {
    const available = new Set(
      [...list, ...pinnedUploads]
        .map((item) => item.key)
        .filter((key): key is string => Boolean(key)),
    );
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (available.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [list, pinnedUploads]);

  const handlePrefixChange = useCallback(async (next: string) => {
    const normalized = normalizeDirectory(next);
    if (normalized !== "/" && !directories.includes(normalized)) {
      const result = await actions.bucket.exists({ prefix: normalized });
      if (result.error) throw new Error(result.error.message);
      if (!result.data?.exists) {
        throw new Error(`目录不存在：${normalized}`);
      }
    }
    setPrefix(normalized);
    clearRecentUploads();
    setSelectedKeys(new Set());
    setFilter("");
    setNotice(null);
  }, [clearRecentUploads, directories, setPrefix]);

  const handleRefresh = useCallback(() => {
    clearRecentUploads();
    setNotice(null);
    setReloadKey((key) => key + 1);
  }, [clearRecentUploads]);

  const handleLoadMore = useCallback(async () => {
    if (!cursor || loading) return;
    const requestId = requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const { data, error: actionError } = await actions.bucket.list({
        prefix: directoryToPrefix(prefix),
        cursor,
        limit: LIST_LIMIT,
      });
      if (requestId !== requestRef.current) return;
      if (actionError) {
        setError(actionError.message);
        return;
      }
      if (data) {
        setList((prev) => {
          const merged = new Map(
            prev
              .filter((item) => item.key)
              .map((item) => [item.key!, item]),
          );
          for (const item of data.objects) {
            if (item.key) merged.set(item.key, item);
          }
          return Array.from(merged.values());
        });
        setCursor(data.cursor);
      }
    } catch (err) {
      if (requestId !== requestRef.current) return;
      setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
      }
    }
  }, [cursor, loading, prefix]);

  const handleToggleAll = useCallback(
    (checked: boolean) => {
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const item of filteredList) {
          if (!item.key) continue;
          if (checked) next.add(item.key);
          else next.delete(item.key);
        }
        return next;
      });
    },
    [filteredList],
  );

  const handleToggleRow = useCallback((key: string, checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const handleMove = useCallback(async () => {
    const keys = Array.from(selectedKeys);
    if (!keys.length || moving) return;
    const target = normalizeDirectory(moveTarget);
    if (
      !window.confirm(`确定将选中的 ${keys.length} 个对象移动到 ${target}？`)
    ) {
      return;
    }
    setMoving(true);
    setError(null);
    setNotice(null);
    try {
      const { data, error: actionError } = await actions.bucket.move({
        keys,
        prefix: target,
      });
      if (actionError) {
        setError(actionError.message);
        return;
      }
      if (!data) return;
      if (data.failed.length > 0) {
        setError(
          `部分对象移动失败：${data.failed
            .map((item) => `${item.key}（${item.error}）`)
            .join("；")}`,
        );
      } else {
        setNotice(`已移动 ${data.moved.length} 个对象到 ${target}`);
      }
      setSelectedKeys(new Set(data.failed.map((item) => item.key)));
      if (data.moved.length > 0) {
        clearRecentUploads();
        notifyPrefixUsed(target);
        setReloadKey((key) => key + 1);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "移动失败");
    } finally {
      setMoving(false);
    }
  }, [
    clearRecentUploads,
    moveTarget,
    moving,
    notifyPrefixUsed,
    selectedKeys,
  ]);

  const handleRenamed = useCallback(
    (oldKey: string, newKey: string) => {
      setList((prev) =>
        prev.map((item) =>
          item.key === oldKey ? { ...item, key: newKey } : item,
        ),
      );
      renameRecentUpload(oldKey, newKey);
      setSelectedKeys((prev) => {
        if (!prev.has(oldKey)) return prev;
        const next = new Set(prev);
        next.delete(oldKey);
        next.add(newKey);
        return next;
      });
      setError(null);
      setNotice(`已将 ${oldKey} 重命名为 ${newKey}`);
    },
    [renameRecentUpload],
  );

  const allSelected =
    filteredList.length > 0 &&
    filteredList.every(
      (item) => Boolean(item.key) && selectedKeys.has(item.key!),
    );
  const someSelected = selectedKeys.size > 0;
  const columnBackground = (index: number) =>
    index % 2 === 0
      ? "bg-gray-50 dark:bg-background"
      : "bg-gray-100 dark:bg-muted/30";

  return (
    <div className="max-w-250 space-y-5">
      <div className="sticky top-0 z-40 -mx-4 space-y-3 bg-background/95 px-4 py-2 backdrop-blur md:static md:mx-0 md:space-y-5 md:bg-transparent md:p-0 md:backdrop-blur-none">
      <div className="flex flex-wrap items-end gap-3">
        <DirectoryPicker
          value={prefix}
          onChange={handlePrefixChange}
          className="w-52"
        />
        <Button onClick={handleRefresh} disabled={loading || !directoriesReady}>
          <RefreshCcw />
          Refresh List
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted p-3">
        <Input
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
          placeholder="Filter keys..."
          aria-label="过滤对象"
          className="h-9 w-60 bg-white dark:bg-input/30"
        />
        {selectedKeys.size > 0 ? (
          <>
            <Separator orientation="vertical" className="h-6 self-center!" />
            <span className="text-sm font-medium">
              已选 {selectedKeys.size} 项
            </span>
            <DirectoryPicker
              value={moveTarget}
              onChange={setMoveTarget}
              className="w-48"
            />
            <Button onClick={handleMove} disabled={moving}>
              <MoveRight />
              {moving ? "移动中..." : "Move"}
            </Button>
            <Separator orientation="vertical" className="h-6 self-center!" />
            <Button
              variant="outline"
              onClick={() => setSelectedKeys(new Set())}
              disabled={moving}
            >
              取消
            </Button>
          </>
        ) : null}
      </div>
      </div>

      {error ? (
        <div className="rounded-md border border-destructive/30 bg-white px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="flex items-start justify-between gap-3 rounded-md border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-800">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="关闭提示"
            className="inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-emerald-100"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}

      <div className={cursor ? "relative mb-5" : "relative"}>
        <div className="rounded-lg border bg-white dark:bg-background">
          <Table className="table-fixed min-w-120 md:min-w-0">
          <TableHeader>
            <TableRow>
              <TableHead
                className={cn(
                  "sticky left-0 z-20 w-[35vw] min-w-0 after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-border md:w-[45%] md:min-w-45",
                  columnBackground(0),
                )}
                aria-sort={
                  sort.key === "key"
                    ? sort.direction === "asc"
                      ? "ascending"
                      : "descending"
                    : "none"
                }
              >
                <div className="flex items-center gap-2">
                  <Checkbox
                    checked={allSelected}
                    indeterminate={someSelected && !allSelected}
                    onCheckedChange={(checked) => handleToggleAll(checked)}
                    aria-label="选择全部"
                    disabled={filteredList.length === 0}
                  />
                  <SortButton
                    label="Key"
                    sortKey="key"
                    sort={sort}
                    onSort={handleSort}
                  />
                </div>
              </TableHead>
              <TableHead
                className={columnBackground(1)}
                aria-sort={
                  sort.key === "size"
                    ? sort.direction === "asc"
                      ? "ascending"
                      : "descending"
                    : "none"
                }
              >
                <SortButton
                  label="Size"
                  sortKey="size"
                  sort={sort}
                  onSort={handleSort}
                />
              </TableHead>
              <TableHead
                className={columnBackground(2)}
                aria-sort={
                  sort.key === "uploaded"
                    ? sort.direction === "asc"
                      ? "ascending"
                      : "descending"
                    : "none"
                }
              >
                <SortButton
                  label="Uploaded"
                  sortKey="uploaded"
                  sort={sort}
                  onSort={handleSort}
                />
              </TableHead>
              <TableHead
                className={cn(
                  "sticky right-0 z-20 w-28 text-left before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-border md:w-44 lg:w-56",
                  columnBackground(3),
                )}
              >
                Actions
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredList.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={4}
                  className="h-24 bg-white text-center text-muted-foreground dark:bg-background"
                >
                  {loading || !directoriesReady
                    ? "加载中..."
                    : list.length === 0
                      ? "当前目录暂无对象"
                      : "没有匹配的对象"}
                </TableCell>
              </TableRow>
            ) : (
              filteredList.map((item) => {
                const key = item.key ?? "";
                const selected = selectedKeys.has(key);
                return (
                  <TableRow
                    key={key}
                    className="group"
                    data-state={selected ? "selected" : undefined}
                  >
                    <TableCell
                      className={cn(
                        "sticky left-0 z-10 min-w-0 whitespace-normal group-hover:bg-muted group-data-[state=selected]:bg-muted after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-border",
                        columnBackground(0),
                      )}
                    >
                      <div className="flex items-start gap-2 pr-2">
                        <Checkbox
                          checked={selected}
                          onCheckedChange={(checked) =>
                            handleToggleRow(key, checked)
                          }
                          aria-label={`选择 ${key}`}
                          className="mt-0.5 shrink-0"
                        />
                        <BreakableKey value={key} />
                      </div>
                    </TableCell>
                    <TableCell className={columnBackground(1)}>
                      {Number.isSafeInteger(item.size)
                        ? displaySize(item.size ?? 0)
                        : "N/A"}
                    </TableCell>
                    <TableCell className={columnBackground(2)}>
                      <UploadedTime uploaded={item.uploaded} />
                    </TableCell>
                    <TableCell
                      className={cn(
                        "sticky right-0 z-10 text-left group-hover:bg-muted group-data-[state=selected]:bg-muted before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-border",
                        columnBackground(3),
                      )}
                    >
                      <div className="flex items-center gap-1">
                        <Button
                          render={
                            <a
                              href={`https://cdn-common.ebichu.cc/${key}`}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`下载 ${key}`}
                            />
                          }
                          variant="outline"
                          className="size-10 p-0 md:h-8 md:w-auto md:px-2.5"
                        >
                          <Download className="size-5 md:size-4" />
                          <span className="hidden md:inline">Download</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setRenamingKey(key)}
                          aria-label={`重命名 ${key}`}
                          className="size-10 p-0 md:h-8 md:w-auto md:px-2.5"
                        >
                          <Pencil className="size-5 md:size-4" />
                          <span className="hidden lg:inline">Rename</span>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
          </Table>
        </div>

        {cursor ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 left-9/40">
            <Button
              size="xs"
              onClick={handleLoadMore}
              disabled={loading}
              className="absolute -translate-1/2 pointer-events-auto rounded-full bg-purple-500 text-white hover:bg-purple-500/80 active:translate-y-[calc(-50%+1px)]!"
            >
              Load More
            </Button>
          </div>
        ) : null}
      </div>

      <RenameDialog
        open={renamingKey !== null}
        originalKey={renamingKey ?? ""}
        onOpenChange={(open) => {
          if (!open) setRenamingKey(null);
        }}
        onRenamed={(newKey) => {
          if (renamingKey) handleRenamed(renamingKey, newKey);
          setRenamingKey(null);
        }}
      />
    </div>
  );
};
