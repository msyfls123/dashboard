import serverEntry from "@astrojs/cloudflare/entrypoints/server";
import { syncAllHuaweiUsers } from "./lib/health/sync";

export default {
  fetch: serverEntry.fetch,

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      (async () => {
        try {
          const results = await syncAllHuaweiUsers(env);
          const failed = results.filter((result) => !result.ok);
          if (failed.length > 0) {
            console.error(
              `Huawei scheduled sync completed with ${failed.length} failure(s)`,
            );
          }
        } catch (error) {
          console.error("Huawei scheduled sync failed", error);
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
