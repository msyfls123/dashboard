import {
  ActionError,
  defineAction,
  type ActionAPIContext,
} from 'astro:actions';
import { z } from 'astro/zod';
import { env } from "cloudflare:workers";
import { directoryToPrefix, getDirectoryDepthError, normalizeDirectory, normalizePrefix } from '@/lib/bucket';

function requireUser(context: ActionAPIContext) {
  const user = context.locals.user;
  if (!user) {
    throw new ActionError({
      code: 'UNAUTHORIZED',
      message: '请先登录',
    });
  }
  return user;
}

export const bucket = {
  list: defineAction({
    input: z.object({
      limit: z.number().int().min(1).max(1000).optional(),
      cursor: z.string().optional(),
      prefix: z.string().optional(),
    }),
    handler: async (input) => {
      const limit = input.limit ?? 20;
      const prefix = normalizePrefix(input.prefix);
      const objects: Array<{
        key: string;
        size: number;
        uploaded: Date;
      }> = [];
      let cursor = input.cursor;
      let nextCursor: string | undefined;

      // With a delimiter, a page can contain only subdirectory prefixes and
      // no files, so keep paging until some files are collected.
      do {
        const data = await env.bucket.list({
          limit: Math.max(1, limit - objects.length),
          cursor,
          prefix,
          delimiter: '/',
        });
        for (const item of data.objects) {
          // Folder placeholders (e.g. "default/") are not real files
          if (item.key.endsWith('/') && item.size === 0) continue;
          objects.push({
            key: item.key,
            size: item.size,
            uploaded: item.uploaded,
          });
        }
        nextCursor = data.truncated ? data.cursor : undefined;
        cursor = nextCursor;
      } while (cursor && objects.length < limit);

      return {
        objects,
        cursor: nextCursor,
      };
    }
  }),
  directories: defineAction({
    handler: async () => {
      const directories = new Set<string>(['/']);
      let cursor: string | undefined;
      do {
        const data = await env.bucket.list({
          delimiter: '/',
          limit: 1000,
          cursor,
        });
        for (const item of data.delimitedPrefixes ?? []) {
          const prefix = normalizePrefix(item);
          if (prefix) directories.add(`/${prefix}`);
        }
        cursor = data.truncated ? data.cursor : undefined;
      } while (cursor);

      return {
        directories: Array.from(directories).sort((a, b) => {
          if (a === '/') return -1;
          if (b === '/') return 1;
          return a.localeCompare(b);
        }),
      };
    },
  }),
  exists: defineAction({
    input: z.object({
      prefix: z.string(),
    }),
    handler: async ({ prefix }) => {
      const normalized = normalizePrefix(prefix);
      if (!normalized) return { exists: true };
      const data = await env.bucket.list({
        prefix: normalized,
        limit: 1,
      });
      return { exists: data.objects.length > 0 };
    },
  }),
  move: defineAction({
    input: z.object({
      keys: z.array(z.string().min(1)).min(1).max(100),
      prefix: z.string().max(1024),
    }),
    handler: async (input, context) => {
      requireUser(context);
      const targetDirectory = normalizeDirectory(input.prefix);
      const depthError = getDirectoryDepthError(targetDirectory);
      if (depthError) {
        throw new ActionError({
          code: 'BAD_REQUEST',
          message: depthError,
        });
      }
      const targetPrefix = directoryToPrefix(targetDirectory);
      const moved: string[] = [];
      const failed: Array<{ key: string; error: string }> = [];
      const copied: Array<{ source: string; destination: string }> = [];
      const keys = Array.from(new Set(input.keys));

      for (const key of keys) {
        const name = key.slice(key.lastIndexOf('/') + 1);
        if (!name) {
          failed.push({ key, error: '无效的对象 key' });
          continue;
        }
        const destination = `${targetPrefix}${name}`;
        if (destination === key) {
          moved.push(destination);
          continue;
        }
        try {
          const object = await env.bucket.get(key);
          if (!object) {
            failed.push({ key, error: '对象不存在' });
            continue;
          }
          // Conditional put avoids a HEAD request on the destination.
          const written = await env.bucket.put(destination, object.body, {
            httpMetadata: object.httpMetadata,
            customMetadata: object.customMetadata,
            onlyIf: { etagDoesNotMatch: '*' },
          });
          if (!written) {
            await object.body.cancel().catch(() => {});
            failed.push({ key, error: '目标对象已存在' });
            continue;
          }
          copied.push({ source: key, destination });
        } catch (err) {
          failed.push({
            key,
            error: err instanceof Error ? err.message : '移动失败',
          });
        }
      }

      if (copied.length > 0) {
        try {
          await env.bucket.delete(copied.map((item) => item.source));
          for (const item of copied) {
            moved.push(item.destination);
          }
        } catch (err) {
          const error = err instanceof Error ? err.message : '删除源对象失败';
          for (const item of copied) {
            failed.push({ key: item.source, error });
          }
        }
      }

      return { moved, failed, targetPrefix };
    },
  }),
}
