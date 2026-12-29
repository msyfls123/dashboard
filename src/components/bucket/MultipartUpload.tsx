import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

import { DirectoryPicker } from "@/components/bucket/DirectoryPicker";
import { SingleUpload } from "@/components/bucket/SingleUpload";
import { useBucketUploads } from "@/components/bucket/uploads-context";
import {
  useBucketDirectories,
  useDirectorySelection,
} from "@/components/bucket/directories-context";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { directoryToPrefix } from "@/lib/bucket";
import { cn } from "@/utils/shadcn";
import { displaySize } from "@/utils/file";

interface UploadItem {
  id: string;
  file: File;
  prefix: string;
  localUpload: boolean;
}

export const MultipartUpload = () => {
  const { notifyPrefixUsed } = useBucketDirectories();
  const { notifyUploaded } = useBucketUploads();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const [directory, setDirectory, directoriesReady] = useDirectorySelection({
    queryParam: "prefix",
  });
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [waitingFiles, setWaitingFiles] = useState<File[]>([]);
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const [completedIds, setCompletedIds] = useState<Set<string>>(new Set());
  const [completedItems, setCompletedItems] = useState<UploadItem[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [useCommonDev, setUseCommonDev] = useState(true);

  const appendFiles = useCallback((files: FileList | File[]) => {
    const next = Array.from(files);
    if (!next.length) return;
    setWaitingFiles((prev) => [...prev, ...next]);
  }, []);

  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = event.currentTarget.files;
      if (files?.length) appendFiles(files);
    },
    [appendFiles],
  );

  const handleInputClick = useCallback(
    (event: React.MouseEvent<HTMLInputElement>) => {
      // Allow selecting the same file again on the next pick.
      event.currentTarget.value = "";
    },
    [],
  );

  const handleDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  }, []);

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragActive(false);
      if (event.dataTransfer.files?.length) {
        appendFiles(event.dataTransfer.files);
      }
    },
    [appendFiles],
  );

  const handleRemoveWaiting = useCallback((index: number) => {
    setWaitingFiles((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const handleUpload = useCallback(() => {
    if (!waitingFiles.length || directoryError) return;
    const prefix = directoryToPrefix(directory);
    const batch = waitingFiles.map((file, index) => ({
      id: `${Date.now()}-${index}-${file.name}`,
      file,
      prefix,
      localUpload: !useCommonDev,
    }));
    setUploadItems((prev) => [...prev, ...batch]);
    setWaitingFiles([]);
    if (fileRef.current) fileRef.current.value = "";
  }, [directory, directoryError, useCommonDev, waitingFiles]);

  const handleDelete = useCallback((id: string) => {
    setUploadItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleCompleted = useCallback((id: string) => {
    setCompletedIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
    if (uploadItems.length === 0) return;
    if (!uploadItems.every((item) => completedIds.has(item.id))) return;
    setCompletedItems((prev) => [...prev, ...uploadItems]);
    setUploadItems([]);
    setCompletedIds(new Set());
  }, [uploadItems, completedIds]);

  const handleClearCompleted = useCallback(() => {
    setCompletedItems([]);
  }, []);

  return (
    <div className="flex flex-col items-start gap-4 mb-10 pb-10 border-b border-b-blue-600 w-full max-w-250">
      <div className="flex w-full flex-wrap items-end gap-3">
        <span className="leading-9 text-sm text-slate-600">上传到</span>
        <DirectoryPicker
          value={directory}
          onChange={setDirectory}
          onErrorChange={setDirectoryError}
          className="w-full max-w-sm"
        />
        {import.meta.env.DEV ? (
          <label className="flex h-9 items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={useCommonDev}
              onChange={(event) =>
                setUseCommonDev(event.currentTarget.checked)
              }
              className="size-4"
            />
            走 common-dev 上传
          </label>
        ) : null}
        <Button
          size="lg"
          className="h-9"
          onClick={handleUpload}
          disabled={
            !waitingFiles.length || Boolean(directoryError) || !directoriesReady
          }
        >
          Start
        </Button>
      </div>

      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "w-full max-w-250 rounded-xl border-2 border-dashed p-4 transition-colors",
          dragActive
            ? "border-blue-600 bg-blue-50"
            : "border-blue-500 bg-white",
        )}
      >
        <input
          multiple
          type="file"
          ref={fileRef}
          onChange={handleInputChange}
          onClick={handleInputClick}
          className="w-full cursor-pointer text-sm file:mr-3 file:rounded-md file:border-0 file:bg-blue-600 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-white hover:file:bg-blue-700"
        />
        <p className="mt-2 text-xs text-slate-600">
          也可以把文件拖拽到此处加入等待列表
        </p>
        {waitingFiles.length > 0 ? (
          <ul className="mt-3 space-y-1.5">
            {waitingFiles.map((file, index) => (
              <li
                key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
                className="flex items-center gap-3 rounded-md bg-white px-2.5 py-1.5 text-sm"
              >
                <span className="min-w-0 flex-1 truncate">{file.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {displaySize(file.size)}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveWaiting(index)}
                  aria-label={`移除 ${file.name}`}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-black/10"
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <ul className="max-w-250 grid w-full grid-cols-1 gap-4 md:grid-cols-4 md:gap-8">
        {uploadItems.map((item) => (
          <li key={item.id}>
            <SingleUpload
              file={item.file}
              prefix={item.prefix}
              localUpload={item.localUpload}
              onDelete={() => handleDelete(item.id)}
              onCompleted={() => {
                handleCompleted(item.id);
                notifyPrefixUsed(item.prefix);
                notifyUploaded({
                  key: item.prefix + item.file.name,
                  size: item.file.size,
                });
              }}
            />
          </li>
        ))}
      </ul>

      {completedItems.length > 0 ? (
        <Accordion className="w-full max-w-250 rounded-xl border bg-white px-4 dark:bg-background">
          <AccordionItem value="completed-uploads" className="border-b-0">
            <div className="flex items-center gap-2">
              <AccordionTrigger className="py-3 hover:no-underline">
                已完成上传（{completedItems.length}）
              </AccordionTrigger>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleClearCompleted}
              >
                Clear
              </Button>
            </div>
            <AccordionContent className="pt-0">
              <ul className="space-y-1.5">
                {completedItems.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center gap-3 rounded-md bg-white px-2.5 py-1.5 text-sm"
                  >
                    <span className="min-w-0 flex-1 break-all">
                      {item.prefix ? item.prefix + item.file.name : item.file.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {displaySize(item.file.size)}
                    </span>
                  </li>
                ))}
              </ul>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      ) : null}
    </div>
  );
};
