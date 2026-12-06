"use server";

import { revalidatePath } from "next/cache";
import { createServerSupabaseClient } from "@/lib/supabase/server-auth";

export type RecoveryActionState = Readonly<{ status: "idle" | "success" | "invalid" | "retry"; message: string }>;

export async function updatePasswordAction(
  _previousState: RecoveryActionState,
  formData: FormData,
): Promise<RecoveryActionState> {
  const password = String(formData.get("password") ?? "");
  const confirmation = String(formData.get("password_confirmation") ?? "");
  if (password.length < 12 || password !== confirmation) return { status: "invalid", message: "استخدم كلمة مرور من 12 حرفًا على الأقل وتأكد من التطابق." };
  try {
    const client = await createServerSupabaseClient();
    const { data, error: userError } = await client.auth.getUser();
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    const accessToken = sessionData.session?.access_token;
    if (userError || !data.user || sessionError || !accessToken) return { status: "retry", message: "انتهت جلسة الاستعادة. اطلب رابطًا جديدًا." };

    const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel(accessToken);
    if (assurance.error || !assurance.data.currentLevel) return { status: "retry", message: "تعذر التحقق من جلسة الاستعادة الآن." };
    if (assurance.data.currentLevel !== "aal2" && assurance.data.nextLevel === "aal2") {
      return { status: "retry", message: "أكمل التحقق بخطوتين قبل تغيير كلمة المرور." };
    }
    const { error } = await client.auth.updateUser({ password });
    if (error) return { status: "retry", message: "تعذر تحديث كلمة المرور الآن." };
    revalidatePath("/sign-in");
    return { status: "success", message: "تم تحديث كلمة المرور. يمكنك الآن الدخول من جديد." };
  } catch {
    return { status: "retry", message: "تعذر تحديث كلمة المرور الآن." };
  }
}
