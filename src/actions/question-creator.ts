"use server";

// Records a Question Creator practice attempt in the EXISTING performance
// tables (test_attempts, performance_metrics, readiness score), the same
// way submitTestAttempt() does for Practice. attempt_answers is skipped
// because its question_id references the shared question bank.

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

type PlatformSubject = "Mathematics" | "Science" | "English" | "General Knowledge" | "Cyber";

/** Maps a detected subject ("Maths", "EVS", "Physics"…) to the platform's subject enum, or null. */
function toSubject(s: string | null): PlatformSubject | null {
  if (!s) return null;
  const v = s.toLowerCase();
  if (/math/.test(v)) return "Mathematics";
  if (/science|physics|chemistry|biology|evs|environment/.test(v)) return "Science";
  if (/english|grammar/.test(v)) return "English";
  if (/general knowledge|\bgk\b|social|history|geography|civics/.test(v)) return "General Knowledge";
  if (/cyber|computer/.test(v)) return "Cyber";
  return null;
}

export async function recordQcPractice(input: { sessionId: string; correct: number; graded: number; seconds: number }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };
  const graded = Math.max(0, Math.floor(input.graded));
  const correct = Math.min(graded, Math.max(0, Math.floor(input.correct)));
  if (!graded) return { skipped: true };

  // RLS: only the owner's session is visible.
  const { data: session } = await supabase.from("qc_sessions").select("subject,topic").eq("id", input.sessionId).eq("user_id", user.id).maybeSingle();
  const subject = toSubject((session as { subject?: string | null } | null)?.subject ?? null);
  if (!session || !subject) return { skipped: true };
  const topic = (session as { topic?: string | null }).topic ?? null;

  const { data: student } = await supabase.from("students").select("id").eq("profile_id", user.id).maybeSingle();
  const studentId = (student as { id?: string } | null)?.id;
  if (!studentId) return { skipped: true };

  const accuracy = (correct / graded) * 100;
  const seconds = Math.max(0, Math.floor(input.seconds));
  const { error } = await supabase.from("test_attempts").insert({
    student_id: studentId,
    subject,
    topic_name: topic,
    score: accuracy,
    accuracy,
    avg_time_per_question_seconds: Math.round(seconds / graded),
    total_time_seconds: seconds,
    questions_attempted: graded,
    questions_correct: correct,
    readiness_score_after: 0,
    completed_at: new Date().toISOString(),
  });
  if (error) return { error: error.message };

  if (topic) {
    await supabase.from("performance_metrics").upsert({
      student_id: studentId, subject, topic_name: topic, mastery_score: accuracy, accuracy_rate: accuracy,
      attempts_count: 1, last_attempt_at: new Date().toISOString(),
    }, { onConflict: "student_id,subject,topic_name" });
  }
  const { data: score } = await supabase.rpc("calculate_readiness_score", { p_student_id: studentId });
  if (score !== null && score !== undefined) await supabase.from("students").update({ readiness_score: score }).eq("id", studentId);

  revalidatePath("/results");
  revalidatePath("/dashboard");
  return { ok: true, accuracy };
}
