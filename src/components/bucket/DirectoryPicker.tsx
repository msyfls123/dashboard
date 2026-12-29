import { Autocomplete } from "@base-ui/react/autocomplete";
import { Check, ChevronDown, Folder, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { useBucketDirectories } from "@/components/bucket/directories-context";
import { getDirectoryDepthError, normalizeDirectory } from "@/lib/bucket";
import { cn } from "@/utils/shadcn";

interface DirectoryPickerProps {
  value: string;
  onChange: (value: string) => void | Promise<void>;
  onErrorChange?: (error: string | null) => void;
  disabled?: boolean;
  className?: string;
}

export function DirectoryPicker({
  value,
  onChange,
  onErrorChange,
  disabled = false,
  className,
}: DirectoryPickerProps) {
  const inputId = useId();
  const { directories, loadDirectories } = useBucketDirectories();
  const [draft, setDraft] = useState(() => normalizeDirectory(value));
  const [highlighted, setHighlighted] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [pendingCommit, setPendingCommit] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(normalizeDirectory(value));
  }, [value]);

  useEffect(() => {
    void loadDirectories();
  }, [loadDirectories]);

  const validationError = getDirectoryDepthError(draft);
  const displayError = validationError ?? error;

  useEffect(() => {
    onErrorChange?.(displayError ?? null);
  }, [displayError, onErrorChange]);

  const commit = useCallback(
    async (raw: string) => {
      const normalized = normalizeDirectory(raw);
      setDraft(normalized);
      if (getDirectoryDepthError(normalized)) {
        setError(null);
        return;
      }
      if (busyRef.current) {
        setPendingCommit(normalized);
        return;
      }
      if (normalized === value) {
        setError(null);
        return;
      }
      busyRef.current = true;
      setBusy(true);
      setError(null);
      try {
        await onChange(normalized);
      } catch (err) {
        setError(err instanceof Error ? err.message : "目录无效");
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [onChange, value],
  );

  useEffect(() => {
    if (busy || pendingCommit === null) return;
    const next = pendingCommit;
    setPendingCommit(null);
    void commit(next);
  }, [busy, pendingCommit, commit]);

  return (
    <div className={cn("relative flex flex-col gap-1", className)}>
      <Autocomplete.Root
        items={directories}
        value={draft}
        onValueChange={(next) => {
          setDraft(next);
          setError(null);
        }}
        onOpenChange={(open) => {
          if (open) void loadDirectories();
        }}
        onItemHighlighted={(item) => setHighlighted(item)}
        openOnInputClick
        disabled={disabled}
      >
        <Autocomplete.InputGroup className="relative">
          <Autocomplete.Input
            ref={inputRef}
            id={inputId}
            aria-label="目录路径"
            aria-invalid={Boolean(displayError)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && highlighted === undefined) {
                event.preventDefault();
                void commit(draft);
              }
            }}
            onBlur={() => {
              if (!disabled) void commit(draft);
            }}
            placeholder="/"
            disabled={disabled}
            className="h-9 w-full min-w-0 rounded-md border border-input bg-white py-1 pr-20 pl-2.5 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50"
          />
          <div className="absolute inset-y-0 right-0 flex items-center gap-1 pr-1">
            {busy ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            ) : null}
            {normalizeDirectory(draft) !== "/" ? (
              <button
                type="button"
                aria-label="回到根目录"
                disabled={disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setDraft("/");
                  setError(null);
                  inputRef.current?.focus();
                }}
                className="flex h-full w-7 items-center justify-center text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <X className="size-4" />
              </button>
            ) : null}
            <Autocomplete.Trigger
              type="button"
              aria-label="选择目录"
              className="flex h-full w-7 items-center justify-center text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronDown className="size-4" />
            </Autocomplete.Trigger>
          </div>
        </Autocomplete.InputGroup>
        <Autocomplete.Portal>
          <Autocomplete.Positioner
            sideOffset={4}
            align="start"
            className="isolate z-50"
          >
            <Autocomplete.Popup className="w-(--anchor-width) max-w-(--available-width) overflow-hidden rounded-md bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
              <Autocomplete.Empty>
                <div className="px-2 py-1.5 text-sm text-muted-foreground">
                  没有匹配的目录，可直接输入路径
                </div>
              </Autocomplete.Empty>
              <Autocomplete.List className="max-h-60 overflow-y-auto overscroll-contain outline-none">
                {(item: string) => (
                  <Autocomplete.Item
                    key={item}
                    value={item}
                    onClick={() => void commit(item)}
                    className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                  >
                    <Folder className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{item}</span>
                    {item === normalizeDirectory(value) ? (
                      <Check className="ml-auto size-4 shrink-0" />
                    ) : null}
                  </Autocomplete.Item>
                )}
              </Autocomplete.List>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      </Autocomplete.Root>
      {displayError ? (
        <p className="absolute -top-5 left-2 p-0.5 bg-destructive text-white text-xs">
          {displayError}
        </p>
      ) : null}
    </div>
  );
}
