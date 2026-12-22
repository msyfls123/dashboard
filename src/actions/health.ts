import {
  ActionError,
  defineAction,
  type ActionAPIContext,
} from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";
import {
  HUAWEI_OAUTH_STATE_COOKIE,
  HUAWEI_OAUTH_STATE_TTL_SECONDS,
} from "@/consts/health";
import {
  buildHuaweiAuthorizeUrl,
  getHuaweiCredentials,
} from "@/lib/health/huawei";
import {
  disconnectHuaweiForUser,
  getHealthOverview,
  syncHuaweiForUser,
} from "@/lib/health/sync";

function requireUserId(context: ActionAPIContext): string {
  const user = context.locals.user;
  if (!user) {
    throw new ActionError({
      code: "UNAUTHORIZED",
      message: "请先登录",
    });
  }
  return user.id;
}

function createOAuthState(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export const health = {
  getOverview: defineAction({
    input: z.object({}),
    handler: async (_input, context) => {
      const userId = requireUserId(context);
      return await getHealthOverview(env, userId);
    },
  }),

  startHuaweiAuth: defineAction({
    input: z.object({}),
    handler: async (_input, context) => {
      requireUserId(context);
      const credentials = getHuaweiCredentials(env);
      if (!credentials) {
        throw new ActionError({
          code: "PRECONDITION_FAILED",
          message:
            "未配置华为运动健康授权参数（HUAWEI_CLIENT_ID / HUAWEI_CLIENT_SECRET）",
        });
      }

      const state = createOAuthState();
      context.cookies.set(HUAWEI_OAUTH_STATE_COOKIE, state, {
        path: "/health",
        httpOnly: true,
        secure: !import.meta.env.DEV,
        sameSite: "lax",
        maxAge: HUAWEI_OAUTH_STATE_TTL_SECONDS,
      });

      const redirectUri = new URL(
        "/health/oauth/callback",
        context.url.origin,
      ).toString();

      return {
        url: buildHuaweiAuthorizeUrl({
          clientId: credentials.clientId,
          redirectUri,
          state,
        }),
      };
    },
  }),

  syncHuawei: defineAction({
    input: z.object({}),
    handler: async (_input, context) => {
      const userId = requireUserId(context);
      return await syncHuaweiForUser(env, userId, "manual");
    },
  }),

  disconnectHuawei: defineAction({
    input: z.object({}),
    handler: async (_input, context) => {
      const userId = requireUserId(context);
      await disconnectHuaweiForUser(env, userId);
      return { ok: true };
    },
  }),
};
