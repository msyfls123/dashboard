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
import { cn } from "@/utils/shadcn";

interface SingleUploadProps {
  file: File;
  prefix?: string;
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

const CHUNK_SIZE = 5 * 1024 * 1024;
const MAX_CONCURRENT_PARTS = 3;

export const SingleUpload = ({
  file,
  prefix,
  onDelete,
  onCompleted,
}: SingleUploadProps) => {
  const chunkLength = useMemo(
    () => Math.ceil(file.size / CHUNK_SIZE),
    [file],
  );
  const key = useMemo(
    () => (prefix ? prefix + file.name : file.name),
    [file, prefix],
  );
  const [status, setStatus] = useState(Status.Idle);
  const [uploadedCount, setUploadedCount] = useState<number>(0);

  const handleUpload = useEffectEvent(async () => {
    // A single PUT is 1 Class A operation instead of create + part + complete.
    if (file.size <= CHUNK_SIZE) {
      setStatus(Status.Uploading);
      setUploadedCount(0);
      const formData = new FormData();
      formData.append("key", key);
      formData.append("file", file, key);
      try {
        const result = await actions.upload.put(formData);
        if (result.data) {
          setUploadedCount(1);
          setStatus(Status.Completed);
          onCompleted?.();
        } else {
          setStatus(Status.Error);
        }
      } catch (err) {
        console.error("Upload failed", err);
        setStatus(Status.Error);
      }
      return;
    }

    const uploadInit = await actions.upload.create({
      key,
      contentType: file.type,
    });
    if (!uploadInit.data?.uploadId) {
      setStatus(Status.Error);
      return;
    }
    setStatus(Status.Created);
    const { uploadId } = uploadInit.data;
    const abortUpload = async () => {
      try {
        await actions.upload.abort({ key, uploadId });
      } catch {
        // Ignore abort failures; the upload is already failed.
      }
    };

    const uploadPart = async (index: number): Promise<R2UploadedPart> => {
      const slicedBlob = file.slice(
        index * CHUNK_SIZE,
        (index + 1) * CHUNK_SIZE,
      );
      const formData = new FormData();
      formData.append("key", key);
      formData.append("uploadId", uploadId);
      formData.append("partNumber", String(index + 1));
      formData.append("file", slicedBlob, key);

      const uploadedPart = await actions.upload.part(formData);
      if (!uploadedPart.data?.etag) {
        throw new Error(`Part ${index + 1} upload failed`);
      }
      setUploadedCount((prev) => prev + 1);
      return uploadedPart.data;
    };

    setStatus(Status.Uploading);
    setUploadedCount(0);

    let parts: R2UploadedPart[];
    try {
      parts = await lastValueFrom(
        from(Array.from({ length: chunkLength }, (_, index) => index)).pipe(
          mergeMap((index) => from(uploadPart(index)), MAX_CONCURRENT_PARTS),
          toArray(),
        ),
      );
    } catch (err) {
      console.error("Upload failed", err);
      await abortUpload();
      setStatus(Status.Error);
      return;
    }
    parts.sort((a, b) => a.partNumber - b.partNumber);

    const result = await actions.upload.complete({
      uploadId,
      key,
      parts,
    });
    if (result.data) {
      setStatus(Status.Completed);
      onCompleted?.();
    } else {
      await abortUpload();
      setStatus(Status.Error);
    }
  });

  useEffect(() => {
    handleUpload();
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
            {uploadedCount} / {chunkLength}
          </span>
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
