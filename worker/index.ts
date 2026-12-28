import handler from "vinext/server/fetch-handler";
import { setCloudflareEnv, type CloudflareWorkerEnv } from "../lib/cf-env";

interface ScheduledEventController {
  cron?: string;
  scheduledTime?: number;
}

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?: () => void;
}

const worker = {
  async fetch(
    request: Request,
    env: CloudflareWorkerEnv,
    ctx: WorkerExecutionContext
  ): Promise<Response> {
    setCloudflareEnv(env);
    return handler.fetch(request, env, ctx);
  },

  async scheduled(
    controller: ScheduledEventController,
    env: CloudflareWorkerEnv,
    ctx: WorkerExecutionContext
  ): Promise<void> {
    setCloudflareEnv(env);
    const appOrigin =
      (typeof env.NEXT_PUBLIC_APP_URL === "string" && env.NEXT_PUBLIC_APP_URL) ||
      "https://remote-job-hunter.olumidenana.workers.dev";

    const cronReq = new Request(`${appOrigin.replace(/\/+$/, "")}/api/cron/daily-jobs`, {
      method: "GET",
      headers: {
        "x-cron-trigger": controller.cron || "scheduled",
      },
    });

    ctx.waitUntil(
      handler
        .fetch(cronReq, env, ctx)
        .then(async (res: Response) => {
          const preview = await res.text().catch(() => "");
          console.log(
            `[RJH CRON ${controller.cron || "manual"}] HTTP ${res.status}: ${preview.slice(0, 350)}`
          );
        })
        .catch((err: unknown) => {
          console.error(`[RJH CRON ${controller.cron || "manual"}] Error:`, err);
        })
    );
  },
};

export default worker;
