import {
  ActionError,
  defineAction,
  type ActionAPIContext,
} from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";

import { getDirectoryDepthError, normalizeDirectory } from "@/lib/bucket";
import {
  getMultipartPlan,
  MAX_PART_COUNT,
  MAX_UPLOAD_SIZE,
  SINGLE_PUT_MAX_BYTES,
} from "@/lib/bucket-upload";
import {
  presignR2Put,
  signedR2Fetch,
  xmlTag,
  type R2S3Config,
} from "@/lib/r2-s3";

const MAX_KEY_LENGTH = 1024;
const MAX_CONTENT_TYPE_LENGTH = 255;

function requireUser(context: ActionAPIContext) {
  const user = context.locals.user;
  if (!user) {
    throw new ActionError({
      code: "UNAUTHORIZED",
      message: "请先登录",
    });
  }
  return user;
}

function getR2S3Config(): R2S3Config {
  const accountId = env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = (
    env.R2_ACCESS_KEY_ID || env.ACCESS_KEY_ID
  )?.trim();
  const secretAccessKey = (
    env.R2_SECRET_ACCESS_KEY || env.SECRET_ACCESS_KEY
  )?.trim();
  const bucket = env.R2_BUCKET_NAME?.trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new ActionError({
      code: "INTERNAL_SERVER_ERROR",
      message: "R2 S3 上传配置缺失",
    });
  }
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

function validateKey(raw: string): string {
  if (!raw || raw.length > MAX_KEY_LENGTH) {
    throw new ActionError({
      code: "BAD_REQUEST",
      message: "无效的对象 key",
    });
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    throw new ActionError({
      code: "BAD_REQUEST",
      message: "对象 key 包含非法字符",
    });
  }
  if (raw.startsWith("/") || raw.endsWith("/") || raw.includes("//")) {
    throw new ActionError({
      code: "BAD_REQUEST",
      message: "无效的对象 key",
    });
  }
  const segments = raw.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new ActionError({
      code: "BAD_REQUEST",
      message: "无效的对象 key",
    });
  }
  const lastSlash = raw.lastIndexOf("/");
  const directory =
    lastSlash === -1 ? "/" : normalizeDirectory(raw.slice(0, lastSlash + 1));
  const depthError = getDirectoryDepthError(directory);
  if (depthError) {
    throw new ActionError({
      code: "BAD_REQUEST",
      message: depthError,
    });
  }
  return raw;
}

function validateSize(size: number): number {
  if (
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > MAX_UPLOAD_SIZE
  ) {
    throw new ActionError({
      code: "BAD_REQUEST",
      message: "文件大小超出限制",
    });
  }
  return size;
}

function normalizeContentType(raw?: string): string {
  const value = (raw ?? "")
    .replace(/[\r\n]/g, " ")
    .trim()
    .slice(0, MAX_CONTENT_TYPE_LENGTH);
  return value || "application/octet-stream";
}

async function ensureCanWrite(key: string, overwrite: boolean) {
  if (overwrite) return;
  const existing = await env.bucket.head(key);
  if (existing) {
    throw new ActionError({
      code: "CONFLICT",
      message: `目标文件已存在：${key}`,
    });
  }
}

async function failFromS3(response: Response, action: string): Promise<never> {
  const text = await response.text().catch(() => "");
  const message =
    xmlTag(text, "Message") ??
    xmlTag(text, "Code") ??
    response.statusText ??
    "未知错误";
  throw new ActionError({
    code: "INTERNAL_SERVER_ERROR",
    message: `${action}失败：${message}`,
  });
}

function normalizeEtag(raw: string): string {
  const etag = raw.trim().replace(/^"|"$/g, "");
  if (!etag || !/^[A-Za-z0-9+/=_.:-]+$/.test(etag)) {
    throw new ActionError({
      code: "BAD_REQUEST",
      message: "无效的分片 ETag",
    });
  }
  return `"${etag}"`;
}

export const upload = {
  putLocal: defineAction({
    accept: "form",
    handler: async (formData: FormData, context) => {
      if (!import.meta.env.DEV) {
        throw new ActionError({
          code: "FORBIDDEN",
          message: "仅本地开发环境可用",
        });
      }
      requireUser(context);
      const rawKey = formData.get("key");
      if (typeof rawKey !== "string") {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: "无效的对象 key",
        });
      }
      const key = validateKey(rawKey);
      const file = formData.get("file");
      if (!(file instanceof File)) {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: "缺少上传文件",
        });
      }
      const size = validateSize(file.size);
      if (size > SINGLE_PUT_MAX_BYTES) {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: "本地直传仅支持单次 PUT，请使用较小的文件",
        });
      }
      const overwrite = formData.get("overwrite") === "true";
      await ensureCanWrite(key, overwrite);
      const contentType = normalizeContentType(file.type);
      const object = await env.bucket.put(key, file, {
        httpMetadata: { contentType },
      });
      return { key, size: object.size, etag: object.etag };
    },
  }),
  presignPut: defineAction({
    input: z.object({
      key: z.string().min(1).max(MAX_KEY_LENGTH),
      contentType: z.string().max(MAX_CONTENT_TYPE_LENGTH).optional(),
      size: z.number().int().nonnegative().max(MAX_UPLOAD_SIZE),
      overwrite: z.boolean().optional(),
    }),
    handler: async (input, context) => {
      requireUser(context);
      const key = validateKey(input.key);
      const size = validateSize(input.size);
      if (size > SINGLE_PUT_MAX_BYTES) {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: "大文件请使用分片上传",
        });
      }
      const overwrite = input.overwrite ?? false;
      await ensureCanWrite(key, overwrite);
      const contentType = normalizeContentType(input.contentType);
      const headers: Record<string, string> = {
        "Content-Type": contentType,
      };
      if (!overwrite) headers["If-None-Match"] = "*";
      const signed = await presignR2Put(getR2S3Config(), {
        key,
        expiresIn: 300,
        headers,
      });
      return signed;
    },
  }),
  createMultipart: defineAction({
    input: z.object({
      key: z.string().min(1).max(MAX_KEY_LENGTH),
      contentType: z.string().max(MAX_CONTENT_TYPE_LENGTH).optional(),
      size: z.number().int().nonnegative().max(MAX_UPLOAD_SIZE),
      overwrite: z.boolean().optional(),
    }),
    handler: async (input, context) => {
      requireUser(context);
      const key = validateKey(input.key);
      const size = validateSize(input.size);
      const overwrite = input.overwrite ?? false;
      await ensureCanWrite(key, overwrite);
      const plan = getMultipartPlan(size);
      const contentType = normalizeContentType(input.contentType);
      const response = await signedR2Fetch(getR2S3Config(), {
        method: "POST",
        key,
        query: [["uploads", ""]],
        headers: { "Content-Type": contentType },
      });
      if (!response.ok) return failFromS3(response, "创建分片上传");
      const body = await response.text();
      const uploadId = xmlTag(body, "UploadId");
      if (!uploadId) {
        throw new ActionError({
          code: "INTERNAL_SERVER_ERROR",
          message: "创建分片上传失败：未返回 UploadId",
        });
      }
      return {
        key,
        uploadId,
        partSize: plan.partSize,
        partCount: plan.partCount,
      };
    },
  }),
  presignParts: defineAction({
    input: z.object({
      key: z.string().min(1).max(MAX_KEY_LENGTH),
      uploadId: z.string().min(1).max(2048),
      partNumbers: z
        .array(z.number().int().min(1).max(MAX_PART_COUNT))
        .min(1)
        .max(100),
    }),
    handler: async (input, context) => {
      requireUser(context);
      const key = validateKey(input.key);
      const config = getR2S3Config();
      const partNumbers = Array.from(new Set(input.partNumbers));
      return Promise.all(
        partNumbers.map(async (partNumber) => {
          const signed = await presignR2Put(config, {
            key,
            expiresIn: 600,
            query: [
              ["partNumber", String(partNumber)],
              ["uploadId", input.uploadId],
            ],
          });
          return { partNumber, ...signed };
        }),
      );
    },
  }),
  completeMultipart: defineAction({
    input: z.object({
      key: z.string().min(1).max(MAX_KEY_LENGTH),
      uploadId: z.string().min(1).max(2048),
      parts: z
        .array(
          z.object({
            partNumber: z.number().int().min(1).max(MAX_PART_COUNT),
            etag: z.string().min(1).max(256),
          }),
        )
        .min(1)
        .max(MAX_PART_COUNT),
      overwrite: z.boolean().optional(),
    }),
    handler: async (input, context) => {
      requireUser(context);
      const key = validateKey(input.key);
      const overwrite = input.overwrite ?? false;
      await ensureCanWrite(key, overwrite);

      const seen = new Set<number>();
      const parts = [...input.parts]
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((part) => {
          if (seen.has(part.partNumber)) {
            throw new ActionError({
              code: "BAD_REQUEST",
              message: "存在重复的分片编号",
            });
          }
          seen.add(part.partNumber);
          return {
            partNumber: part.partNumber,
            etag: normalizeEtag(part.etag),
          };
        });

      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
        ...parts.map(
          (part) =>
            `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${part.etag}</ETag></Part>`,
        ),
        "</CompleteMultipartUpload>",
      ].join("");

      const response = await signedR2Fetch(getR2S3Config(), {
        method: "POST",
        key,
        query: [["uploadId", input.uploadId]],
        body: xml,
        headers: { "Content-Type": "application/xml" },
      });
      if (!response.ok) return failFromS3(response, "完成分片上传");
      const body = await response.text();
      const etag =
        xmlTag(body, "ETag") ?? response.headers.get("etag") ?? "";
      return { key, etag };
    },
  }),
  abortMultipart: defineAction({
    input: z.object({
      key: z.string().min(1).max(MAX_KEY_LENGTH),
      uploadId: z.string().min(1).max(2048),
    }),
    handler: async (input, context) => {
      requireUser(context);
      const key = validateKey(input.key);
      const response = await signedR2Fetch(getR2S3Config(), {
        method: "DELETE",
        key,
        query: [["uploadId", input.uploadId]],
      });
      if (!response.ok && response.status !== 404) {
        return failFromS3(response, "取消分片上传");
      }
      return { ok: true };
    },
  }),
};
