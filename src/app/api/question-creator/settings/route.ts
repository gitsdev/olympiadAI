import { getSettings } from "@/lib/question-creator/settings";
import { handle, json, requireUser } from "@/lib/question-creator/server";

export const dynamic = "force-dynamic";

/** Limits and price the UI needs (no secrets). */
export async function GET() {
  return handle(async () => {
    const { isAdmin } = await requireUser();
    const settings = await getSettings();
    return json({ settings, isAdmin });
  });
}
