import { actions } from "astro:actions";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { from, lastValueFrom, mergeMap, toArray } from "rxjs";

import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  getMultipartPlan,
  SINGLE_PUT_MAX_BYTES,
} from "@/lib/bucket-upload";
import { cn } from "@/utils/shadcn";

interface SingleUploadProps {
  file: File;
  prefix?: string;
  localUpload?: boolean;
  onDelete: () => void;
  onCompleted?: () => void;
}

enum Status {
  Idle = "idle",
  Created = "created",
  Uploading = "uploading",
  Completed = "completed",
  Aborted = "aborted",
  Error = "error",
}

const MAX_CONCURRENT_PARTS = 3;
const MAX_RETRIES = 2;

class UploadHttpError extends Error {
  retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

const errorMessageOf = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message : fallback;

export const SingleUpload = ({
  file,
  prefix,
  localUpload = false,
  onDelete,
  onCompleted,
}: SingleUploadProps) => {
  const key = useMemo(
    () => (prefix ? prefix + file.name : file.name),
    [file, prefix],
  );
  const initialParts = useMemo(
    () =>
      file.size <= SINGLE_PUT_MAX_BYTES
        ? 1
        : getMultipartPlan(file.size).partCount,
    [file],
  );
  const [status, setStatus] = useState(Status.Idle);
  const [uploadedCount, setUploadedCount] = useState<number>(0);
  const [totalParts, setTotalParts] = useState<number>(initialParts);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleUpload = useEffectEvent(async () => {
    setErrorMessage(null);
    const contentType = file.type || "application/octet-stream";
    const askOverwrite = () =>
      window.confirm(`目标文件已存在：${key}\n是否覆盖？`);

    if (localUpload) {
      setTotalParts(1);
      setUploadedCount(0);
      if (file.size > SINGLE_PUT_MAX_BYTES) {
        setErrorMessage("本地 Miniflare 直传仅支持单次 PUT，请改用 common-dev 上传");
        setStatus(Status.Error);
        return;
      }
      setStatus(Status.Uploading);
      let overwrite = false;
      try {
        for (;;) {
          const formData = new FormData();
          formData.append("key", key);
          formData.append("overwrite", String(overwrite));
          formData.append("file", file, file.name);
          const result = await actions.upload.putLocal(formData);
          if (result.error) {
            if (result.error.code === "CONFLICT") {
              if (!overwrite && askOverwrite()) {
                overwrite = true;
                continue;
              }
              setStatus(Status.Aborted);
              return;
            }
            throw new Error(result.error.message);
          }
          setUploadedCount(1);
          setStatus(Status.Completed);
          onCompleted?.();
          return;
        }
      } catch (err) {
        console.error("Upload failed", err);
        setErrorMessage(errorMessageOf(err, "上传失败"));
        setStatus(Status.Error);
      }
      return;
    }

    if (file.size <= SINGLE_PUT_MAX_BYTES) {
      setTotalParts(1);
      setUploadedCount(0);
      setStatus(Status.Uploading);
      let overwrite = false;
      try {
        for (;;) {
          const presigned = await actions.upload.presignPut({
            key,
            contentType,
            size: file.size,
            overwrite,
          });
          if (presigned.error) {
            if (presigned.error.code === "CONFLICT") {
              if (!overwrite && askOverwrite()) {
                overwrite = true;
                continue;
              }
              setStatus(Status.Aborted);
              return;
            }
            throw new Error(presigned.error.message);
          }
          const { url, headers } = presigned.data;
          const response = await fetch(url, {
            method: "PUT",
            body: file,
            headers,
          });
          if (response.status === 412 && !overwrite) {
            if (askOverwrite()) {
              overwrite = true;
              continue;
            }
            setStatus(Status.Aborted);
            return;
          }
          if (!response.ok) {
            throw new UploadHttpError(
              `上传失败：HTTP ${response.status}`,
              false,
            );
          }
          setUploadedCount(1);
          setStatus(Status.Completed);
          onCompleted?.();
          return;
        }
      } catch (err) {
        console.error("Upload failed", err);
        setErrorMessage(errorMessageOf(err, "上传失败"));
        setStatus(Status.Error);
      }
      return;
    }

    let overwrite = false;
    let created: {
      key: string;
      uploadId: string;
      partSize: number;
      partCount: number;
    };
    try {
      for (;;) {
        const result = await actions.upload.createMultipart({
          key,
          contentType,
          size: file.size,
          overwrite,
        });
        if (result.error) {
          if (result.error.code === "CONFLICT") {
            if (!overwrite && askOverwrite()) {
              overwrite = true;
              continue;
            }
            setStatus(Status.Aborted);
            return;
          }
          throw new Error(result.error.message);
        }
        if (!result.data) throw new Error("创建分片上传失败");
        created = result.data;
        break;
      }
    } catch (err) {
      console.error("Upload failed", err);
      setErrorMessage(errorMessageOf(err, "创建分片上传失败"));
      setStatus(Status.Error);
      return;
    }

    const { uploadId, partSize } = created;
    setTotalParts(created.partCount);
    setUploadedCount(0);
    setStatus(Status.Uploading);

    const abortUpload = async () => {
      try {
        await actions.upload.abortMultipart({ key, uploadId });
      } catch {
        // Ignore abort failures; the upload is already failed.
      }
    };

    const uploadPart = async (index: number): Promise<R2UploadedPart> => {
      const partNumber = index + 1;
      const blob = file.slice(index * partSize, (index + 1) * partSize);
      let lastError: unknown;

      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          const presigned = await actions.upload.presignParts({
            key,
            uploadId,
            partNumbers: [partNumber],
          });
          if (presigned.error) {
            throw new UploadHttpError(presigned.error.message, false);
          }
          const signed = presigned.data?.[0];
          if (!signed?.url) {
            throw new UploadHttpError(
              `Part ${partNumber} 未返回上传地址`,
              false,
            );
          }
          const response = await fetch(signed.url, {
            method: "PUT",
            body: blob,
          });
          if (!response.ok) {
            const retryable =
              response.status === 403 ||
              response.status === 408 ||
              response.status === 429 ||
              response.status >= 500;
            throw new UploadHttpError(
              `Part ${partNumber} 上传失败：HTTP ${response.status}`,
              retryable,
            );
          }
          const etag = response.headers.get("ETag");
          if (!etag) {
            throw new UploadHttpError(
              "无法读取 ETag，请检查 R2 bucket CORS 的 ExposeHeaders 是否包含 ETag",
              false,
            );
          }
          setUploadedCount((prev) => prev + 1);
          return { partNumber, etag };
        } catch (err) {
          lastError = err;
          const retryable =
            !(err instanceof UploadHttpError) || err.retryable;
          if (attempt >= MAX_RETRIES || !retryable) break;
          await new Promise((resolve) =>
            setTimeout(resolve, 500 * 2 ** attempt),
          );
        }
      }

      throw lastError instanceof Error
        ? lastError
        : new Error(`Part ${partNumber} 上传失败`);
    };

    let parts: R2UploadedPart[];
    try {
      parts = await lastValueFrom(
        from(
          Array.from({ length: created.partCount }, (_, index) => index),
        ).pipe(
          mergeMap((index) => from(uploadPart(index)), MAX_CONCURRENT_PARTS),
          toArray(),
        ),
      );
    } catch (err) {
      console.error("Upload failed", err);
      await abortUpload();
      setErrorMessage(errorMessageOf(err, "分片上传失败"));
      setStatus(Status.Error);
      return;
    }
    parts.sort((a, b) => a.partNumber - b.partNumber);

    try {
      let result = await actions.upload.completeMultipart({
        key,
        uploadId,
        parts,
        overwrite,
      });
      if (
        result.error?.code === "CONFLICT" &&
        !overwrite &&
        askOverwrite()
      ) {
        overwrite = true;
        result = await actions.upload.completeMultipart({
          key,
          uploadId,
          parts,
          overwrite: true,
        });
      }
      if (result.error) {
        if (result.error.code === "CONFLICT") {
          await abortUpload();
          setStatus(Status.Aborted);
          return;
        }
        throw new Error(result.error.message);
      }
      if (!result.data) throw new Error("完成分片上传失败");
      setStatus(Status.Completed);
      onCompleted?.();
    } catch (err) {
      console.error("Upload failed", err);
      await abortUpload();
      setErrorMessage(errorMessageOf(err, "完成分片上传失败"));
      setStatus(Status.Error);
    }
  });

  useEffect(() => {
    void handleUpload();
  }, [file]);

  return (
    <Item variant="outline" size="sm" className="bg-white dark:bg-background">
      <ItemMedia>
        <span
          className={cn(
            "inline-block size-3 rounded-full",
            status === Status.Idle && "bg-cyan-500",
            status === Status.Uploading && "bg-amber-400",
            status === Status.Error && "bg-rose-600",
            status === Status.Completed && "bg-green-500",
          )}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="break-all">{key}</ItemTitle>
        <ItemDescription className="flex flex-wrap gap-x-2">
          <span>Status: {status}</span>
          <span>
            {uploadedCount} / {totalParts}
          </span>
          {errorMessage ? (
            <span className="basis-full text-destructive">{errorMessage}</span>
          ) : null}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          variant="destructive"
          size="sm"
          onClick={onDelete}
          disabled={[Status.Created, Status.Uploading].includes(status)}
        >
          Delete
        </Button>
      </ItemActions>
    </Item>
  );
};
