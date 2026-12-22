import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { HUAWEI_OAUTH_STATE_COOKIE } from "@/consts/health";
import {
  exchangeHuaweiAuthorizationCode,
  getHuaweiCredentials,
  HuaweiError,
} from "@/lib/health/huawei";
import { saveHuaweiConnection } from "@/lib/health/sync";
import { buildLoginHref } from "@/lib/login";

export const prerender = false;

function healthRedirect(params: Record<string, string>): string {
  return `/health?${new URLSearchParams(params).toString()}`;
}

export const GET: APIRoute = async ({ url, locals, cookies, redirect }) => {
  const user = locals.user;
  if (!user) {
    cookies.delete(HUAWEI_OAUTH_STATE_COOKIE, { path: "/health" });
    return redirect(
      buildLoginHref(new URL("/health", url.origin).toString()),
      302,
    );
  }

  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const storedState = cookies.get(HUAWEI_OAUTH_STATE_COOKIE)?.value;
  cookies.delete(HUAWEI_OAUTH_STATE_COOKIE, { path: "/health" });

  if (error) {
    const message =
      error === "access_denied" ? "已取消华为运动健康授权" : `授权失败：${error}`;
    return redirect(
      healthRedirect({
        huawei: error === "access_denied" ? "cancelled" : "error",
        message,
      }),
      302,
    );
  }

  if (!code || !state || !storedState || state !== storedState) {
    return redirect(
      healthRedirect({
        huawei: "error",
        message: "授权回调校验失败，请重新发起授权",
      }),
      302,
    );
  }

  const credentials = getHuaweiCredentials(env);
  if (!credentials) {
    return redirect(
      healthRedirect({
        huawei: "error",
        message:
          "未配置华为运动健康授权参数（HUAWEI_CLIENT_ID / HUAWEI_CLIENT_SECRET）",
      }),
      302,
    );
  }

  try {
    const redirectUri = new URL(
      "/health/oauth/callback",
      url.origin,
    ).toString();
    const token = await exchangeHuaweiAuthorizationCode({
      code,
      redirectUri,
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
    });
    await saveHuaweiConnection({
      db: env.HEALTH_DB,
      userId: user.id,
      token,
    });
    return redirect(healthRedirect({ huawei: "connected" }), 302);
  } catch (err) {
    console.error("Huawei OAuth callback failed", err);
    const message =
      err instanceof HuaweiError ? err.message : "授权失败，请重试";
    return redirect(
      healthRedirect({ huawei: "error", message }),
      302,
    );
  }
};
