type Runtime = import("@astrojs/cloudflare").Runtime<Env>;

declare namespace App {
  interface Locals extends Runtime {
    title?: string | null;
    /** Signed-in user resolved from the shared `ebichu.cc` session cookie or Bearer token. */
    user?: import("@ebichu-cc/auth").AuthUser;
    /** Deployed Worker version ID, or "local" outside a deployed version. */
    versionId: string;
  }
}
