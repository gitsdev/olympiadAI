// GET /api/cron/publish-scheduled: publishes SCHEDULED articles whose time has come.
// Called by Vercel Cron with Authorization: Bearer $CRON_SECRET (see vercel.json).

import { createServiceClient } from "@/lib/supabase/service";
import { verifyBearer } from "@/lib/seo-agent/publishing/auth";
import { catchUpTodaysArticle, publishDueArticles, runCronJob } from "@/lib/seo-agent/cron/jobs";
import { seoLog } from "@/lib/seo-agent/logger";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  if (!verifyBearer(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    seoLog.warn("cron.unauthorized", { path: "publish-scheduled" });
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const db = createServiceClient();
  const actor = { createdBy: null, triggeredBy: "CRON" as const };
  const publish = await runCronJob(db, "publish-scheduled", () => publishDueArticles(db, actor));
  // Autopilot safety net: if today still has no article (last night's run didn't produce one), write one now…
  const catchUp = await runCronJob(db, "catch-up-today", () => catchUpTodaysArticle(db, actor));
  // …and publish it straight away.
  const publishAgain = catchUp.details?.status === "SCHEDULED"
    ? await runCronJob(db, "publish-scheduled", () => publishDueArticles(db, actor))
    : null;
  // 200 even on job failure: the failure is logged, and the next scheduled run continues normally.
  return Response.json({ ok: publish.ok && catchUp.ok && (publishAgain?.ok ?? true), publish, catchUp, publishAgain });
}
