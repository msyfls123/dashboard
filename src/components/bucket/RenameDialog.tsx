import { actions } from "astro:actions";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface RenameDialogProps {
  open: boolean;
  originalKey: string;
  onOpenChange: (open: boolean) => void;
  onRenamed: (newKey: string) => void;
}

export function RenameDialog({
  open,
  originalKey,
  onOpenChange,
  onRenamed,
}: RenameDialogProps) {
  const lastSlash = originalKey.lastIndexOf("/");
  const prefix = lastSlash >= 0 ? originalKey.slice(0, lastSlash + 1) : "";
  const originalName = originalKey.slice(prefix.length);
  const [name, setName] = useState(originalName);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(originalName);
    setError(null);
    setSaving(false);
  }, [open, originalName]);

  const handleSave = async () => {
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("请输入新的文件名");
      return;
    }
    if (trimmed.includes("/")) {
      setError("文件名不能包含 /");
      return;
    }
    const newKey = `${prefix}${trimmed}`;
    if (newKey === originalKey) {
      onOpenChange(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { data, error: actionError } = await actions.bucket.rename({
        key: originalKey,
        newKey,
      });
      if (actionError) {
        setError(actionError.message);
        return;
      }
      if (data) {
        onRenamed(data.key);
        onOpenChange(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "重命名失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!saving) onOpenChange(nextOpen);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>重命名文件</DialogTitle>
          <DialogDescription>
            只能修改文件名，目录前缀不可更改。
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              原 Key
            </span>
            <div className="max-h-24 overflow-y-auto rounded-md border bg-muted/50 px-2.5 py-1.5 font-mono text-xs break-all">
              {originalKey}
            </div>
          </div>
          <div className="grid gap-1.5">
            <label
              htmlFor="bucket-rename-name"
              className="text-xs font-medium text-muted-foreground"
            >
              新 Key
            </label>
            <div className="flex h-9 w-full min-w-0 overflow-hidden rounded-md border border-input bg-white shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
              {prefix ? (
                <span className="flex shrink-0 items-center border-r border-input bg-muted px-2.5 font-mono text-xs text-muted-foreground">
                  {prefix}
                </span>
              ) : null}
              <input
                id="bucket-rename-name"
                value={name}
                onChange={(event) => {
                  setName(event.currentTarget.value);
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleSave();
                  }
                }}
                placeholder="新文件名"
                autoComplete="off"
                spellCheck={false}
                disabled={saving}
                className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-base outline-none placeholder:text-muted-foreground disabled:opacity-50 md:text-sm"
              />
            </div>
          </div>
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={saving || !name.trim()}
            onClick={() => void handleSave()}
          >
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
