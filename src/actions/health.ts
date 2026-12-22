import {
  ActionError,
  defineAction,
  type ActionAPIContext,
} from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";
import {
  getBirthYearMax,
  getRecentGmt8Dates,
  HEALTH_EXERCISE_TYPE_KEYS,
  HEALTH_PROFILE_LIMITS,
  HUAWEI_OAUTH_STATE_COOKIE,
  HUAWEI_OAUTH_STATE_TTL_SECONDS,
  MANUAL_STEPS_MAX,
  validateExerciseAmount,
} from "@/consts/health";
import {
  buildHuaweiAuthorizeUrl,
  getHuaweiCredentials,
} from "@/lib/health/huawei";
import {
  addExerciseRecord,
  deleteExerciseRecord,
  disconnectHuaweiForUser,
  getExerciseRecord,
  getHealthDay,
  getHealthOverview,
  saveHealthProfile,
  saveManualSteps,
  syncHuaweiForUser,
  updateExerciseRecord,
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

  getDay: defineAction({
    input: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    handler: async (input, context) => {
      const userId = requireUserId(context);
      if (!getRecentGmt8Dates(7).includes(input.date)) {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: "仅支持查看最近 7 天的数据",
        });
      }
      return await getHealthDay(env, userId, input.date);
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

  saveProfile: defineAction({
    input: z.object({
      heightCm: z
        .number()
        .min(HEALTH_PROFILE_LIMITS.heightCm.min)
        .max(HEALTH_PROFILE_LIMITS.heightCm.max),
      weightKg: z
        .number()
        .min(HEALTH_PROFILE_LIMITS.weightKg.min)
        .max(HEALTH_PROFILE_LIMITS.weightKg.max),
      birthYear: z
        .number()
        .int()
        .min(HEALTH_PROFILE_LIMITS.birthYear.min)
        .max(2100)
        .refine((year) => year <= getBirthYearMax(), {
          message: "出生年份不能晚于今年",
        }),
      gender: z.enum(["male", "female"]),
    }),
    handler: async (input, context) => {
      const userId = requireUserId(context);
      return await saveHealthProfile(env, userId, input);
    },
  }),

  saveManualSteps: defineAction({
    input: z.object({
      steps: z.number().int().min(0).max(MANUAL_STEPS_MAX).nullable(),
    }),
    handler: async (input, context) => {
      const userId = requireUserId(context);
      return await saveManualSteps(env, userId, input.steps);
    },
  }),

  addExercise: defineAction({
    input: z.object({
      type: z.enum(HEALTH_EXERCISE_TYPE_KEYS),
      amount: z.number().positive(),
      recordedAt: z.string().optional(),
    }),
    handler: async (input, context) => {
      const userId = requireUserId(context);
      const validationError = validateExerciseAmount(input.type, input.amount);
      if (validationError) {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: validationError,
        });
      }

      let recordedAt: string | undefined;
      if (input.recordedAt) {
        const parsed = new Date(input.recordedAt);
        if (Number.isNaN(parsed.getTime())) {
          throw new ActionError({
            code: "BAD_REQUEST",
            message: "记录时间格式无效",
          });
        }
        recordedAt = parsed.toISOString();
      }

      return await addExerciseRecord(env, userId, {
        type: input.type,
        amount: input.amount,
        recordedAt,
      });
    },
  }),

  updateExercise: defineAction({
    input: z.object({
      id: z.string().min(1),
      amount: z.number().positive(),
    }),
    handler: async (input, context) => {
      const userId = requireUserId(context);
      const existing = await getExerciseRecord(env.HEALTH_DB, userId, input.id);
      if (!existing) {
        throw new ActionError({
          code: "NOT_FOUND",
          message: "运动记录不存在",
        });
      }
      const validationError = validateExerciseAmount(
        existing.type,
        input.amount,
      );
      if (validationError) {
        throw new ActionError({
          code: "BAD_REQUEST",
          message: validationError,
        });
      }
      const updated = await updateExerciseRecord(
        env,
        userId,
        input.id,
        input.amount,
      );
      if (!updated) {
        throw new ActionError({
          code: "NOT_FOUND",
          message: "运动记录不存在",
        });
      }
      return updated;
    },
  }),

  deleteExercise: defineAction({
    input: z.object({
      id: z.string().min(1),
    }),
    handler: async (input, context) => {
      const userId = requireUserId(context);
      await deleteExerciseRecord(env, userId, input.id);
      return { ok: true };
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
